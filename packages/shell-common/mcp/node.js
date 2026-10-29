// The AI tools for an AI app on this computer (D-2026-10-29-04), started by
// that app as the shell's own program running as Node, the way Rutba Office's
// are (office apps/desktop/main/mcp/node.js):
//
//   ELECTRON_RUN_AS_NODE=1 "Rutba CRM.exe" "<resources>\mcp\start.cjs"
//   ELECTRON_RUN_AS_NODE=1 electron packages/shell-common/mcp/node.js --app=crm   (development)
//
// The app's menu (AI tools, Copy the setup for an AI app) gives the line
// ready to paste. Run as Node, it opens no window and listens on no port; its
// standard input and output carry the protocol and nothing else. The tools
// themselves run in the shell that is open and signed in (tools.js), reached
// over its channel (channel.js): with that shell closed, or its AI tools off,
// they say so and do nothing.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS, instructions } from './catalogue.js';
import { callChannel } from './channel.js';
import { createServer, serve } from './protocol.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The app folder: an installed copy's archive root, or apps/rutba-desktop in the source. */
function appRoot() {
    for (const dir of [path.resolve(here, '..', '..', '..', '..'), path.resolve(here, '..', '..', '..', 'apps', 'rutba-desktop')]) {
        if (fs.existsSync(path.join(dir, 'profiles.json'))) return dir;
    }
    throw new Error('profiles.json not found beside the shell');
}

/** The profile folder the shell of `name` uses (Electron's userData for that name). */
export function profileFolder(name, argv = process.argv) {
    const asked = argv.find((a) => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
    if (asked) return path.resolve(asked);
    const base = process.platform === 'win32'
        ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
        : process.platform === 'darwin'
            ? path.join(os.homedir(), 'Library', 'Application Support')
            : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    return path.join(base, name);
}

export async function main(argv = process.argv) {
    const root = appRoot();
    const { apps } = JSON.parse(fs.readFileSync(path.join(root, 'profiles.json'), 'utf8'));
    const own = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const key = own.rutbaApp || argv.find((a) => a.startsWith('--app='))?.slice('--app='.length) || process.env.RUTBA_APP;
    const profile = apps.find((a) => a.key === key);
    if (!profile) {
        process.stderr.write(`Name the app: --app=<key>, one of ${apps.map((a) => a.key).join(', ')}\n`);
        process.exit(1);
    }
    const dir = profileFolder(profile.name, argv);
    const closed = `${profile.name} is not open with its AI tools on. Open ${profile.name}, sign in, and turn them on in its menu (${profile.name} > AI tools). Nothing was done.`;

    const server = createServer({
        name: `rutba-${profile.key}`,
        version: own.version,
        instructions: instructions(profile),
        tools: {
            list: () => TOOLS,
            async call(name, args) {
                try {
                    // A press waits for the person's answer in the window.
                    return await callChannel(dir, 'call', { name, args }, { timeoutMs: name === 'click' ? 10 * 60000 : 90000 });
                } catch (err) {
                    const why = err?.message === 'closed' ? closed : `${profile.name} did not answer: ${err?.message || err}`;
                    return { content: [{ type: 'text', text: why }], isError: true };
                }
            },
        },
    });
    await serve(server, process.stdin, process.stdout);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((err) => {
        process.stderr.write(`${err?.stack || err}\n`);
        process.exit(1);
    });
}
