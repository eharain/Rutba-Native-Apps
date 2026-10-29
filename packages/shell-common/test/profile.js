// Which app a shell is: the installer's key, then --app=, then RUTBA_APP.

import assert from 'node:assert/strict';
import test from 'node:test';
import { pickProfile, wantsLocal } from '../profile.js';

const apps = [
    { key: 'crm', name: 'Rutba CRM', url: 'https://crm.rutba.io' },
    { key: 'pos', name: 'Rutba Point of Sale', url: 'https://pos.rutba.io', local: { devPort: 4002, bridgePort: 4030 } },
];

test('an installed shell is its own app whatever it is started with', () => {
    assert.equal(pickProfile(apps, { packaged: 'crm', argv: ['--app=pos'], env: { RUTBA_APP: 'pos' } }).key, 'crm');
});

test('a development run names its app', () => {
    assert.equal(pickProfile(apps, { argv: ['electron', '.', '--app=pos'] }).key, 'pos');
    assert.equal(pickProfile(apps, { env: { RUTBA_APP: 'crm' } }).key, 'crm');
    assert.throws(() => pickProfile(apps, {}), /no app named/);
    assert.throws(() => pickProfile(apps, { env: { RUTBA_APP: 'nope' } }), /no app "nope"/);
});

test('local mode only where the profile has one', () => {
    assert.equal(wantsLocal(apps[1], { argv: ['--local'] }), true);
    assert.equal(wantsLocal(apps[1], { env: { RUTBA_MODE: 'local' } }), true);
    assert.equal(wantsLocal(apps[1], {}), false);
    assert.throws(() => wantsLocal(apps[0], { argv: ['--local'] }), /no local mode/);
});
