/**
 * The forwarder.
 *
 * Phase 1 of the sync-bridge was a pass-through and nothing else: method,
 * path, query, headers and body go up verbatim; status, headers and body come
 * back verbatim. Phase 2 adds one thing on the read side, the response cache
 * (lib/cache.js), and only when the bridge is given one:
 *
 * - a GET that the upstream answers 200 is kept as it streams back, and so is
 *   the CORS preflight before it (lib/cache.js isPreflight);
 * - a GET the upstream cannot be reached for is answered from what was kept,
 *   marked with its age, and while the bridge is offline (lib/reachability.js)
 *   a kept answer is given at once rather than after a wait;
 * - anything else, writes included, still fails the way an unreachable API
 *   fails. Writes are queued in phase 3 (the outbox), not here.
 *
 * And, given the origins of the page it serves (lib/cors.js), the bridge
 * answers that page's CORS itself and calls the upstream as a server would.
 *
 * Online, with or without a cache, what the caller gets is what the upstream
 * sent (CORS headers aside, for those origins). Three properties are worth
 * stating because they are easy to lose:
 *
 * - **The body is never buffered on its way through.** `req` is piped
 *   straight into the upstream request and the upstream response is piped
 *   straight back. That is what keeps `multipart/form-data` boundaries intact
 *   (the upload path in `@rutba/api-client/lib/api.js` posts a FormData), and
 *   it is why there is no body size limit here - the upstream's limit is the
 *   only one. The cache keeps a copy beside the stream, never in its way.
 *
 * - **Error responses are forwarded, not interpreted.** An api-pro 403 and
 *   its JSON payload mean something to the caller. Nothing in this file looks
 *   at a status code, except to decide whether a copy is kept.
 *
 * - **A cached answer says so.** `Age` and `X-Rutba-Bridge-Cache` on the
 *   response, exposed to the page's scripts across origins: a stale price
 *   shown without its age is a support call (01-sync-core.md section 2).
 */

import http from 'node:http';
import https from 'node:https';

import { isPreflight } from './cache.js';
import { forwardableRequestHeaders, forwardableResponseHeaders } from './headers.js';

function elapsedMs(startedAt) {
    return Number(process.hrtime.bigint() - startedAt) / 1e6;
}

const CACHE_HEADERS = ['Age', 'X-Rutba-Bridge-Cache'];

/** A kept response as it is written back: its own length, its age, marked. */
function cachedResponseHeaders(rawHeaders, body, storedAt) {
    const ageS = Math.max(0, Math.floor((Date.now() - storedAt) / 1000));
    const out = [];
    let cors = false;
    let exposed = null;
    for (let i = 0; i < rawHeaders.length; i += 2) {
        const lower = String(rawHeaders[i]).toLowerCase();
        if (lower === 'content-length' || lower === 'age') continue;
        if (lower === 'access-control-allow-origin') cors = true;
        if (lower === 'access-control-expose-headers') {
            exposed = String(rawHeaders[i + 1]);
            continue;
        }
        out.push(rawHeaders[i], rawHeaders[i + 1]);
    }
    out.push('Content-Length', String(body.length), 'Age', String(ageS), 'X-Rutba-Bridge-Cache', `hit; stored-at=${new Date(storedAt).toISOString()}`);
    if (cors) {
        // `Age` is not one of the headers a cross-origin script may read
        // unless it is named here, and the till's page is another origin.
        const names = exposed && exposed.trim() !== '*' ? `${exposed}, ${CACHE_HEADERS.join(', ')}` : exposed || CACHE_HEADERS.join(', ');
        out.push('Access-Control-Expose-Headers', names);
    }
    return { rawHeaders: out, ageS };
}

/**
 * @param {object} deps
 * @param {object} deps.config
 * @param {object} deps.logger
 * @param {object} deps.stats
 * @param {object} deps.reachability   lib/reachability.js
 * @param {object} deps.cors           lib/cors.js
 * @param {object} deps.tokens         lib/tokens.js: who a local answer may go to
 * @param {object|null} [deps.cache]   lib/cache.js, or none for a pass-through bridge
 */
export function createProxy({ config, logger, stats, reachability, cors, tokens, cache = null }) {
    const transport = config.upstream.protocol === 'https:' ? https : http;
    const agent = new transport.Agent({ keepAlive: true });

    function proxy(req, res) {
        const startedAt = process.hrtime.bigint();
        const target = config.upstream.basePath + req.url;
        const preflight = isPreflight(req.method, req.headers);
        const pageOrigin = cors.enabled ? cors.owns(req) : null;
        const cacheable = cache && (req.method === 'GET' || preflight);

        let settled = false;
        let clientGone = false;
        let resBytes = 0;
        let reqHeaders = null;

        function finish(fields) {
            if (settled) return;
            settled = true;
            logger.request({
                method: req.method,
                target: req.url,
                durationMs: Math.round(elapsedMs(startedAt)),
                reqHeaders,
                resBytes,
                ...fields,
            });
        }

        /** Answer from the cache if it holds this request; false when it does not. */
        function serveCached(reason) {
            if (!cacheable || res.headersSent) return false;
            // Only to a token the upstream has accepted, and not since refused
            // (lib/tokens.js). A public request carries none and is not asked.
            if (!tokens.allows(req.headers.authorization)) return false;
            let hit;
            try {
                hit = cache.get({ method: req.method, target: req.url, headers: req.headers });
            } catch (err) {
                logger.event('cache read failed', err.message, 'warn');
                return false;
            }
            if (!hit) return false;
            const kept = cachedResponseHeaders(hit.rawHeaders, hit.body, hit.storedAt);
            const { ageS } = kept;
            const rawHeaders = pageOrigin ? cors.decorate(kept.rawHeaders, pageOrigin) : kept.rawHeaders;
            if (!preflight) stats.markServedFromCache(hit.storedAt);
            resBytes = hit.body.length;
            res.writeHead(hit.status, rawHeaders);
            res.end(hit.body);
            finish({ status: hit.status, cache: { ageS, reason } });
            return true;
        }

        /**
         * A bridge that cannot reach the upstream must look like an upstream
         * that cannot be reached. Synthesising a 502 would hand the caller an
         * HTTP response it would never have seen talking to the API directly
         * - and phase 0's `isNetworkError` in lib/api.js is exactly the code
         * that would then misread an outage as a server error. So: answer from
         * the cache if it can, and otherwise drop the connection. It is also
         * the only option once response headers are already on the wire,
         * which keeps one behaviour instead of two.
         */
        function abort(err, { network = false } = {}) {
            if (clientGone) return;
            stats.markError(err);
            if (network) {
                reachability.markFailure();
                if (serveCached('unreachable')) return;
            }
            finish({ error: err });
            res.destroy();
        }

        // The page's own preflight: answered here, online or offline, and
        // never sent up (lib/cors.js).
        if (pageOrigin && preflight) {
            cors.answerPreflight(req, res, pageOrigin);
            finish({ status: 204, note: 'CORS answered by the bridge' });
            return;
        }

        // Offline already: a kept answer now, not after the upstream's
        // timeout. The bridge's own probe notices when the upstream is back.
        if (cacheable && !reachability.online && serveCached('offline')) return;

        try {
            reqHeaders = forwardableRequestHeaders(req.rawHeaders, config.upstream.hostHeader);
            if (pageOrigin) cors.withoutOrigin(reqHeaders);
        } catch (err) {
            abort(err);
            return;
        }

        let upstreamReq;
        try {
            upstreamReq = transport.request({
                protocol: config.upstream.protocol,
                hostname: config.upstream.hostname,
                port: config.upstream.port,
                method: req.method,
                path: target,
                headers: reqHeaders,
                agent,
            });
        } catch (err) {
            // Node rejects request targets it considers malformed. There is no
            // upstream behaviour to reproduce here, so fail the same way.
            abort(err);
            return;
        }

        // A read the upstream has not started answering within the limit is
        // an unreachable upstream (a dead route answers nothing at all, it
        // does not refuse). Only until the answer starts, so a long stream is
        // never cut, and never for a write: a write that reached the server
        // and was cut here could not be told from one that never left.
        let startTimer = null;
        if ((req.method === 'GET' || req.method === 'HEAD' || preflight) && config.upstreamTimeoutMs > 0) {
            startTimer = setTimeout(() => {
                const err = new Error(`upstream did not answer within ${config.upstreamTimeoutMs} ms`);
                err.code = 'ETIMEDOUT';
                upstreamReq.destroy(err);
            }, config.upstreamTimeoutMs);
            startTimer.unref?.();
        }

        upstreamReq.on('response', (upstreamRes) => {
            clearTimeout(startTimer);
            stats.markContact();
            reachability.markAnswer();
            try {
                tokens.observe(req.headers.authorization, upstreamRes.statusCode);
            } catch (err) {
                logger.event('token record failed', err.message, 'warn');
            }

            // Kept as the upstream sent it; the page's CORS headers go on as it is written out.
            const resHeaders = forwardableResponseHeaders(upstreamRes.rawHeaders);
            try {
                res.writeHead(upstreamRes.statusCode, upstreamRes.statusMessage, pageOrigin ? cors.decorate(resHeaders, pageOrigin) : resHeaders);
            } catch (err) {
                finish({ status: upstreamRes.statusCode, error: err });
                upstreamRes.destroy();
                res.destroy();
                return;
            }

            let keep = null;
            if (cacheable && cache.accepts({ method: req.method, target: req.url, status: upstreamRes.statusCode, rawHeaders: upstreamRes.rawHeaders, requestHeaders: req.headers })) {
                keep = { chunks: [], bytes: 0 };
            }

            if (logger.enabled || keep) {
                upstreamRes.on('data', (chunk) => {
                    resBytes += chunk.length;
                    if (!keep) return;
                    keep.bytes += chunk.length;
                    if (keep.bytes > cache.maxBodyBytes) keep = null;
                    else keep.chunks.push(chunk);
                });
            }
            upstreamRes.on('end', () => {
                if (keep && upstreamRes.complete) {
                    try {
                        cache.put({
                            method: req.method,
                            target: req.url,
                            headers: req.headers,
                            status: upstreamRes.statusCode,
                            rawHeaders: resHeaders,
                            body: Buffer.concat(keep.chunks, keep.bytes),
                        });
                    } catch (err) {
                        // A full disk loses the copy, never the answer.
                        logger.event('cache write failed', err.message, 'warn');
                    }
                }
                finish({ status: upstreamRes.statusCode, resHeaders: upstreamRes.rawHeaders });
            });
            upstreamRes.on('error', (err) => {
                reachability.markFailure();
                finish({ status: upstreamRes.statusCode, error: err });
                res.destroy();
            });

            upstreamRes.pipe(res);
        });

        upstreamReq.on('error', (err) => {
            clearTimeout(startTimer);
            abort(err, { network: true });
        });

        // The caller hung up mid-flight: stop the work upstream rather than
        // streaming a response into a dead socket.
        res.on('close', () => {
            if (!settled && !res.writableFinished) {
                clientGone = true;
                clearTimeout(startTimer);
                finish({ error: new Error('client disconnected') });
                upstreamReq.destroy();
            }
        });
        res.on('error', () => { /* socket teardown; already accounted for */ });
        req.on('error', (err) => {
            if (!settled) finish({ error: err });
            clientGone = true;
            upstreamReq.destroy();
        });

        req.pipe(upstreamReq);
    }

    proxy.close = () => { agent.destroy(); };
    return proxy;
}
