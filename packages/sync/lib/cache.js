/**
 * The response cache, layer 1 of the offline read path
 * (docs/offline-desktop-program/01-sync-core.md section 2, D-2026-10-29-05).
 *
 * Every successful GET is kept, keyed by its path and its normalized query,
 * and the last one is served when the upstream cannot be reached (with the
 * CORS preflight that lets the page ask for it, see isPreflight). It covers
 * settings, enums, the branch and desk and any list already seen; a search
 * nobody has typed before is the replicator's job (layer 2), not this one's.
 *
 * Three rules keep it from becoming a leak:
 *
 * - **A response answers only the caller it was fetched for.** The key
 *   includes a hash of the request's own Authorization and Cookie headers,
 *   so one person's cached data is never served to another on the same till,
 *   and a made-up token matches nothing. (A refreshed token misses the old
 *   entries; that is the price, and the replicator does not pay it.)
 * - **Sign-in is never kept.** Nothing under an `/auth/` path, no response
 *   that sets a cookie, and nothing the API marks `no-store`.
 * - **It lives in the profile folder** of the person's own shell, never a
 *   shared location.
 *
 * SQLite through node:sqlite (Node 22.13 and later, Electron's Node 24), so
 * no native module to build.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/**
 * The logical request: path plus its query with the keys in order, so two
 * spellings of one request (`?a=1&b=2`, `?b=2&a=1`) are one entry. Values of
 * a repeated key keep their order: `?id=2&id=1` is a different request.
 */
export function normalizeTarget(target) {
    const url = new URL(String(target || '/'), 'http://x');
    const params = [...url.searchParams.entries()];
    params.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const query = new URLSearchParams(params).toString();
    return query ? `${url.pathname}?${query}` : url.pathname;
}

/** Whether a request path is sign-in, whose answers are never kept. */
export function isAuthPath(target) {
    return /(^|\/)auth(\/|$)/.test(new URL(String(target || '/'), 'http://x').pathname);
}

/**
 * A CORS preflight: the OPTIONS a browser sends before a cross-origin request
 * it may not send unasked, such as any read with an Authorization header.
 * The till's page and the bridge are two origins, so every signed-in read has
 * one, and the browser keeps its answer for seconds only. Offline, a read
 * whose preflight fails is never sent at all, so the preflight's answer is
 * kept as well. It carries no data: it only lets the browser ask, and the
 * read itself is still answered, or not, by the rules above.
 */
export function isPreflight(method, headers = {}) {
    return method === 'OPTIONS' && Boolean(headers['access-control-request-method']);
}

/**
 * The request headers a cached answer is bound to: who is asking
 * (`Authorization`, `Cookie`), the page asking (`Origin`, which an API's CORS
 * answer echoes), the encodings it reads (`Accept-Encoding`, since the body
 * is kept as it came, compressed or not) and, for a preflight, what it asks
 * leave to send.
 */
export const KEY_HEADERS = Object.freeze([
    'authorization',
    'cookie',
    'origin',
    'accept-encoding',
    'access-control-request-method',
    'access-control-request-headers',
]);

/** @param {Record<string, string>} headers  Node's lower-cased `req.headers` */
export function cacheKey(method, target, headers = {}) {
    const bound = KEY_HEADERS.map((name) => sha(String(headers[name] ?? ''))).join(' ');
    return sha(`${method.toUpperCase()} ${normalizeTarget(target)}\n${bound}`);
}

/**
 * @param {object} opts
 * @param {string} opts.file             the SQLite file (made with its folder)
 * @param {number} [opts.maxBodyBytes]   a larger response is not kept (default 4 MB)
 * @param {number} [opts.maxTotalBytes]  the oldest entries go past this (default 256 MB)
 */
export function createResponseCache({ file, maxBodyBytes = 4 * 1024 * 1024, maxTotalBytes = 256 * 1024 * 1024 }) {
    // Loaded here, not at the top: a bridge without a cache never needs it.
    const { DatabaseSync } = require('node:sqlite');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS responses (
            key        TEXT PRIMARY KEY,
            target     TEXT NOT NULL,
            status     INTEGER NOT NULL,
            headers    TEXT NOT NULL,
            body       BLOB NOT NULL,
            bytes      INTEGER NOT NULL,
            stored_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS responses_stored_at ON responses (stored_at);
    `);
    const putRow = db.prepare('INSERT OR REPLACE INTO responses (key, target, status, headers, body, bytes, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const getRow = db.prepare('SELECT target, status, headers, body, stored_at FROM responses WHERE key = ?');
    const totals = db.prepare('SELECT COUNT(*) AS entries, COALESCE(SUM(bytes), 0) AS bytes, MIN(stored_at) AS oldest, MAX(stored_at) AS newest FROM responses');
    const oldest = db.prepare('SELECT key, bytes FROM responses ORDER BY stored_at ASC LIMIT 64');
    const drop = db.prepare('DELETE FROM responses WHERE key = ?');

    const counters = { stored: 0, hits: 0, misses: 0 };

    function prune() {
        let { bytes } = totals.get();
        while (bytes > maxTotalBytes) {
            const rows = oldest.all();
            if (!rows.length) break;
            for (const row of rows) {
                drop.run(row.key);
                bytes -= row.bytes;
                if (bytes <= maxTotalBytes) break;
            }
        }
    }

    return {
        maxBodyBytes,

        /** Whether a response may be kept at all (before its body is read). */
        accepts({ method, target, status, rawHeaders, requestHeaders = {} }) {
            if (isAuthPath(target)) return false;
            if (method === 'GET') {
                if (status !== 200) return false;
            } else if (isPreflight(method, requestHeaders)) {
                if (status !== 200 && status !== 204) return false;
            } else {
                return false;
            }
            for (let i = 0; i < rawHeaders.length; i += 2) {
                const name = rawHeaders[i].toLowerCase();
                const value = String(rawHeaders[i + 1]);
                if (name === 'set-cookie') return false;
                if (name === 'cache-control' && /(^|[\s,])no-store([\s,]|$)/i.test(value)) return false;
                if (name === 'content-length' && Number(value) > maxBodyBytes) return false;
            }
            return true;
        },

        put({ method, target, headers, status, rawHeaders, body }) {
            if (body.length > maxBodyBytes) return;
            putRow.run(cacheKey(method, target, headers), normalizeTarget(target), status, JSON.stringify(rawHeaders), body, body.length, Date.now());
            counters.stored += 1;
            prune();
        },

        get({ method, target, headers }) {
            const row = getRow.get(cacheKey(method, target, headers));
            if (!row) {
                counters.misses += 1;
                return null;
            }
            counters.hits += 1;
            return { status: row.status, rawHeaders: JSON.parse(row.headers), body: Buffer.from(row.body), storedAt: row.stored_at };
        },

        stats() {
            const t = totals.get();
            return {
                entries: t.entries,
                bytes: t.bytes,
                oldestAt: t.oldest ? new Date(t.oldest).toISOString() : null,
                newestAt: t.newest ? new Date(t.newest).toISOString() : null,
                ...counters,
            };
        },

        close() {
            db.close();
        },
    };
}
