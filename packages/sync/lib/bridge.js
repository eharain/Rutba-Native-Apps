/**
 * `createBridge` - the library entry point.
 *
 * This is a library with a thin CLI on top, not a CLI. It never calls
 * `process.exit`, never installs signal handlers and never reads a config
 * file: the Electron main process will host it (§11) and must stay in charge
 * of its own lifecycle. `bin/bridge.js` does the process-owning parts.
 */

import http from 'node:http';

import { createResponseCache } from './cache.js';
import { resolveConfig } from './config.js';
import { createCors } from './cors.js';
import { createLogger } from './log.js';
import { createProxy } from './proxy.js';
import { createReachability } from './reachability.js';
import { createTokenLedger } from './tokens.js';
import { createStats, createUpstreamProbe, createStatusHandler, buildStatus } from './status.js';
import { VERSION } from './version.js';

/** Pathname of a request target, without allocating a URL. */
function pathnameOf(target) {
    const url = String(target || '/');
    const cut = url.search(/[?#]/);
    return cut < 0 ? url : url.slice(0, cut);
}

function formatOrigin(address, port) {
    const host = address && address.includes(':') ? `[${address}]` : (address || '127.0.0.1');
    return `http://${host}:${port}`;
}

/**
 * @param {import('./config.js').resolveConfig} [options]
 * @returns a server handle: { config, server, version, listen, close, status, url, port, listening, reachability }
 */
export function createBridge(options = {}, env = process.env) {
    const config = resolveConfig(options, env);
    const logger = createLogger(config);
    const stats = createStats();

    // Offline, the bridge asks the upstream every `offlineProbeMs` whether it
    // is back, so the first sale after the line returns goes up, rather than
    // waiting for a request that the cache would otherwise have answered.
    let offlineTimer = null;
    const stopProbing = () => {
        clearInterval(offlineTimer);
        offlineTimer = null;
    };
    const reachability = createReachability({
        failAfter: config.failAfter,
        onChange(state) {
            logger.event(state === 'offline' ? 'upstream unreachable: offline' : 'upstream answering again: online', config.upstream.href, state === 'offline' ? 'warn' : 'info');
            stopProbing();
            if (state === 'offline' && config.offlineProbeMs > 0) {
                offlineTimer = setInterval(() => { probe({ maxAgeMs: 0 }); }, config.offlineProbeMs);
                offlineTimer.unref?.();
            }
        },
    });
    const probe = createUpstreamProbe({
        config,
        onResult(result) {
            if (result.reachable) reachability.markAnswer();
            else reachability.markFailure();
        },
    });
    const cache = config.cacheFile
        ? createResponseCache({ file: config.cacheFile, maxBodyBytes: config.cacheMaxBodyBytes, maxTotalBytes: config.cacheMaxTotalBytes })
        : null;
    // Beside the cache in its file, so a till restarted mid-outage still
    // knows who was signed in; in memory without one.
    const tokens = createTokenLedger({ file: config.cacheFile });
    const cors = createCors({ corsOrigins: config.corsOrigins });
    const proxy = createProxy({ config, logger, stats, reachability, cors, tokens, cache });

    const listeningUrl = () => {
        const addr = server.address();
        if (!addr) return null;
        return typeof addr === 'string' ? addr : formatOrigin(config.host, addr.port);
    };

    const handleStatus = createStatusHandler({ config, stats, probe, listeningUrl, reachability, cache, tokens });

    const server = http.createServer((req, res) => {
        if (pathnameOf(req.url) === config.statusPath) {
            handleStatus(req, res).catch((err) => {
                logger.event('status handler failed', err.message, 'warn');
                if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'bridge status unavailable' }));
            });
            return;
        }
        proxy(req, res);
    });

    // A dead upstream socket must not take the bridge down with it.
    server.on('clientError', (err, socket) => {
        logger.event('client error', err.code || err.message, 'warn');
        if (socket.writable && !socket.destroyed) socket.destroy();
    });

    const handle = {
        config,
        server,
        version: VERSION,

        get listening() { return server.listening; },
        get port() {
            const addr = server.address();
            return addr && typeof addr === 'object' ? addr.port : null;
        },
        get url() { return listeningUrl(); },

        /** 'online' or 'offline', debounced (lib/reachability.js). */
        get reachability() { return reachability.state; },

        listen() {
            return new Promise((resolve, reject) => {
                const onError = (err) => { server.off('listening', onListening); reject(err); };
                const onListening = () => {
                    server.off('error', onError);
                    logger.event(`listening on ${listeningUrl()} → ${config.upstream.href}`, `${cache ? 'read cache' : 'pass-through'}, log=${config.log}`);
                    resolve(handle);
                };
                server.once('error', onError);
                server.once('listening', onListening);
                server.listen(config.port, config.host);
            });
        },

        close() {
            const done = () => {
                stopProbing();
                proxy.close();
                cache?.close();
                tokens.close();
            };
            return new Promise((resolve) => {
                if (!server.listening) { done(); resolve(); return; }
                logger.event('closing');
                server.close(() => { done(); resolve(); });
                server.closeIdleConnections?.();
            });
        },

        /** The same payload `GET /bridge/status` returns, for an in-process host. */
        status() {
            return buildStatus({ config, stats, probe, listening: listeningUrl(), reachability, cache, tokens });
        },
    };

    return handle;
}
