// A window check of the one shell: a real Electron run against stand-ins on
// 127.0.0.1, driven over the remote-debugging port, as Office's film tools
// drive a window. Nothing leaves this computer, nobody's profile is touched,
// and no browser opens (RUTBA_SHELL_CHECK makes the shell print what it would
// hand out instead).
//
//   node build/check-window.mjs        (under the machine-wide Electron lock)
//
// What it shows, in the film mode's own switches (offscreen, a fixed size,
// a profile folder of its own):
//   1. the app redirects to sign-in; the sign-in window takes it, never the
//      app window, and hands back the callback, which the app window loads in
//      its own tab (the sessionStorage note the app left is still there);
//   2. the app window refuses another host, a look-alike and file:, and hands
//      web addresses to the person's browser instead (D-2026-10-29-06);
//   3. the window has the size it was asked for;
//   4. the AI tools act in the signed-in window;
//   5. local mode, the till's: the page is handed the bridge's origin, the
//      bridge answers the page's CORS itself (the API stand-in, like a
//      production API, allows no 127.0.0.1 origin), and with the API gone a
//      signed-in read is answered from the bridge's cache, its age readable
//      by the page (D-2026-10-29-05).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const root = path.resolve(appDir, '..', '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A run's end: the shell's process gone, then its profile folder. Chromium's
// helper processes let go of their cache files a moment after the main one
// exits, so the folder is tried a few times, and a folder still held is left
// in the temp folder with a note rather than failing a check that passed.
async function stop(proc) {
    if (proc.exitCode === null && proc.signalCode === null) {
        const exited = new Promise((r) => proc.once('exit', r));
        proc.kill();
        await Promise.race([exited, wait(10000)]);
    }
    await wait(1000);
}
function removeFolder(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch (err) {
        console.log(`  (left ${dir}: ${err.code})`);
    }
}
let failures = 0;
function check(ok, what) {
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${what}`);
    if (!ok) failures++;
}

function serve(handler) {
    const server = http.createServer(handler);
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })));
}

const html = (body) => `<!doctype html><meta charset="utf-8"><title>check</title><body>${body}</body>`;

// The sign-in stand-in: /authorize sends the browser back to redirect_uri
// with a code, as the realm does after a sign-in.
const signIn = await serve((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/authorize') {
        const back = `${u.searchParams.get('redirect_uri')}?code=check-code`;
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html(`<p>Sign in</p><script>setTimeout(() => { location.href = ${JSON.stringify(back)}; }, 300);</script>`));
        return;
    }
    res.writeHead(404).end();
});

// The app stand-in: its home page goes to sign in the way consumer's
// ProtectedRoute does (a note in sessionStorage, then the realm's /authorize);
// the callback reads the note back.
let appOrigin = '';
const appServer = await serve((req, res) => {
    const u = new URL(req.url, 'http://x');
    res.writeHead(200, { 'content-type': 'text/html' });
    if (u.pathname === '/auth/callback') {
        res.end(html(`<h1>Contacts</h1><p id="done">callback</p>
          <label>Name <input id="name"></label> <input type="password" aria-label="Secret" value="hunter2">
          <button type="button" onclick="document.title = 'saved:' + document.getElementById('name').value">Save</button>
          <a href="https://books.rutba.io/">Books</a>
          <script>document.title = 'signed-in note=' + sessionStorage.getItem('trip') + ' code=' + new URLSearchParams(location.search).get('code');</script>`));
        return;
    }
    res.end(html(`<p>home</p><script>
      sessionStorage.setItem('trip', 'pending');
      setTimeout(() => { location.href = ${JSON.stringify(signIn.origin)} + '/authorize?redirect_uri=' + encodeURIComponent(location.origin + '/auth/callback'); }, 300);
    </script>`));
});
appOrigin = appServer.origin;

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rutba-shell-check-'));
const port = 9300 + Math.floor(Math.random() * 500);
const child = spawn(electron, [appDir, '--app=crm', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${port}`], {
    env: {
        ...process.env,
        RUTBA_APP_URL: appOrigin,
        RUTBA_SIGNIN_URLS: signIn.origin,
        RUTBA_WINDOW_DISPLAY: 'offscreen',
        RUTBA_WINDOW_SIZE: '1456x910',
        RUTBA_SHELL_CHECK: '1',
        RUTBA_SHELL_CHECK_CONFIRM: 'allow',
        RUTBA_AI_TOOLS: 'session',
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
});

// An AI app's side: the shell's own MCP program, run as Node, over stdio.
function mcpClient() {
    const proc = spawn(electron, [path.join(root, 'packages', 'shell-common', 'mcp', 'node.js'), '--app=crm', `--user-data-dir=${profileDir}`], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buffered = '';
    const waiting = new Map();
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
        buffered += d;
        let at;
        while ((at = buffered.indexOf('\n')) >= 0) {
            const msg = JSON.parse(buffered.slice(0, at));
            buffered = buffered.slice(at + 1);
            waiting.get(msg.id)?.(msg);
        }
    });
    let next = 1;
    const ask = (method, params) => new Promise((resolve) => {
        const id = next++;
        waiting.set(id, resolve);
        proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    const call = async (name, args = {}) => (await ask('tools/call', { name, arguments: args })).result;
    return { ask, call, end: () => proc.stdin.end(), proc };
}
let out = '';
child.stdout.on('data', (d) => { out += d; });
child.stderr.on('data', (d) => { out += d; });

async function targets(on = port) {
    try {
        return (await (await fetch(`http://127.0.0.1:${on}/json/list`)).json()).filter((t) => t.type === 'page');
    } catch {
        return [];
    }
}

async function until(test, ms, what, on = port) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        const list = await targets(on);
        if (test(list)) return list;
        await wait(250);
    }
    check(false, `${what} (timed out)`);
    return targets(on);
}

function evaluate(target, expression) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
        ws.onmessage = (m) => {
            const msg = JSON.parse(m.data);
            if (msg.id === 1) {
                ws.close();
                resolve(msg.result?.result?.value);
            }
        };
        ws.onerror = reject;
    });
}

try {
    console.log(`shell check: app ${appOrigin}, sign-in ${signIn.origin}, debugging port ${port}`);

    // 1. Sign-in goes through the sign-in window and comes back to the app window.
    let list = await until((l) => l.some((t) => t.url.startsWith(`${appOrigin}/auth/callback`) && t.title.startsWith('signed-in')), 30000, 'the app window reaches the callback');
    const app = list.find((t) => t.url.startsWith(appOrigin));
    check(Boolean(app) && app.title === 'signed-in note=pending code=check-code', `the callback ran in the app window's own tab, its note kept (${app?.title})`);
    list = await until((l) => !l.some((t) => t.url.startsWith(signIn.origin)), 5000, 'the sign-in window closes');
    check(list.length === 1, `one window left (${list.map((t) => t.url).join(', ')})`);

    // 2. The host lock.
    const tries = [
        ['another host', 'http://127.0.0.2:9/elsewhere', 'outside'],
        ['a look-alike host', 'https://crm.rutba.io.example.invalid/', 'outside'],
        ['a real rutba.io app', 'https://books.rutba.io/', 'outside'],
        ['a file', 'file:///C:/Windows/win.ini', null],
    ];
    for (const [what, url, handed] of tries) {
        const before = out.length;
        await evaluate(app, `location.href = ${JSON.stringify(url)}; 'ok'`);
        await wait(1200);
        const now = (await targets()).find((t) => t.id === app.id);
        check(now?.url.startsWith(appOrigin), `${what}: the app window stays on its host (${now?.url})`);
        const said = out.slice(before);
        check(handed ? said.includes(`[outside] ${url}`) : !said.includes('[outside]'), `${what}: ${handed ? 'handed to the browser' : 'handed to nobody'}`);
    }
    {
        const before = out.length;
        await evaluate(app, `window.open('https://books.rutba.io/x', '_blank'); 'ok'`);
        await wait(1000);
        check((await targets()).length === 1 && out.slice(before).includes('[outside] https://books.rutba.io/x'), 'a new window to another host opens no window and goes to the browser');
    }

    // 4. The AI tools, as an AI app uses them, acting in the signed-in window.
    {
        const ai = mcpClient();
        const init = await ai.ask('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'check' } });
        check(init.result?.serverInfo?.name === 'rutba-crm', `MCP answers as rutba-crm (${init.result?.serverInfo?.name})`);
        const listed = (await ai.ask('tools/list', {})).result?.tools?.map((t) => t.name) ?? [];
        check(['app_status', 'read_page', 'list_controls', 'open_page', 'fill', 'click', 'screenshot'].every((n) => listed.includes(n)), `seven tools listed (${listed.join(', ')})`);
        const status = JSON.parse((await ai.call('app_status')).content[0].text);
        check(status.host === appOrigin, `app_status names the app's own host (${status.host})`);
        const page = JSON.parse((await ai.call('read_page')).content[0].text);
        check(page.headings.includes('Contacts') && page.text.includes('callback'), 'read_page reads the page');
        const { controls } = JSON.parse((await ai.call('list_controls')).content[0].text);
        const field = controls.find((c) => c.label.startsWith('Name'));
        const secret = controls.find((c) => c.type === 'password');
        const save = controls.find((c) => c.label === 'Save');
        const books = controls.find((c) => c.label === 'Books');
        check(Boolean(field && save), 'list_controls finds the field and the button');
        check(secret && !JSON.stringify(secret).includes('hunter2'), 'a password field is listed without its value');
        check(books?.otherHost === 'books.rutba.io' && books.path === null, 'a link to another host is marked as such');
        check(!(await ai.call('fill', { ref: field.ref, value: 'Hazel Row' })).isError, 'fill types into the field');
        check((await ai.call('fill', { ref: secret.ref, value: 'x' })).isError === true, 'fill refuses a password field');
        const pressed = await ai.call('click', { ref: save.ref });
        await wait(500);
        const titled = (await targets()).find((t) => t.id === app.id)?.title;
        check(!pressed.isError && titled === 'saved:Hazel Row', `click presses Save once the person allows it (${titled})`);
        check((await ai.call('open_page', { path: '//books.rutba.io/' })).isError === true, 'open_page refuses another host');
        const shot = await ai.call('screenshot');
        check(shot.content?.[0]?.type === 'image' && shot.content[0].data.length > 1000, 'screenshot returns a picture');
        const log = fs.readFileSync(path.join(profileDir, 'ai-tools-log.jsonl'), 'utf8');
        check(log.includes('"tool":"click"') && !log.includes('Hazel Row') && !log.includes('hunter2'), 'every call is logged, never what was read or typed');
        ai.end();
    }

    // 3. The film size: the page itself, as Office's windows give it, with
    // nothing (no menu bar) taking height off the top. And the line a film
    // tool waits on.
    const size = await evaluate(app, '[window.innerWidth, window.innerHeight].join("x")');
    check(size === '1456x910', `the page is the size asked for (${size})`);
    check(out.includes(`[shell] ready ${appOrigin}/`), 'the shell says when its first app page has loaded');
} finally {
    appServer.server.close();
    signIn.server.close();
    await stop(child);
    removeFolder(profileDir);
}

// 5. Local mode. An API stand-in whose CORS allows only the production
// app's origin, as a production API's does, and a till page that reads
// through whatever origin the shell hands it.
{
    const reached = [];
    const api = await serve((req, res) => {
        reached.push({ method: req.method, origin: req.headers.origin ?? null });
        const cors = req.headers.origin === 'https://pos.rutba.io' ? { 'access-control-allow-origin': req.headers.origin, vary: 'Origin' } : {};
        if (req.method === 'OPTIONS') {
            res.writeHead(204, cors);
            res.end();
            return;
        }
        res.writeHead(req.method === 'HEAD' ? 404 : 200, { ...cors, 'content-type': 'application/json' });
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ data: [{ name: 'Green tea', price: 450 }] }));
    });
    const till = await serve((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(html(`<h1>Till</h1><script>
          window.readProducts = async () => {
            try {
              const r = await fetch(globalThis.__RUTBA_API_ORIGIN__ + '/api/products', { headers: { Authorization: 'Bearer till-check' } });
              return { status: r.status, cache: r.headers.get('X-Rutba-Bridge-Cache'), age: r.headers.get('Age'), body: await r.json() };
            } catch (e) {
              return { error: String(e) };
            }
          };
        </script>`));
    });
    const bridgePort = await new Promise((resolve) => {
        const probe = http.createServer().listen(0, '127.0.0.1', () => {
            const { port: free } = probe.address();
            probe.close(() => resolve(free));
        });
    });
    const tillDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rutba-shell-check-till-'));
    const tillPort = port + 1;
    let said = '';
    const shell = spawn(electron, [appDir, '--app=pos', '--local', `--user-data-dir=${tillDir}`, `--remote-debugging-port=${tillPort}`], {
        env: {
            ...process.env,
            RUTBA_APP_URL: till.origin,
            RUTBA_BRIDGE_PORT: String(bridgePort),
            RUTBA_BRIDGE_UPSTREAM: api.origin,
            RUTBA_WINDOW_DISPLAY: 'offscreen',
            RUTBA_SHELL_CHECK: '1',
            ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    shell.stdout.on('data', (d) => { said += d; });
    shell.stderr.on('data', (d) => { said += d; });
    try {
        console.log(`local mode: till ${till.origin}, API ${api.origin}, bridge :${bridgePort}`);
        const list = await until((l) => l.some((t) => t.url.startsWith(till.origin)), 30000, 'the till window opens', tillPort);
        const page = list.find((t) => t.url.startsWith(till.origin));
        // The window can be listed before its page has run: wait for the
        // shell's own word that the page has loaded, and for the bridge.
        for (let i = 0; i < 120 && !(said.includes(`[shell] ready ${till.origin}/`) && said.includes('read cache on')); i += 1) await wait(250);
        check(said.includes(`bridge listening at http://127.0.0.1:${bridgePort}`) && said.includes('read cache on'), 'the bridge starts with its response cache');
        const origin = await evaluate(page, 'globalThis.__RUTBA_API_ORIGIN__');
        check(origin === `http://127.0.0.1:${bridgePort}`, `the page is handed the bridge's origin (${origin})`);

        const online = await evaluate(page, 'readProducts()');
        check(online?.status === 200 && !online.cache && online.body?.data?.[0]?.name === 'Green tea', `online, a signed-in read is the API's own answer (${JSON.stringify(online)})`);
        check(reached.some((r) => r.method === 'GET') && reached.every((r) => r.method !== 'OPTIONS' && r.origin === null),
            `the bridge answered the page's CORS, and called the API with no Origin and no preflight (${JSON.stringify(reached)})`);

        api.server.close();
        api.server.closeAllConnections();
        // Long enough that the kept copy has an age to show.
        await wait(3000);
        const offline = await evaluate(page, 'readProducts()');
        check(offline?.status === 200 && /^hit; stored-at=/.test(offline.cache ?? '') && Number(offline.age) >= 2 && offline.body?.data?.[0]?.price === 450,
            `the API gone, the same read is the kept copy, its age readable (${JSON.stringify(offline)})`);
        check(/OPTIONS +\/api\/products → 204 \([^)]*CORS answered by the bridge/.test(said), 'the preflight before it was answered by the bridge too');
        const status = await (await fetch(`http://127.0.0.1:${bridgePort}/bridge/status`)).json();
        check(status.bridge.mode === 'read-cache' && status.reachability.state === 'offline' && status.requests.servedFromCache >= 1,
            `the bridge's status says offline and served from its cache (${status.reachability.state}, ${status.requests.servedFromCache})`);
        check(status.bridge.corsOrigins?.[0] === till.origin && status.tokens.accepted === 1,
            `the bridge knows its page and one accepted token (${status.bridge.corsOrigins}, ${status.tokens.accepted})`);
        check(fs.existsSync(path.join(tillDir, 'bridge', 'response-cache.sqlite')), "the cache lives in the app's own profile folder");
    } finally {
        till.server.close();
        api.server.close();
        await stop(shell);
        removeFolder(tillDir);
    }
    if (failures) console.log(`\nTill shell output:\n${said}`);
}

if (failures) {
    console.log(`\n${failures} failed. Shell output:\n${out}`);
    process.exit(1);
}
console.log('\nshell check passed');
process.exit(0);
