/**
 * The tokens the upstream has accepted, so local answers go only to them.
 *
 * Offline-pos-options.md section 10.3a: offline, the bridge "answers locally
 * whether or not the presented JWT has expired" (a two-hour token cannot
 * decide a multi-day outage), but only for "users whose sessions the origin
 * saw pass through this bridge". This is that record:
 *
 * - **accepted** when the upstream answers a request carrying it with a 2xx;
 * - **dropped** when the upstream answers a request carrying it with a 401
 *   (expired online, signed out, session ended): online, the server decides;
 * - **forgotten** after `maxIdleMs` without being seen (30 days, the refresh
 *   token's own longest life, after which nobody could be signed in on it).
 *
 * A local answer (a kept response now, a replica read later) is given to a
 * request with an Authorization header only if that exact header is here. A
 * token made up on this computer, however well formed, never was. A request
 * with no Authorization header is a public one and is not asked about.
 *
 * Only a SHA-256 of the header is kept, never the token: it cannot be used
 * to sign in. With a file, in the bridge's SQLite file beside the response
 * cache, so a till restarted mid-outage still knows who was signed in.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

const DAY = 24 * 60 * 60 * 1000;

const hashOf = (authorization) => crypto.createHash('sha256').update(String(authorization)).digest('hex');

/**
 * @param {object} [opts]
 * @param {string} [opts.file]       SQLite file; none = this run only, in memory
 * @param {number} [opts.maxIdleMs]  forgotten after this long unseen
 * @param {() => number} [opts.now]
 */
export function createTokenLedger({ file = null, maxIdleMs = 30 * DAY, now = Date.now } = {}) {
    let store;
    if (file) {
        const { DatabaseSync } = require('node:sqlite');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const db = new DatabaseSync(file);
        db.exec(`
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS accepted_tokens (
                hash     TEXT PRIMARY KEY,
                seen_at  INTEGER NOT NULL
            );
        `);
        const put = db.prepare('INSERT OR REPLACE INTO accepted_tokens (hash, seen_at) VALUES (?, ?)');
        const get = db.prepare('SELECT seen_at FROM accepted_tokens WHERE hash = ?');
        const del = db.prepare('DELETE FROM accepted_tokens WHERE hash = ?');
        const prune = db.prepare('DELETE FROM accepted_tokens WHERE seen_at < ?');
        const count = db.prepare('SELECT COUNT(*) AS n FROM accepted_tokens');
        store = {
            put: (hash, at) => put.run(hash, at),
            seenAt: (hash) => get.get(hash)?.seen_at ?? null,
            drop: (hash) => del.run(hash),
            prune: (before) => prune.run(before),
            size: () => count.get().n,
            close: () => db.close(),
        };
    } else {
        const map = new Map();
        store = {
            put: (hash, at) => map.set(hash, at),
            seenAt: (hash) => map.get(hash) ?? null,
            drop: (hash) => map.delete(hash),
            prune: (before) => {
                for (const [hash, at] of map) if (at < before) map.delete(hash);
            },
            size: () => map.size,
            close: () => map.clear(),
        };
    }

    // A busy till sends the same token many times a minute; one write a minute is plenty.
    const lastWrite = new Map();

    return {
        /** The upstream answered a request carrying `authorization`. */
        observe(authorization, status) {
            if (!authorization) return;
            const hash = hashOf(authorization);
            if (status === 401) {
                store.drop(hash);
                lastWrite.delete(hash);
                return;
            }
            if (status < 200 || status >= 300) return;
            const at = now();
            if (at - (lastWrite.get(hash) ?? 0) < 60 * 1000) return;
            if (lastWrite.size > 1000) lastWrite.clear();
            lastWrite.set(hash, at);
            store.put(hash, at);
            store.prune(at - maxIdleMs);
        },

        /** May a local answer go to a request carrying `authorization`? */
        allows(authorization) {
            if (!authorization) return true;
            const seen = store.seenAt(hashOf(authorization));
            return seen !== null && now() - seen <= maxIdleMs;
        },

        stats() {
            return { accepted: store.size() };
        },

        close() {
            store.close();
        },
    };
}
