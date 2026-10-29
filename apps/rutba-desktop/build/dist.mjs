// Installers for the one shell, one per consumer app (D-2026-10-29-04): the
// same code each time, with that app's identity. Each installer has its own
// appId (io.rutba.desktop.<key>), name ("Rutba CRM"), program folder,
// profile folder and taskbar identity, and its packaged package.json names
// the app (`rutbaApp`), so an installed shell is that one app for good.
//
//   node build/dist.mjs crm                 dist/crm/  (Windows, NSIS)
//   node build/dist.mjs crm books pos       several
//   node build/dist.mjs --all               every app in profiles.json
//   node build/dist.mjs crm --dir           unpacked only, no installer (a quick check)
//
// The app is staged first into build/stage/<key>: main.js, profiles.json, the
// package.json with that app's identity, and the two workspace packages it
// runs (@rutba/shell-common, @rutba/sync, neither with a dependency of its
// own) copied in as real folders, so electron-builder never walks the
// workspace's links.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const root = path.resolve(appDir, '..', '..');
const own = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
const { apps } = JSON.parse(fs.readFileSync(path.join(appDir, 'profiles.json'), 'utf8'));
const electronVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;

const args = process.argv.slice(2);
const dirOnly = args.includes('--dir');
const keys = args.includes('--all') ? apps.map((a) => a.key) : args.filter((a) => !a.startsWith('--'));
if (!keys.length) {
    console.error('usage: node build/dist.mjs <app...> | --all  [--dir]');
    process.exit(1);
}

const PACKAGES = { '@rutba/shell-common': path.join(root, 'packages', 'shell-common'), '@rutba/sync': path.join(root, 'packages', 'sync') };
const SKIP = new Set(['node_modules', 'test', '.git']);

function copyTree(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        if (SKIP.has(entry.name)) continue;
        const a = path.join(from, entry.name);
        const b = path.join(to, entry.name);
        if (entry.isDirectory()) copyTree(a, b);
        else fs.copyFileSync(a, b);
    }
}

function stage(profile) {
    const dir = path.join(here, 'stage', profile.key);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ['main.js', 'profiles.json']) fs.copyFileSync(path.join(appDir, f), path.join(dir, f));
    for (const [name, from] of Object.entries(PACKAGES)) copyTree(from, path.join(dir, 'node_modules', ...name.split('/')));
    const pkg = {
        name: `rutba-${profile.key}`,
        productName: profile.name,
        version: own.version,
        private: true,
        license: own.license,
        description: profile.description,
        author: own.author,
        type: 'module',
        main: 'main.js',
        rutbaApp: profile.key,
        dependencies: Object.fromEntries(Object.keys(PACKAGES).map((n) => [n, '*'])),
    };
    fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
    return dir;
}

function config(profile, dir) {
    return {
        appId: profile.appId,
        productName: profile.name,
        executableName: `rutba-${profile.key}`,
        copyright: 'Copyright (C) 2026 Tech Style Ltd',
        electronVersion,
        npmRebuild: false,
        nodeGypRebuild: false,
        directories: { output: path.join(appDir, 'dist', profile.key), buildResources: here },
        files: ['**/*'],
        asar: true,
        // The AI tools' start file sits beside the archive, where an AI app can name it (mcp/start.cjs).
        extraResources: [{ from: path.join(dir, 'node_modules', '@rutba', 'shell-common', 'mcp', 'start.cjs'), to: 'mcp/start.cjs' }],
        win: { target: dirOnly ? ['dir'] : ['nsis'], icon: path.join(here, 'icon.png') },
        nsis: {
            oneClick: false,
            perMachine: false,
            allowToChangeInstallationDirectory: true,
            shortcutName: profile.name,
            artifactName: `${profile.name.replace(/\s+/g, '-')}-Setup-\${version}.\${ext}`,
            uninstallDisplayName: profile.name,
        },
    };
}

const builder = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');
let failed = 0;
for (const key of keys) {
    const profile = apps.find((a) => a.key === key);
    if (!profile) {
        console.error(`no app "${key}" in profiles.json`);
        failed++;
        continue;
    }
    const dir = stage(profile);
    const cfgFile = path.join(dir, '..', `${key}.builder.json`);
    fs.writeFileSync(cfgFile, JSON.stringify(config(profile, dir), null, 2));
    console.log(`\n== ${profile.name} (${profile.appId})`);
    const run = spawnSync(builder, ['--projectDir', dir, '--config', cfgFile, '--win', '--publish', 'never'], { stdio: 'inherit', shell: process.platform === 'win32' });
    if (run.status !== 0) failed++;
}
process.exit(failed ? 1 : 0);
