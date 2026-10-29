// The one Rutba desktop shell (D-2026-10-29-04): the same shell, compiled once
// per consumer app. apps/rutba-desktop names the app (its profile); everything
// a shell does lives here.
//
// What it keeps:
//
//   - Bound to its app's host (D-2026-10-29-06, host-guard.js). The app window
//     only ever shows the app's own origin. Signing in, which needs the realm
//     and auth.rutba.io, happens in a sign-in window that hands back to the
//     app window once it reaches the app's origin again; any other address is
//     refused in the shell and given to the person's own browser.
//   - One app, one profile folder, one taskbar identity: an installed CRM and
//     an installed POS never share a session, a window or a taskbar button.
//   - Local mode (the till's own copy behind the bridge, D-2026-10-29-05): the
//     bridge runs in a UtilityProcess, never the main process
//     (docs/offline-pos-options.md section 13.1), and the app in the window is
//     the unchanged web app pointed at it. Offline is a property of the host,
//     not the app (docs/offline-desktop-program/README.md).
//   - The switches Rutba Office's film and check tools use (display.js,
//     --user-data-dir, --remote-debugging-port), so those tools drive this
//     shell the way they drive Office.

import { app, BrowserWindow, clipboard, Menu, screen, shell, utilityProcess } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { forcedSize, isHiddenPlacement, windowBounds } from './display.js';
import { resolveOrigins, route } from './host-guard.js';
import { openChannel } from './mcp/channel.js';
import { createTools } from './mcp/tools.js';
import { wantsLocal } from './profile.js';

export { pickProfile, wantsLocal } from './profile.js';
export { resolveOrigins, route, isLoopback, SIGN_IN_ORIGINS } from './host-guard.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OFFLINE_PAGE = path.join(here, 'pages', 'unreachable.html');

/**
 * @param {object} profile   one entry of apps/rutba-desktop/profiles.json
 * @param {{ argv?: string[], env?: Record<string,string|undefined> }} [from]
 */
export function startShell(profile, { argv = process.argv, env = process.env } = {}) {
    const local = wantsLocal(profile, { argv, env });
    const origins = local
        ? resolveOrigins(profile, { ...env, RUTBA_APP_URL: env.RUTBA_APP_URL || `http://127.0.0.1:${profile.local.devPort}` })
        : resolveOrigins(profile, env);
    const hidden = isHiddenPlacement(env);
    const film = Boolean(forcedSize(env.RUTBA_WINDOW_SIZE));
    // Local mode: the bridge's origin, which the app's API resolver prefers
    // to the address baked into its build (consumer api-url-resolver.js,
    // RUNTIME_API_ORIGIN_GLOBAL; 02-desktop-shell.md option B). An origin
    // only: the resolver adds the configured `/api` after it.
    const bridgePort = local ? Number(env.RUTBA_BRIDGE_PORT ?? profile.local.bridgePort) : null;
    const apiOrigin = local ? `http://127.0.0.1:${bridgePort}` : null;

    // Before ready: the profile folder and the taskbar identity. A film or a
    // check run names its own folder (--user-data-dir), so it never touches
    // the person's own sign-in; otherwise the app's name makes its own folder
    // (an installer's productName does the same).
    const dataDir = argv.find((a) => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
    if (!app.isPackaged) app.setName(profile.name);
    if (dataDir) app.setPath('userData', path.resolve(dataDir));
    if (process.platform === 'win32') app.setAppUserModelId(profile.appId);
    // An off-screen window is still drawn and typed into: Chromium is told not
    // to count it as hidden (as Office's office-shell main.js does).
    if (hidden) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

    if (!app.requestSingleInstanceLock()) {
        app.quit();
        return;
    }

    let main = null;
    let signIn = null;
    let bridge = null;
    const boundsFile = () => path.join(app.getPath('userData'), 'window.json');

    function savedBounds() {
        try {
            return JSON.parse(fs.readFileSync(boundsFile(), 'utf8'));
        } catch {
            return null;
        }
    }

    function makeWindow(kind, bounds, parent) {
        const win = new BrowserWindow({
            ...bounds,
            // A film asks for the page's own size (RUTBA_WINDOW_SIZE=1456x910 is
            // a 1456x910 page, as Office's windows give it). The app window of
            // a film run has no frame, so window and page are one size: asking
            // Windows for a content size gave 1464x935 away from every display.
            frame: !(film && kind === 'app'),
            title: profile.name,
            show: false,
            parent,
            autoHideMenuBar: true,
            backgroundColor: '#ffffff',
            webPreferences: {
                preload: path.join(here, 'preload.cjs'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                backgroundThrottling: !hidden,
                additionalArguments: [
                    `--rutba-app=${profile.key}`,
                    `--rutba-window=${kind}`,
                    `--rutba-mode=${local ? 'local' : 'online'}`,
                    // The app window only: the sign-in window shows another host.
                    ...(apiOrigin && kind === 'app' ? [`--rutba-api-origin=${apiOrigin}`] : []),
                ],
            },
        });
        // A window off every screen is shown at once rather than at its first
        // paint: a capture of a window not shown yet waits for a frame that a
        // slow first start may take long to give.
        if (hidden) win.showInactive();
        else win.once('ready-to-show', () => win.show());
        // No menu bar to take height off the top of a film.
        if (film && kind === 'app') win.removeMenu();
        guard(win, kind);
        return win;
    }

    function openOutside(url) {
        // A window check (build/check-window.mjs) asks what would have been
        // handed out rather than opening the person's browser.
        if (env.RUTBA_SHELL_CHECK === '1') {
            process.stdout.write(`[outside] ${url}\n`);
            return;
        }
        shell.openExternal(url).catch(() => {});
    }

    function openSignIn(url) {
        if (signIn && !signIn.isDestroyed()) {
            signIn.loadURL(url);
            if (!hidden) signIn.focus();
            return;
        }
        const size = { width: 520, height: 760 };
        const bounds = hidden
            ? windowBounds({ env: { RUTBA_WINDOW_DISPLAY: env.RUTBA_WINDOW_DISPLAY }, displays: screen.getAllDisplays(), primary: screen.getPrimaryDisplay(), saved: size })
            : size;
        signIn = makeWindow('signin', bounds, hidden ? undefined : main);
        signIn.on('closed', () => {
            signIn = null;
        });
        signIn.loadURL(url);
    }

    // The sign-in window has reached the app's origin (its callback): the app
    // window takes that address, in its own tab, where the note the app left
    // in sessionStorage before it went to sign in is still kept.
    function handBack(url) {
        main?.loadURL(url);
        if (signIn && !signIn.isDestroyed()) signIn.close();
    }

    function isOwnPage(url) {
        return url.startsWith(pathToFileURL(OFFLINE_PAGE).href);
    }

    function guard(win, kind) {
        const wc = win.webContents;
        const steer = (event, legacyUrl) => {
            const url = event?.url ?? legacyUrl;
            if (event?.isMainFrame === false) return;
            const where = route(url, origins);
            if (kind === 'app' ? where === 'app' : where === 'signin') return;
            event.preventDefault();
            if (where === 'signin') openSignIn(url);
            else if (where === 'app') handBack(url);
            else if (where === 'outside') openOutside(url);
        };
        wc.on('will-navigate', steer);
        wc.on('will-redirect', steer);
        // A page that got somewhere else all the same (a navigation Electron
        // does not ask about) is put back.
        wc.on('did-navigate', (_e, url) => {
            if (isOwnPage(url)) return;
            const where = route(url, origins);
            if (kind === 'app' && where !== 'app') win.loadURL(origins.url);
            if (kind === 'signin' && where !== 'signin') win.close();
        });
        wc.setWindowOpenHandler(({ url }) => {
            const where = route(url, origins);
            if (where === 'app' && kind === 'app') {
                return {
                    action: 'allow',
                    overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } },
                };
            }
            if (where === 'app') handBack(url);
            else if (where === 'signin') openSignIn(url);
            else if (where === 'outside') openOutside(url);
            return { action: 'deny' };
        });
        wc.on('did-create-window', (child) => guard(child, 'app'));
        wc.on('will-attach-webview', (event) => event.preventDefault());
        // The web app is not reachable (no connection, the host down): a page of
        // the shell's own says so and tries again, rather than Chromium's error.
        wc.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
            if (!isMainFrame || code === -3 /* ABORTED: a navigation we stopped */ || kind !== 'app') return;
            if (route(url, origins) !== 'app') return;
            win.loadFile(OFFLINE_PAGE, { query: { url, name: profile.name } });
        });
    }

    function startBridge() {
        bridge = utilityProcess.fork(path.join(here, 'bridge-host.js'), [], {
            serviceName: `rutba-bridge:${profile.key}`,
            env: {
                ...process.env,
                RUTBA_BRIDGE_UPSTREAM: env.RUTBA_BRIDGE_UPSTREAM ?? profile.local.upstream,
                RUTBA_BRIDGE_PORT: String(bridgePort),
                // The response cache lives in this app's own profile folder
                // (packages/sync lib/cache.js); an empty value turns it off.
                RUTBA_BRIDGE_CACHE_FILE: env.RUTBA_BRIDGE_CACHE_FILE ?? path.join(app.getPath('userData'), 'bridge', 'response-cache.sqlite'),
                // The one page this shell shows: the bridge answers its CORS
                // itself and calls the API as a server would (packages/sync
                // lib/cors.js), so no API's allowlist has to name a till.
                RUTBA_BRIDGE_CORS_ORIGINS: origins.app,
                // A single till never opens a port to the shop network
                // (offline-pos-options.md section 10.3). LAN exposure is phase
                // 4's decision, and needs this overridden deliberately.
                RUTBA_BRIDGE_HOST: env.RUTBA_BRIDGE_HOST ?? '127.0.0.1',
            },
            stdio: 'pipe',
        });
        bridge.stdout?.on('data', (d) => process.stdout.write(`[bridge] ${d}`));
        bridge.stderr?.on('data', (d) => process.stderr.write(`[bridge] ${d}`));
        bridge.on('exit', (code) => {
            process.stderr.write(`[bridge] exited code=${code}\n`);
            bridge = null;
        });
    }

    function createMain() {
        const bounds = windowBounds({ env, displays: screen.getAllDisplays(), primary: screen.getPrimaryDisplay(), saved: savedBounds() });
        main = makeWindow('app', { ...bounds, minWidth: 800, minHeight: 560 }, undefined);
        main.on('close', () => {
            if (hidden || env.RUTBA_WINDOW_SIZE) return;
            try {
                fs.writeFileSync(boundsFile(), JSON.stringify(main.getNormalBounds()));
            } catch {
                /* the next start uses the default size */
            }
        });
        main.on('closed', () => {
            main = null;
        });
        // One line when the app window has loaded its first page of the app,
        // for a tool that drives the window to wait on (a film, a check).
        const ready = (_e) => {
            const url = main?.webContents.getURL() ?? '';
            if (route(url, origins) !== 'app') return;
            main.webContents.off('did-finish-load', ready);
            process.stdout.write(`[shell] ready ${url}\n`);
        };
        main.webContents.on('did-finish-load', ready);
        main.loadURL(origins.url);
    }

    // AI tools (MCP, D-2026-10-29-04): off unless the person turns them on,
    // for this run or always, as in Rutba Office (D-2026-10-16-06). While on,
    // the channel an AI app's tools reach this window by is open (mcp/).
    let aiMode = 'off';
    let channel = null;
    const aiFile = () => path.join(app.getPath('userData'), 'ai-tools.json');
    const logFile = () => path.join(app.getPath('userData'), 'ai-tools-log.jsonl');

    async function setAi(mode) {
        aiMode = mode;
        if (mode !== 'session') {
            try {
                fs.writeFileSync(aiFile(), JSON.stringify({ always: mode === 'always' }));
            } catch {
                /* the next start is off */
            }
        }
        if (mode === 'off') {
            channel?.close();
            channel = null;
        } else if (!channel) {
            // A check run answers the press dialog itself (build/check-window.mjs).
            const answer = env.RUTBA_SHELL_CHECK === '1' ? env.RUTBA_SHELL_CHECK_CONFIRM : null;
            const tools = createTools({
                profile,
                origins,
                getWindow: () => main,
                dataDir: app.getPath('userData'),
                confirm: answer ? async () => answer === 'allow' : null,
            });
            channel = await openChannel({
                dir: app.getPath('userData'),
                handle: (method, params) => {
                    if (method !== 'call') throw new Error(`no method ${method}`);
                    if (aiMode === 'off') throw new Error('closed');
                    return tools.call(params.name, params.args);
                },
            });
        }
        buildMenu();
    }

    // What an AI app is given to start these tools: this program, run as Node.
    function aiSetup() {
        const args = app.isPackaged
            ? [path.join(process.resourcesPath, 'mcp', 'start.cjs')]
            : [path.join(here, 'mcp', 'node.js'), `--app=${profile.key}`];
        if (dataDir) args.push(`--user-data-dir=${path.resolve(dataDir)}`);
        return { mcpServers: { [`rutba-${profile.key}`]: { command: process.execPath, args, env: { ELECTRON_RUN_AS_NODE: '1' } } } };
    }

    function buildMenu() {
        // No menu of Chromium's own: a View menu would offer DevTools and an
        // address the guard never sees. Reload and zoom stay on the keyboard.
        Menu.setApplicationMenu(Menu.buildFromTemplate([
            {
                label: profile.name,
                submenu: [
                    {
                        label: 'AI tools',
                        submenu: [
                            { label: 'Off', type: 'radio', checked: aiMode === 'off', click: () => setAi('off') },
                            { label: `On until ${profile.name} closes`, type: 'radio', checked: aiMode === 'session', click: () => setAi('session') },
                            { label: 'Always on', type: 'radio', checked: aiMode === 'always', click: () => setAi('always') },
                            { type: 'separator' },
                            { label: 'Copy the setup for an AI app', click: () => clipboard.writeText(JSON.stringify(aiSetup(), null, 2)) },
                            { label: 'Show what the AI tools did', click: () => shell.showItemInFolder(logFile()) },
                        ],
                    },
                    { type: 'separator' },
                    { role: 'reload' },
                    { role: 'resetZoom' },
                    { role: 'zoomIn' },
                    { role: 'zoomOut' },
                    { type: 'separator' },
                    { role: 'quit' },
                ],
            },
            { role: 'editMenu' },
        ]));
    }

    app.on('second-instance', () => {
        if (!main) return;
        if (main.isMinimized()) main.restore();
        main.focus();
    });

    app.whenReady().then(async () => {
        buildMenu();
        if (local) startBridge();
        createMain();
        let always = false;
        try {
            always = JSON.parse(fs.readFileSync(aiFile(), 'utf8')).always === true;
        } catch {
            /* off */
        }
        const asked = env.RUTBA_AI_TOOLS;
        if (asked === 'session' || asked === 'always' || always) await setAi(asked === 'session' ? 'session' : 'always');
    });

    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit();
    });

    app.on('will-quit', () => {
        channel?.close();
        channel = null;
        bridge?.kill();
        bridge = null;
    });

    return { origins, local };
}
