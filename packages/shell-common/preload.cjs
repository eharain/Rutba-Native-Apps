// Preload for the Rutba desktop shell. Sandboxed, so CommonJS it is.
//
// The app in the window is the unchanged web app - it must not grow a
// desktop branch. What legitimately crosses here is shell chrome: which app
// and mode this is, and later connectivity state and the outbox queue, read
// from GET /bridge/status (02-desktop-shell.md, "Connectivity and the queue
// live in shell chrome").

const { contextBridge } = require('electron');

function arg(name) {
    const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : null;
}

contextBridge.exposeInMainWorld('rutbaShell', {
    platform: process.platform,
    app: arg('rutba-app'),
    mode: arg('rutba-mode'),
});

// Local mode: the bridge's origin (http://127.0.0.1:<port>), for the app's
// API resolver to prefer over the address baked into its build (consumer
// api-url-resolver.js, RUNTIME_API_ORIGIN_GLOBAL). A preload runs before the
// page's scripts, and the resolver fixes its base when api.js is imported,
// so set here it is in time; set any later it would not be.
const apiOrigin = arg('rutba-api-origin');
if (apiOrigin) contextBridge.exposeInMainWorld('__RUTBA_API_ORIGIN__', apiOrigin);
