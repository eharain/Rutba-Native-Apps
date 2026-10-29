// Where a shell's windows may go (D-2026-10-29-06): each app's shell is bound
// to its own host, and its window never moves to another domain or subdomain,
// whatever link or address the person follows.
//
// Pure, so the rules are tested without Electron (test/host-guard.js). The
// shell asks route() about every top-level navigation, redirect and new
// window, and acts on the answer:
//
//   'app'      the app's own origin: the app window goes there.
//   'signin'   a sign-in host (auth.rutba.io, the realm auth.consumers.rutba.io):
//              never the app window; the sign-in window takes it, and hands
//              back to the app window once it reaches the app's origin.
//   'outside'  any other web or mail address: refused in the shell, given to
//              the person's own browser or mail program instead.
//   'refuse'   anything else (file:, javascript:, data:, custom schemes): nothing.
//
// Frames inside the page (the realm's silent sign-in check) are not navigation
// of the window, and are left to the page's own Content-Security-Policy.

/** The sign-in hosts a production build may hand to its sign-in window. */
export const SIGN_IN_ORIGINS = ['https://auth.rutba.io', 'https://auth.consumers.rutba.io'];

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function parse(url) {
    try {
        return new URL(url);
    } catch {
        return null;
    }
}

/** True for an http address on this computer (localhost, 127.0.0.1, [::1]). */
export function isLoopback(url) {
    const u = parse(url);
    return Boolean(u && (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK.has(u.hostname));
}

/**
 * The origins one shell may use, from its profile and the environment.
 *
 * A build points at its profile's host. RUTBA_APP_URL moves it, for a
 * developer's dev server or a film tenant, but only to an address on this
 * computer: a shipped shell cannot be pointed at somebody else's site. When it
 * is moved, RUTBA_SIGNIN_URLS names the local sign-in pages (also loopback
 * only); without it every other loopback origin counts as sign-in, which keeps
 * a dev realm on :4003 working with no setting and still never leaves the
 * machine.
 *
 * @param {{ url: string, signIn?: string[] }} profile
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ url: string, app: string, signIn: string[], anyLoopbackSignIn: boolean }}
 */
export function resolveOrigins(profile, env = {}) {
    const override = env.RUTBA_APP_URL?.trim();
    if (override && !isLoopback(override)) {
        throw new Error(`RUTBA_APP_URL must be an address on this computer (localhost, 127.0.0.1, [::1]), not ${override}`);
    }
    const url = override || profile.url;
    const app = parse(url)?.origin;
    if (!app || app === 'null') throw new Error(`not a web address: ${url}`);

    if (!override) {
        return { url, app, signIn: [...(profile.signIn ?? SIGN_IN_ORIGINS)], anyLoopbackSignIn: false };
    }
    const named = (env.RUTBA_SIGNIN_URLS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const s of named) {
        if (!isLoopback(s)) throw new Error(`RUTBA_SIGNIN_URLS must name addresses on this computer, not ${s}`);
    }
    return { url, app, signIn: named.map((s) => new URL(s).origin), anyLoopbackSignIn: named.length === 0 };
}

/**
 * What to do with one address. `origins` is resolveOrigins()'s answer.
 * @returns {'app' | 'signin' | 'outside' | 'refuse'}
 */
export function route(url, origins) {
    const u = parse(url);
    if (!u) return 'refuse';
    if (u.protocol === 'mailto:' || u.protocol === 'tel:') return 'outside';
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'refuse';
    if (u.origin === origins.app) return 'app';
    if (origins.signIn.includes(u.origin)) return 'signin';
    if (origins.anyLoopbackSignIn && LOOPBACK.has(u.hostname)) return 'signin';
    return 'outside';
}
