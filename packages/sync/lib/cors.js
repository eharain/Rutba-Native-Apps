/**
 * CORS for the page the bridge serves, answered by the bridge itself.
 *
 * The till's page (the shell's local web app, `http://127.0.0.1:4002`) and the
 * bridge are two origins, so every API call the page makes is a CORS request.
 * Passed through verbatim, the upstream's own CORS would decide it, and it
 * cannot: a production API's allowlist does not name a till's loopback origin
 * (nor should it, since every till's port is its own), and the replica core
 * the bridge will host offline has no allowlist at all. So for the origins it
 * is given (`corsOrigins`, the shell's own page) the bridge is the
 * browser-facing server:
 *
 * - it answers their preflights itself, online or offline, and they never
 *   reach the upstream;
 * - it sends their requests up **without** `Origin`, as the server-to-server
 *   caller it is (api/core reads `Origin` for CORS only);
 * - it writes the CORS headers of the answer itself, live or kept, and drops
 *   whatever CORS headers the upstream sent.
 *
 * Any other origin is passed through verbatim, as in phase 1, and the
 * upstream decides. With no `corsOrigins` the bridge does none of this.
 */

/** Methods the page may use; api/core's own list (api/core/src/http/cors.js). */
export const CORS_METHODS = 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS';

/** What a script on the page may read besides the safelisted headers: a kept answer's age. */
export const CORS_EXPOSED = 'Age, X-Rutba-Bridge-Cache';

/** Chromium keeps a preflight's answer for two hours at most, whatever is asked. */
const MAX_AGE_S = 7200;

/** Each entry made an origin (`scheme://host:port`), or refused. */
export function parseCorsOrigins(value) {
    if (value === undefined || value === null || value === '') return [];
    const list = Array.isArray(value) ? value : String(value).split(',');
    return list
        .map((entry) => String(entry).trim())
        .filter(Boolean)
        .map((entry) => {
            let url;
            try {
                url = new URL(entry);
            } catch {
                throw new Error(`sync-core: corsOrigins entry is not a URL: ${entry}`);
            }
            if (url.protocol !== 'http:' && url.protocol !== 'https:') {
                throw new Error(`sync-core: corsOrigins entry must be http: or https:, got ${entry}`);
            }
            return url.origin;
        });
}

export function createCors({ corsOrigins = [] } = {}) {
    const owned = new Set(corsOrigins);

    return {
        enabled: owned.size > 0,

        /** The request's Origin when the bridge answers CORS for it, else null. */
        owns(req) {
            const origin = req.headers.origin;
            return origin && owned.has(origin) ? origin : null;
        },

        /** A preflight from an owned origin, answered here: whatever it asks leave for. */
        answerPreflight(req, res, origin) {
            const asked = req.headers['access-control-request-headers'];
            res.writeHead(204, [
                'Access-Control-Allow-Origin', origin,
                'Access-Control-Allow-Credentials', 'true',
                'Access-Control-Allow-Methods', CORS_METHODS,
                ...(asked ? ['Access-Control-Allow-Headers', asked] : []),
                'Access-Control-Max-Age', String(MAX_AGE_S),
                'Vary', 'Origin, Access-Control-Request-Headers',
                'Content-Length', '0',
            ]);
            res.end();
        },

        /** The request's headers for the upstream: no Origin, as a server calls. */
        withoutOrigin(headers) {
            for (const name of Object.keys(headers)) {
                if (name.toLowerCase() === 'origin') delete headers[name];
            }
            return headers;
        },

        /** An answer's headers for an owned origin: the upstream's CORS headers out, the bridge's in. */
        decorate(rawHeaders, origin) {
            const out = [];
            let vary = null;
            for (let i = 0; i < rawHeaders.length; i += 2) {
                const lower = String(rawHeaders[i]).toLowerCase();
                if (lower.startsWith('access-control-')) continue;
                if (lower === 'vary') {
                    vary = String(rawHeaders[i + 1]);
                    continue;
                }
                out.push(rawHeaders[i], rawHeaders[i + 1]);
            }
            const varies = !vary ? 'Origin' : vary.trim() === '*' || /(^|,)\s*origin\s*(,|$)/i.test(vary) ? vary : `${vary}, Origin`;
            out.push(
                'Access-Control-Allow-Origin', origin,
                'Access-Control-Allow-Credentials', 'true',
                'Access-Control-Expose-Headers', CORS_EXPOSED,
                'Vary', varies,
            );
            return out;
        },
    };
}
