/**
 * Tests for phase 2's read side: the response cache, the debounced
 * reachability state, the page's CORS answered by the bridge and the tokens
 * a local answer may go to. Same harness as test/unit.js: no framework, loopback
 * only, `node --no-warnings test/cache.js` (node:sqlite warns on Node 22).
 *
 * A real bridge in front of a real upstream, which is then stopped, hung or
 * started again, so what is checked is what a till would see.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createBridge } from '../index.js';
import { cacheKey, createResponseCache, isAuthPath, normalizeTarget } from '../lib/cache.js';
import { createReachability } from '../lib/reachability.js';
import { createTokenLedger } from '../lib/tokens.js';

let passed = 0;
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        passed += 1;
        console.log(`  ok   ${name}`);
    } catch (e) {
        failed += 1;
        console.log(`  FAIL ${name} :: ${e && e.message}`);
        if (process.env.VERBOSE) console.log(e && e.stack);
    }
}

// ------------------ helpers ------------------

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rutba-bridge-cache-'));
let files = 0;
const cacheFile = () => path.join(scratch, `cache-${(files += 1)}.sqlite`);

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** An upstream on `port` (0 = any) whose answers `handler` decides. */
function startUpstream(handler, port = 0) {
    return new Promise((resolve, reject) => {
        const sockets = new Set();
        const server = http.createServer((req, res) => {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => handler(req, res, Buffer.concat(chunks)));
        });
        server.on('connection', (s) => {
            sockets.add(s);
            s.on('close', () => sockets.delete(s));
        });
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
            const actual = server.address().port;
            resolve({
                port: actual,
                url: `http://127.0.0.1:${actual}`,
                close: () => new Promise((done) => {
                    for (const s of sockets) s.destroy();
                    server.close(done);
                }),
            });
        });
    });
}

/**
 * Answers every request with a JSON body naming a counter of the reads it
 * served, so a fresh answer can be told from a kept one. The bridge's own
 * probe (a HEAD) is not counted.
 */
function countingUpstream(port = 0, extra = {}) {
    let served = 0;
    return startUpstream((req, res) => {
        if (req.method !== 'HEAD') served += 1;
        const headers = { 'Content-Type': 'application/json', ...extra.headers };
        if (req.headers.origin) {
            headers['Access-Control-Allow-Origin'] = req.headers.origin;
            headers.Vary = 'Origin';
        }
        res.writeHead(extra.status ?? 200, headers);
        res.end(JSON.stringify({ url: req.url, served, auth: req.headers.authorization ?? null }));
    }, port);
}

function call(origin, { method = 'GET', path: target = '/', headers = {}, body } = {}) {
    const url = new URL(target, origin);
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: url.hostname, port: url.port, method, path: url.pathname + url.search, headers, agent: false }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
            res.on('error', reject);
        });
        req.on('error', reject);
        if (body !== undefined) req.write(body);
        req.end();
    });
}

const json = (res) => JSON.parse(res.body.toString('utf8'));

async function startBridge(upstreamUrl, options = {}) {
    const bridge = createBridge({
        upstream: upstreamUrl,
        port: 0,
        host: '127.0.0.1',
        log: 'off',
        probeCacheMs: 0,
        offlineProbeMs: 0,
        ...options,
    }, {});
    await bridge.listen();
    return bridge;
}

const TOKEN = { Authorization: 'Bearer till-one' };

// ------------------ suites ------------------

async function keySuite() {
    console.log('- the cache key -');

    await test('two spellings of one query are one request', () => {
        assert.strictEqual(normalizeTarget('/api/products?b=2&a=1'), normalizeTarget('/api/products?a=1&b=2'));
        assert.strictEqual(normalizeTarget('/api/x?q=a%20b'), normalizeTarget('/api/x?q=a+b'));
    });

    await test('the brackets qs writes unencoded and encoded are one request', () => {
        assert.strictEqual(
            normalizeTarget('/api/products?filters[name][$eq]=Tea&populate[0]=image'),
            normalizeTarget('/api/products?populate%5B0%5D=image&filters%5Bname%5D%5B%24eq%5D=Tea'),
        );
    });

    await test('a repeated key keeps its order, and a different value is a different request', () => {
        assert.notStrictEqual(normalizeTarget('/api/x?id=2&id=1'), normalizeTarget('/api/x?id=1&id=2'));
        assert.notStrictEqual(normalizeTarget('/api/x?page=1'), normalizeTarget('/api/x?page=2'));
        assert.notStrictEqual(normalizeTarget('/api/a'), normalizeTarget('/api/b'));
    });

    await test('the key is bound to who asks and from where', () => {
        const base = cacheKey('GET', '/api/x', { authorization: 'Bearer a' });
        assert.strictEqual(base, cacheKey('GET', '/api/x', { authorization: 'Bearer a' }));
        assert.notStrictEqual(base, cacheKey('GET', '/api/x', { authorization: 'Bearer b' }));
        assert.notStrictEqual(base, cacheKey('GET', '/api/x', {}));
        assert.notStrictEqual(base, cacheKey('GET', '/api/x', { authorization: 'Bearer a', cookie: 'sid=1' }));
        assert.notStrictEqual(base, cacheKey('GET', '/api/x', { authorization: 'Bearer a', origin: 'http://127.0.0.1:4002' }));
        assert.notStrictEqual(base, cacheKey('GET', '/api/x', { authorization: 'Bearer a', 'accept-encoding': 'gzip' }));
    });

    await test('sign-in paths are recognised', () => {
        assert.ok(isAuthPath('/api/auth/local'));
        assert.ok(isAuthPath('/auth/callback?code=1'));
        assert.ok(!isAuthPath('/api/authors'));
        assert.ok(!isAuthPath('/api/products?auth=1'));
    });
}

async function storeSuite() {
    console.log('- the store -');

    const accepts = (cache, over = {}) => cache.accepts({ method: 'GET', target: '/api/x', status: 200, rawHeaders: [], ...over });

    await test('only a 200 GET with no cookie, no no-store and outside sign-in is kept', () => {
        const cache = createResponseCache({ file: cacheFile() });
        try {
            assert.ok(accepts(cache));
            assert.ok(!accepts(cache, { method: 'POST' }));
            assert.ok(!accepts(cache, { method: 'HEAD' }));
            assert.ok(!accepts(cache, { status: 201 }));
            assert.ok(!accepts(cache, { status: 304 }));
            assert.ok(!accepts(cache, { status: 404 }));
            assert.ok(!accepts(cache, { target: '/api/auth/local' }));
            assert.ok(!accepts(cache, { rawHeaders: ['Set-Cookie', 'sid=1'] }));
            assert.ok(!accepts(cache, { rawHeaders: ['Cache-Control', 'private, no-store'] }));
            assert.ok(accepts(cache, { rawHeaders: ['Cache-Control', 'private, max-age=0'] }));
            assert.ok(!accepts(cache, { rawHeaders: ['Content-Length', String(5 * 1024 * 1024)] }));
        } finally {
            cache.close();
        }
    });

    await test('the oldest entries go when the total is over its cap', () => {
        const cache = createResponseCache({ file: cacheFile(), maxTotalBytes: 2500 });
        try {
            for (let i = 0; i < 5; i += 1) {
                cache.put({ method: 'GET', target: `/api/x?i=${i}`, headers: {}, status: 200, rawHeaders: [], body: Buffer.alloc(1000, i) });
            }
            const { entries, bytes } = cache.stats();
            assert.ok(bytes <= 2500, `total ${bytes}`);
            assert.strictEqual(entries, 2);
            assert.ok(cache.get({ method: 'GET', target: '/api/x?i=4', headers: {} }), 'the newest is kept');
            assert.strictEqual(cache.get({ method: 'GET', target: '/api/x?i=0', headers: {} }), null, 'the oldest is gone');
        } finally {
            cache.close();
        }
    });
}

async function offlineReadSuite() {
    console.log('- reads when the upstream is gone -');

    const file = cacheFile();
    const upstream = await countingUpstream();
    const bridge = await startBridge(upstream.url, { cacheFile: file });

    const first = await call(bridge.url, { path: '/api/products?b=2&a=1', headers: TOKEN });
    await call(bridge.url, { path: '/api/settings', headers: { ...TOKEN, Origin: 'http://127.0.0.1:4002' } });
    await call(bridge.url, { method: 'POST', path: '/api/sales', headers: TOKEN, body: '{}' });

    await test('online, the answer is the upstream\'s, unmarked', () => {
        assert.strictEqual(first.status, 200);
        assert.strictEqual(first.headers['x-rutba-bridge-cache'], undefined);
        assert.strictEqual(first.headers.age, undefined);
        assert.strictEqual(json(first).served, 1);
    });

    await upstream.close();

    await test('the upstream gone, a read seen before is answered from the cache, marked with its age', async () => {
        await pause(1100);
        const res = await call(bridge.url, { path: '/api/products?a=1&b=2', headers: TOKEN });
        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(json(res), json(first));
        assert.match(res.headers['x-rutba-bridge-cache'], /^hit; stored-at=\d{4}-/);
        assert.ok(Number(res.headers.age) >= 1, `age ${res.headers.age}`);
        assert.strictEqual(res.headers['content-type'], 'application/json');
        assert.strictEqual(Number(res.headers['content-length']), res.body.length);
    });

    await test('a cross-origin page may read the age', async () => {
        const res = await call(bridge.url, { path: '/api/settings', headers: { ...TOKEN, Origin: 'http://127.0.0.1:4002' } });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.headers['access-control-allow-origin'], 'http://127.0.0.1:4002');
        assert.match(res.headers['access-control-expose-headers'], /Age/);
        assert.match(res.headers['access-control-expose-headers'], /X-Rutba-Bridge-Cache/);
    });

    await test('another person\'s token is never answered from this one\'s cache', async () => {
        await assert.rejects(() => call(bridge.url, { path: '/api/products?a=1&b=2', headers: { Authorization: 'Bearer someone-else' } }));
        await assert.rejects(() => call(bridge.url, { path: '/api/products?a=1&b=2' }));
    });

    await test('a read never seen fails the way an unreachable API fails, not with a made-up status', async () => {
        await assert.rejects(
            () => call(bridge.url, { path: '/api/products?a=1&b=3', headers: TOKEN }),
            (err) => {
                assert.match(String(err.code), /ECONNRESET|ECONNREFUSED|EPIPE/);
                return true;
            },
        );
    });

    await test('a write still fails visibly, and was never kept', async () => {
        await assert.rejects(() => call(bridge.url, { method: 'POST', path: '/api/sales', headers: TOKEN, body: '{}' }));
        await assert.rejects(() => call(bridge.url, { path: '/api/sales', headers: TOKEN }));
    });

    await test('the bridge is offline after failures in a row, and its status says so', async () => {
        const status = await bridge.status();
        assert.strictEqual(bridge.reachability, 'offline');
        assert.strictEqual(status.bridge.mode, 'read-cache');
        assert.strictEqual(status.reachability.state, 'offline');
        assert.ok(status.reachability.changes >= 1);
        assert.strictEqual(status.cache.entries, 2);
        assert.ok(status.cache.oldestAt && status.cache.newestAt);
        assert.ok(status.requests.servedFromCache >= 2);
        assert.ok(status.cache.lastServedStoredAt);
    });

    await test('the status payload holds no path, query or token', async () => {
        const dump = JSON.stringify(await bridge.status());
        assert.ok(!dump.includes('till-one'));
        assert.ok(!dump.includes('/api/products'));
    });

    await bridge.close();

    await test('what was kept is still there after the bridge restarts', async () => {
        const again = await startBridge(upstream.url, { cacheFile: file });
        try {
            const res = await call(again.url, { path: '/api/products?a=1&b=2', headers: TOKEN });
            assert.strictEqual(res.status, 200);
            assert.deepStrictEqual(json(res), json(first));
        } finally {
            await again.close();
        }
    });
}

async function recoverySuite() {
    console.log('- the upstream comes back -');

    let upstream = await countingUpstream();
    const { port } = upstream;
    const bridge = await startBridge(upstream.url, { cacheFile: cacheFile(), offlineProbeMs: 100 });

    await call(bridge.url, { path: '/api/branch', headers: TOKEN });
    await upstream.close();
    await call(bridge.url, { path: '/api/branch', headers: TOKEN });
    await call(bridge.url, { path: '/api/branch', headers: TOKEN });

    await test('offline, a kept read is answered at once', async () => {
        assert.strictEqual(bridge.reachability, 'offline');
        const started = Date.now();
        const res = await call(bridge.url, { path: '/api/branch', headers: TOKEN });
        assert.strictEqual(res.status, 200);
        assert.ok(res.headers['x-rutba-bridge-cache']);
        assert.ok(Date.now() - started < 500);
    });

    upstream = await countingUpstream(port);

    await test('the bridge\'s own probe finds the upstream again and reads go up once more', async () => {
        for (let i = 0; i < 30 && bridge.reachability !== 'online'; i += 1) await pause(100);
        assert.strictEqual(bridge.reachability, 'online');
        const res = await call(bridge.url, { path: '/api/branch', headers: TOKEN });
        assert.strictEqual(res.headers['x-rutba-bridge-cache'], undefined);
        assert.strictEqual(json(res).served, 1, 'a fresh answer from the new upstream');
    });

    await bridge.close();
    await upstream.close();
}

async function hungUpstreamSuite() {
    console.log('- an upstream that never answers -');

    let hang = false;
    const upstream = await startUpstream((req, res) => {
        if (hang) return; // a dead route: the connection is taken, nothing comes back
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
    });
    const bridge = await startBridge(upstream.url, { cacheFile: cacheFile(), upstreamTimeoutMs: 200 });

    await call(bridge.url, { path: '/api/desk', headers: TOKEN });
    hang = true;

    await test('a read is answered from the cache once the upstream has not begun to answer in time', async () => {
        const started = Date.now();
        const res = await call(bridge.url, { path: '/api/desk', headers: TOKEN });
        assert.strictEqual(res.status, 200);
        assert.ok(res.headers['x-rutba-bridge-cache']);
        assert.ok(Date.now() - started < 2000);
        assert.strictEqual((await bridge.status()).upstream.lastError, 'ETIMEDOUT');
    });

    await test('a write is never cut by that limit', async () => {
        const pending = call(bridge.url, { method: 'POST', path: '/api/sales', headers: TOKEN, body: '{}' });
        const outcome = await Promise.race([pending.then(() => 'answered', () => 'failed'), pause(600).then(() => 'still waiting')]);
        assert.strictEqual(outcome, 'still waiting');
    });

    // The upstream first: the bridge's close waits for that write to end.
    await upstream.close();
    await bridge.close();
}

async function preflightSuite() {
    console.log('- the CORS preflight before a signed-in read -');

    const page = 'http://127.0.0.1:4002';
    const upstream = await startUpstream((req, res) => {
        const cors = { 'Access-Control-Allow-Origin': req.headers.origin ?? '*', Vary: 'Origin' };
        if (req.method === 'OPTIONS') {
            res.writeHead(204, {
                ...cors,
                'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
                'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] ?? '',
            });
            return res.end();
        }
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
        res.end('{"data":[]}');
    });
    const bridge = await startBridge(upstream.url, { cacheFile: cacheFile() });
    const ask = (requestHeaders = 'authorization') => ({
        method: 'OPTIONS',
        path: '/api/products',
        headers: { Origin: page, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': requestHeaders },
    });

    await call(bridge.url, ask());
    await call(bridge.url, { path: '/api/products', headers: { ...TOKEN, Origin: page } });
    await upstream.close();

    await test('the upstream gone, the preflight is answered as the upstream answered it', async () => {
        const res = await call(bridge.url, ask());
        assert.strictEqual(res.status, 204);
        assert.strictEqual(res.headers['access-control-allow-origin'], page);
        assert.strictEqual(res.headers['access-control-allow-headers'], 'authorization');
        assert.ok(res.headers['x-rutba-bridge-cache']);
    });

    await test('and then the read it lets through', async () => {
        const res = await call(bridge.url, { path: '/api/products', headers: { ...TOKEN, Origin: page } });
        assert.strictEqual(res.status, 200);
        assert.ok(res.headers['x-rutba-bridge-cache']);
    });

    await test('a preflight asking leave for other headers is not answered from the one kept', async () => {
        await assert.rejects(() => call(bridge.url, ask('authorization, x-other')));
    });

    await test('a preflight given from the cache is not counted as a read given from it', async () => {
        const before = (await bridge.status()).requests.servedFromCache;
        await call(bridge.url, ask());
        assert.strictEqual((await bridge.status()).requests.servedFromCache, before);
    });

    await test('an OPTIONS that is not a preflight is never kept', () => {
        const cache = createResponseCache({ file: cacheFile() });
        try {
            assert.ok(!cache.accepts({ method: 'OPTIONS', target: '/api/x', status: 204, rawHeaders: [], requestHeaders: {} }));
            assert.ok(cache.accepts({ method: 'OPTIONS', target: '/api/x', status: 204, rawHeaders: [], requestHeaders: { 'access-control-request-method': 'GET' } }));
            assert.ok(!cache.accepts({ method: 'OPTIONS', target: '/api/auth/refresh', status: 204, rawHeaders: [], requestHeaders: { 'access-control-request-method': 'POST' } }));
        } finally {
            cache.close();
        }
    });

    await bridge.close();
}

async function pageCorsSuite() {
    console.log('- the bridge answers its own page\'s CORS -');

    const page = 'http://127.0.0.1:4002';
    const seen = [];
    // An upstream with a CORS policy of its own that knows nothing of the
    // till's page, as a production API would: it must never be asked.
    const upstream = await startUpstream((req, res, body) => {
        seen.push({ method: req.method, url: req.url, origin: req.headers.origin ?? null, auth: req.headers.authorization ?? null });
        if (req.method === 'OPTIONS') {
            res.writeHead(403);
            return res.end();
        }
        res.writeHead(200, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': 'https://pos.rutba.io',
            'Access-Control-Expose-Headers': 'X-Upstream-Only',
            Vary: 'Accept-Encoding',
        });
        res.end(JSON.stringify({ url: req.url, body: body.toString() }));
    });
    const bridge = await startBridge(upstream.url, { cacheFile: cacheFile(), corsOrigins: `${page}/, http://localhost:4002` });
    const fromPage = { ...TOKEN, Origin: page };

    await test('its config names origins, whatever spelling it was given', async () => {
        const status = await bridge.status();
        assert.deepStrictEqual(status.bridge.corsOrigins, [page, 'http://localhost:4002']);
        assert.throws(() => createBridge({ upstream: upstream.url, corsOrigins: 'not a url' }, {}), /corsOrigins/);
        assert.throws(() => createBridge({ upstream: upstream.url, corsOrigins: 'file:///x' }, {}), /corsOrigins/);
    });

    await test('the page\'s preflight is answered by the bridge and never sent up', async () => {
        seen.length = 0;
        const res = await call(bridge.url, {
            method: 'OPTIONS',
            path: '/api/products',
            headers: { Origin: page, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, content-type, x-rutba-app' },
        });
        assert.strictEqual(res.status, 204);
        assert.strictEqual(res.headers['access-control-allow-origin'], page);
        assert.strictEqual(res.headers['access-control-allow-credentials'], 'true');
        assert.strictEqual(res.headers['access-control-allow-headers'], 'authorization, content-type, x-rutba-app');
        assert.match(res.headers['access-control-allow-methods'], /POST/);
        assert.strictEqual(res.headers['access-control-max-age'], '7200');
        assert.strictEqual(seen.length, 0);
    });

    await test('the page\'s requests go up without Origin, and come back with the page\'s CORS headers only', async () => {
        seen.length = 0;
        const read = await call(bridge.url, { path: '/api/products', headers: fromPage });
        const write = await call(bridge.url, { method: 'POST', path: '/api/sales', headers: { ...fromPage, 'Content-Type': 'application/json' }, body: '{"total":1}' });
        assert.deepStrictEqual(seen.map((s) => s.origin), [null, null]);
        assert.deepStrictEqual(seen.map((s) => s.auth), ['Bearer till-one', 'Bearer till-one']);
        assert.strictEqual(json(write).body, '{"total":1}');
        for (const res of [read, write]) {
            assert.strictEqual(res.headers['access-control-allow-origin'], page);
            assert.strictEqual(res.headers['access-control-allow-credentials'], 'true');
            assert.strictEqual(res.headers['access-control-expose-headers'], 'Age, X-Rutba-Bridge-Cache');
            assert.strictEqual(res.headers.vary, 'Accept-Encoding, Origin');
        }
    });

    await test('another origin is passed through as it was, and the upstream decides', async () => {
        seen.length = 0;
        const res = await call(bridge.url, { path: '/api/products', headers: { ...TOKEN, Origin: 'https://elsewhere.example' } });
        assert.strictEqual(seen[0].origin, 'https://elsewhere.example');
        assert.strictEqual(res.headers['access-control-allow-origin'], 'https://pos.rutba.io');
        const pre = await call(bridge.url, { method: 'OPTIONS', path: '/api/products', headers: { Origin: 'https://elsewhere.example', 'Access-Control-Request-Method': 'GET' } });
        assert.strictEqual(pre.status, 403);
    });

    await upstream.close();

    await test('offline, the page\'s preflight and its kept read still carry the page\'s CORS headers', async () => {
        const pre = await call(bridge.url, { method: 'OPTIONS', path: '/api/products', headers: { Origin: page, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
        assert.strictEqual(pre.status, 204);
        const res = await call(bridge.url, { path: '/api/products', headers: fromPage });
        assert.strictEqual(res.status, 200);
        assert.ok(res.headers['x-rutba-bridge-cache']);
        assert.strictEqual(res.headers['access-control-allow-origin'], page);
        assert.strictEqual(res.headers['access-control-expose-headers'], 'Age, X-Rutba-Bridge-Cache');
    });

    await bridge.close();
}

async function tokenSuite() {
    console.log('- local answers go only to tokens the upstream accepted -');

    await test('accepted on a 2xx, dropped on a 401, forgotten when long unseen', () => {
        let clock = 1_000_000;
        const ledger = createTokenLedger({ maxIdleMs: 10_000, now: () => clock });
        assert.ok(ledger.allows(undefined), 'a public request is not asked about');
        assert.ok(!ledger.allows('Bearer made-up'));
        ledger.observe('Bearer a', 200);
        ledger.observe('Bearer b', 204);
        ledger.observe('Bearer c', 403);
        ledger.observe('Bearer d', 500);
        assert.ok(ledger.allows('Bearer a') && ledger.allows('Bearer b'));
        assert.ok(!ledger.allows('Bearer c') && !ledger.allows('Bearer d'));
        ledger.observe('Bearer a', 401);
        assert.ok(!ledger.allows('Bearer a'));
        clock += 10_001;
        assert.ok(!ledger.allows('Bearer b'));
        assert.strictEqual(ledger.stats().accepted, 1, 'b is still counted until pruned');
        ledger.close();
    });

    await test('kept in the bridge\'s file, as a hash only, across restarts', () => {
        const file = cacheFile();
        const first = createTokenLedger({ file });
        first.observe('Bearer kept-one', 200);
        first.close();
        const again = createTokenLedger({ file });
        assert.ok(again.allows('Bearer kept-one'));
        again.close();
        assert.ok(!fs.readFileSync(file).includes('kept-one'), 'the token itself is not in the file');
    });

    let refuse = false;
    const upstream = await startUpstream((req, res) => {
        if (refuse && req.headers.authorization === 'Bearer signed-out') {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end('{"error":"session ended"}');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ for: req.headers.authorization ?? null }));
    });
    const bridge = await startBridge(upstream.url, { cacheFile: cacheFile() });
    await call(bridge.url, { path: '/api/desk', headers: { Authorization: 'Bearer signed-out' } });
    await call(bridge.url, { path: '/api/desk', headers: { Authorization: 'Bearer still-in' } });
    refuse = true;
    await call(bridge.url, { path: '/api/me', headers: { Authorization: 'Bearer signed-out' } });
    await upstream.close();

    await test('a token the upstream refused since gets no kept answer, however much was kept for it', async () => {
        await assert.rejects(() => call(bridge.url, { path: '/api/desk', headers: { Authorization: 'Bearer signed-out' } }));
    });

    await test('a token still accepted does', async () => {
        const res = await call(bridge.url, { path: '/api/desk', headers: { Authorization: 'Bearer still-in' } });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(json(res).for, 'Bearer still-in');
    });

    await test('the status counts tokens and names none', async () => {
        const status = await bridge.status();
        assert.strictEqual(status.tokens.accepted, 1);
        assert.ok(!JSON.stringify(status).includes('still-in'));
    });

    await bridge.close();
}

async function notKeptSuite() {
    console.log('- what is never kept -');

    const upstream = await startUpstream((req, res) => {
        if (req.url.startsWith('/api/auth/')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end('{"jwt":"secret"}');
        }
        if (req.url === '/api/cookie') {
            res.writeHead(200, { 'Set-Cookie': 'sid=1' });
            return res.end('{}');
        }
        if (req.url === '/api/no-store') {
            res.writeHead(200, { 'Cache-Control': 'no-store' });
            return res.end('{}');
        }
        if (req.url === '/api/missing') {
            res.writeHead(404);
            return res.end('{}');
        }
        if (req.url === '/api/big') {
            res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
            res.write(Buffer.alloc(3000));
            return res.end(Buffer.alloc(3000));
        }
        res.writeHead(200);
        res.end('{}');
    });
    const bridge = await startBridge(upstream.url, { cacheFile: cacheFile(), cacheMaxBodyBytes: 4000 });
    const paths = ['/api/auth/me', '/api/cookie', '/api/no-store', '/api/missing', '/api/big'];
    for (const p of paths) await call(bridge.url, { path: p, headers: TOKEN });

    await test('sign-in, cookies, no-store, errors and oversized bodies leave nothing behind', async () => {
        assert.strictEqual((await bridge.status()).cache.entries, 0);
    });

    await test('an oversized body still reaches the caller whole', async () => {
        const res = await call(bridge.url, { path: '/api/big', headers: TOKEN });
        assert.strictEqual(res.body.length, 6000);
    });

    await bridge.close();
    await upstream.close();
}

async function passthroughSuite() {
    console.log('- no cache file, no cache -');

    const upstream = await countingUpstream();
    const bridge = await startBridge(upstream.url);
    await call(bridge.url, { path: '/api/x', headers: TOKEN });
    await upstream.close();

    await test('a bridge without a cache file keeps phase 1\'s behaviour', async () => {
        await assert.rejects(() => call(bridge.url, { path: '/api/x', headers: TOKEN }));
        const status = await bridge.status();
        assert.strictEqual(status.bridge.mode, 'passthrough');
        assert.strictEqual(status.cache, null);
    });

    await bridge.close();
}

async function reachabilitySuite() {
    console.log('- reachability -');

    await test('online until failures in a row, back online at the first answer', () => {
        const changes = [];
        const r = createReachability({ failAfter: 3, onChange: (s) => changes.push(s) });
        r.markFailure();
        r.markFailure();
        assert.strictEqual(r.state, 'online');
        r.markAnswer();
        r.markFailure();
        r.markFailure();
        assert.strictEqual(r.state, 'online', 'an answer resets the count');
        r.markFailure();
        assert.strictEqual(r.state, 'offline');
        r.markFailure();
        r.markAnswer();
        assert.strictEqual(r.state, 'online');
        assert.deepStrictEqual(changes, ['offline', 'online']);
        assert.strictEqual(r.snapshot().changes, 2);
    });
}

(async () => {
    try {
        await keySuite();
        await storeSuite();
        await offlineReadSuite();
        await recoverySuite();
        await hungUpstreamSuite();
        await preflightSuite();
        await pageCorsSuite();
        await tokenSuite();
        await notKeptSuite();
        await passthroughSuite();
        await reachabilitySuite();
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
    }

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})();
