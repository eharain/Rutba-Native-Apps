# The desktop shell

One Electron shell, compiled once per consumer app (D-2026-10-29-04 in
`specs/DECISIONS.md`). It replaced three shell folders (`rutba-pos-desktop`,
`rutba-mail-desktop` and `rutba-studio-desktop`), which held the same code with
a different name and port each. Now there is one app,
[`rutba-desktop`](rutba-desktop/main.js), over
[`@rutba/shell-common`](../packages/shell-common/index.js), and one profile per
consumer app in [`rutba-desktop/profiles.json`](rutba-desktop/profiles.json).

The profiles are generated, never edited. `npm run profiles` in
`rutba-desktop` (or `node --no-warnings build/make-profiles.mjs`) reads the
three places consumer already keeps these facts:

| Fact | From |
|---|---|
| key, dev port, workspace | `consumer/config/apps.manifest.json` |
| production host | the SUITE table in `consumer/infra/deploy/rutba-io/fleet/run-fleet.sh` |
| name, description, group | `APP_META` in `consumer/packages/ui/lib/roles.js` |

Every SUITE app with a host of its own gets a profile: 44 apps on 2026-10-29.
The storefront (each tenant's own domain) and the realm (a sign-in host, not an
app) do not. The test suite fails while `profiles.json` differs from what
consumer's records say, whenever a consumer checkout sits beside this repo.

## What one installed app is

Each installer is the same code with one app's identity:

- its own appId (`io.rutba.desktop.<key>`), name ("Rutba CRM"), program folder,
  profile folder and taskbar button, so an installed CRM and an installed POS
  never share a session or a window;
- its packaged `package.json` names the app (`rutbaApp`), so an installed shell
  is that one app for good, whatever it is started with.

## Bound to its own host

Owner, 2026-10-29 (D-2026-10-29-06): "the shell should bound to one domain ,
sub domain only and not switch to new even if user tries to lead to other."
[`host-guard.js`](../packages/shell-common/host-guard.js) decides every
top-level navigation, redirect and new window:

| Address | What happens |
|---|---|
| the app's own origin (`https://crm.rutba.io`) | the app window goes there |
| a sign-in host (`auth.rutba.io`, the realm `auth.consumers.rutba.io`) | a sign-in window opens instead; when sign-in reaches the app's origin again (its `/auth/callback`), the app window takes that address and the sign-in window closes |
| any other web or mail address, another rutba.io subdomain included | refused in the shell, given to the person's own browser or mail program |
| `file:`, `javascript:`, `data:`, other schemes | nothing |

The sign-in window and the hand back are session-proposed in
D-2026-10-29-06. The app window keeps its own tab while sign-in happens
elsewhere, so the note an app leaves in `sessionStorage` before it goes to
sign in (`markTripPending` in consumer `packages/ui`) is still there when
the callback arrives. Frames inside a page, such as the realm's silent
sign-in check, are not navigation of the window and are left alone. The
shell has no Chromium menu: no DevTools, and no address bar the guard never
sees.

`RUTBA_APP_URL` points a shell at a dev server or a film tenant, but only at
an address on this computer (`localhost`, `127.0.0.1` or `[::1]`). A shipped
shell cannot be pointed at somebody else's site. A shell moved that way signs
in on this computer only: on the pages named in `RUTBA_SIGNIN_URLS`, or, with
none named, on any other loopback origin (a dev realm on :4003).

## Running it

```bat
rutba-desktop\run.bat crm          :: CRM against crm.rutba.io
rutba-desktop\run.bat pos local    :: the till's local mode: its dev server :4002 behind the bridge :4030
```

From anywhere in the estate: `native-apps crm`, `native-apps pos local`.

Without the batch file, from `rutba-desktop`:

```bat
npx electron . --app=crm
npx electron . --app=pos --local
set RUTBA_APP_URL=http://localhost:4005&& npx electron . --app=crm
```

Local mode starts the web app's dev server unless something already listens
on its port. That server reads the bridge's origin at runtime
(`RUTBA_API_ORIGIN`), and the shell's preload hands the same origin to the
page (`globalThis.__RUTBA_API_ORIGIN__`), which consumer's API resolver
prefers to the address baked into the build (consumer `ca95a78d`). Both are an
origin, `http://127.0.0.1:4030`; the resolver adds `/api`. Images follow it,
so `run.bat` also sets `RUTBA_IMAGES_UNOPTIMIZED=1`. The consumer API
(`api/core` on :4020) must be up: `consumer\devkit\dev-start-core.bat`.
Electron is installed once at the repo root by
[`..\native-build.bat`](../native-build.bat).

Only apps with a `local` entry in their profile have a local mode: `pos`,
`mail` and `studio`. Those are the three whose shells had one, with bridge ports
4030-4032, this repo's own band (outside every app port in consumer's manifest,
because a bridge is never a deployed service). D-2026-10-29-05 builds the offline
till out for POS.

The bridge keeps each read it passes in the app's profile folder
(`bridge\response-cache.sqlite`) and answers from it while the API cannot be
reached, each answer marked with its age
([packages/sync](../packages/sync/README.md#reads-while-offline)), and only
to a token the API has accepted. Writes still fail while offline; the outbox
is the next phase. `RUTBA_BRIDGE_CACHE_FILE=` (empty) runs the bridge
without it. The shell gives the bridge its page's origin, and the bridge
answers that page's CORS itself and calls the API without `Origin`
([the page's CORS](../packages/sync/README.md#the-pages-cors)), so no API's
allowlist has to name a till.

## Film and check runs

Rutba Office's film and check tools drive a window with the same switches,
and this shell takes them all, so those tools drive it unchanged:

| Switch | Effect |
|---|---|
| `RUTBA_WINDOW_SIZE=1456x910` | the page's own size (`innerWidth` x `innerHeight`), as Office's windows give it: a film run's app window has no frame and no menu bar, so window and page are one size |
| `RUTBA_WINDOW_DISPLAY=offscreen` | to the right of every display, still drawn and typed into (Chromium's occlusion check is off, background throttling too) |
| `RUTBA_WINDOW_DISPLAY=above` / `secondary` | above the primary display / centred on the largest other one |
| `--user-data-dir=<dir>` | a profile folder of the run's own, never the person's sign-in |
| `--remote-debugging-port=<port>` | Chromium's own: the app window and the sign-in window are both targets, so sign-in can be done off camera |
| `RUTBA_APP_URL=http://localhost:<port>` | a local film tenant (this computer only, as above) |

The sign-in window follows the placement too, so in an off-screen run it is
off screen as well. A window off every screen is shown at once rather than at
its first paint. The shell prints `[shell] ready <url>` on stdout when the app
window has loaded its first page of the app, so a tool can wait on that line
rather than guess.

`npm run check:window` in `rutba-desktop` is a real run in this mode against
stand-ins on 127.0.0.1, driven over the debugging port. It checks the sign-in
hand-back, the host lock, the AI tools and the film size, then runs the POS
shell in local mode: the page is handed the bridge's origin, the bridge
answers the page's CORS (the API stand-in, like a production API, allows no
127.0.0.1 origin), and with the stand-in stopped a signed-in read is answered
from the bridge's cache with its age (35 checks on 2026-10-30). Run it under
the machine-wide Electron lock (`private/office-release-tools/withlock.sh`).

## AI tools (MCP)

Each app's shell has AI tools an AI app on this computer can use over the
Model Context Protocol (D-2026-10-29-04). They are modelled on Rutba Office's
(`office apps/desktop/main/mcp`), and the protocol file is Office's own:

- **Off unless the person turns them on**, in the app's menu (*Rutba CRM >
  AI tools*): for this run, or always. *Copy the setup for an AI app* puts the
  `mcpServers` entry on the clipboard. That entry is the shell's own program
  run as Node (`ELECTRON_RUN_AS_NODE=1`, with `resources\mcp\start.cjs` in an
  installed copy, or `packages/shell-common/mcp/node.js --app=<key>` from the
  source).
- **They act only as the signed-in person**, in the app's own window. They
  read what the page shows and press what it offers, through an isolated
  world, never the page's scripts or its stored sign-in. The window is bound
  to its host, so nothing reaches another host.
- **Every press is asked first**, in a dialog over the app window, and happens
  only if the person allows it. Typing into a field saves nothing by itself.
  A password field is never typed into and its value is never read.
- **Every call is logged** in `ai-tools-log.jsonl` in the profile folder: the
  tool, the page path, whether it was done and how long it took, never what was
  read or typed. *Show what the AI tools did* opens its folder.
- The AI app's process opens no window and listens on no port. It reaches
  the running shell over a named pipe, keyed per run
  (`ai-tools-channel.json` in the profile folder, as Office does). With the
  shell closed or its tools off, a call says so and does nothing.

| Tool | Does |
|---|---|
| `app_status` | which app, its host, the page shown now |
| `read_page` | the page's text and headings (optionally after opening a path first) |
| `list_controls` | buttons, links and fields, each with a ref; links to other hosts marked |
| `open_page` | a page of this app, by path |
| `fill` | type into a field (never a password field) |
| `click` | press a control, after the person allows it |
| `screenshot` | a picture of the window |

API-level tools are next: one tool per `@rutba/api-client` descriptor, run as
the signed-in person and with writes confirmed. They can come now that the
repo is proprietary (owner, 2026-10-29: "Make it proprietary").

## Installers

```bat
npm run dist -- crm            :: from the repo root: dist\crm\ in apps\rutba-desktop
npm run dist -- crm books pos  :: several
npm run dist -- --all          :: every app in profiles.json
npm run dist -- crm --dir      :: unpacked only, a quick check
```

[`build/dist.mjs`](rutba-desktop/build/dist.mjs) stages each app (main.js,
profiles.json, a package.json with that app's identity, and the two workspace
packages copied in as real folders), then runs electron-builder with that
app's appId and name. The icon is the Rutba mark (management
`portal/apps/web/public/brand/icon-512.png`) for every app until apps have
icons of their own. Nothing is signed yet, and there is no updater.
