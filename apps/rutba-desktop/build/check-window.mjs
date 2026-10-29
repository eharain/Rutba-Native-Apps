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
//   3. the window has the size it was asked for.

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
        res.end(html(`<p id="done">callback</p><script>document.title = 'signed-in note=' + sessionStorage.getItem('trip') + ' code=' + new URLSearchParams(location.search).get('code');</script>`));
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
        ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
child.stdout.on('data', (d) => { out += d; });
child.stderr.on('data', (d) => { out += d; });

async function targets() {
    try {
        return (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page');
    } catch {
        return [];
    }
}

async function until(test, ms, what) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        const list = await targets();
        if (test(list)) return list;
        await wait(250);
    }
    check(false, `${what} (timed out)`);
    return targets();
}

function evaluate(target, expression) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(target.webSocketDebuggerUrl);
        ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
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

    // 3. The film size.
    const size = await evaluate(app, '[window.outerWidth, window.outerHeight].join("x")');
    check(size === '1456x910', `the window is the size asked for (${size})`);
} finally {
    child.kill();
    appServer.server.close();
    signIn.server.close();
    await wait(1500);
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

if (failures) {
    console.log(`\n${failures} failed. Shell output:\n${out}`);
    process.exit(1);
}
console.log('\nshell check passed');
process.exit(0);
