// profiles.json: one profile per app, each a distinct identity on its own
// rutba.io host, and the same as consumer's records say today when a consumer
// checkout sits beside this repo.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const file = JSON.parse(fs.readFileSync(path.join(appDir, 'profiles.json'), 'utf8'));
const consumer = path.resolve(process.env.RUTBA_CONSUMER_DIR ?? path.join(appDir, '..', '..', '..', 'consumer'));

test('every profile is its own app on its own rutba.io host', () => {
    assert.ok(file.apps.length > 0);
    const seen = { key: new Set(), appId: new Set(), url: new Set(), name: new Set() };
    for (const p of file.apps) {
        for (const k of Object.keys(seen)) {
            assert.ok(!seen[k].has(p[k]), `${k} ${p[k]} twice`);
            seen[k].add(p[k]);
        }
        assert.match(p.url, /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.rutba\.io$/, p.key);
        assert.equal(p.appId, `io.rutba.desktop.${p.key}`);
        assert.ok(p.name.startsWith('Rutba '), p.name);
    }
    assert.deepEqual(file.signIn, ['https://auth.rutba.io', 'https://auth.consumers.rutba.io']);
    assert.ok(!file.apps.some((p) => file.signIn.includes(p.url)), 'a sign-in host is not an app');
});

test('the till has its local mode', () => {
    const pos = file.apps.find((p) => p.key === 'pos');
    assert.equal(pos.url, 'https://pos.rutba.io');
    assert.deepEqual(pos.local, { devPort: 4002, bridgePort: 4030, upstream: 'http://127.0.0.1:4020' });
});

test('profiles.json is what consumer records say now', { skip: !fs.existsSync(path.join(consumer, 'config', 'apps.manifest.json')) && 'no consumer checkout beside this repo' }, async () => {
    const { makeProfiles } = await import('../build/make-profiles.mjs');
    assert.deepEqual(await makeProfiles(consumer), file, 'stale: run npm run profiles in apps/rutba-desktop');
});
