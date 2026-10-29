// The host lock (D-2026-10-29-06): a shell's window stays on its app's own
// origin; sign-in hosts go to the sign-in window; everything else leaves the
// shell for the person's own browser, or goes nowhere.

import assert from 'node:assert/strict';
import test from 'node:test';
import { isLoopback, resolveOrigins, route, SIGN_IN_ORIGINS } from '../host-guard.js';

const crm = { url: 'https://crm.rutba.io', signIn: SIGN_IN_ORIGINS };

test('a production build is bound to its own host', () => {
    const o = resolveOrigins(crm, {});
    assert.equal(o.app, 'https://crm.rutba.io');
    assert.equal(route('https://crm.rutba.io/contacts?id=4', o), 'app');
    assert.equal(route('https://crm.rutba.io:443/', o), 'app');
});

test('another subdomain, another domain or a look-alike is never the app', () => {
    const o = resolveOrigins(crm, {});
    for (const url of [
        'https://books.rutba.io/',
        'https://rutba.io/',
        'https://www.rutba.io/',
        'https://crm.rutba.io.evil.example/',
        'https://evil.example/?u=https://crm.rutba.io',
        'http://crm.rutba.io/',
        'https://crm.rutba.io:8443/',
        'https://example.com/',
    ]) {
        assert.equal(route(url, o), 'outside', url);
    }
});

test('the sign-in hosts go to the sign-in window, never the app window', () => {
    const o = resolveOrigins(crm, {});
    assert.equal(route('https://auth.consumers.rutba.io/authorize?redirect_uri=x', o), 'signin');
    assert.equal(route('https://auth.rutba.io/login', o), 'signin');
    assert.equal(route('https://auth.rutba.io.evil.example/login', o), 'outside');
});

test('schemes other than the web and mail go nowhere', () => {
    const o = resolveOrigins(crm, {});
    assert.equal(route('mailto:someone@example.com', o), 'outside');
    assert.equal(route('tel:+441234', o), 'outside');
    for (const url of ['file:///C:/Windows/', 'javascript:alert(1)', 'data:text/html,hi', 'ms-settings:', 'not a url', '']) {
        assert.equal(route(url, o), 'refuse', url);
    }
});

test('RUTBA_APP_URL moves a shell only to this computer', () => {
    assert.throws(() => resolveOrigins(crm, { RUTBA_APP_URL: 'https://books.rutba.io' }), /this computer/);
    assert.throws(() => resolveOrigins(crm, { RUTBA_APP_URL: 'https://localhost.evil.example' }), /this computer/);
    const o = resolveOrigins(crm, { RUTBA_APP_URL: 'http://localhost:4005' });
    assert.equal(o.app, 'http://localhost:4005');
    assert.equal(route('http://localhost:4005/contacts', o), 'app');
    assert.equal(route('https://crm.rutba.io/', o), 'outside');
});

test('a moved shell signs in on this computer only', () => {
    const any = resolveOrigins(crm, { RUTBA_APP_URL: 'http://127.0.0.1:4005' });
    assert.equal(route('http://127.0.0.1:4003/authorize', any), 'signin');
    assert.equal(route('https://auth.rutba.io/login', any), 'outside');

    const named = resolveOrigins(crm, { RUTBA_APP_URL: 'http://localhost:4005', RUTBA_SIGNIN_URLS: 'http://localhost:4003' });
    assert.equal(route('http://localhost:4003/login', named), 'signin');
    assert.equal(route('http://localhost:4100/', named), 'outside');
    assert.throws(() => resolveOrigins(crm, { RUTBA_APP_URL: 'http://localhost:4005', RUTBA_SIGNIN_URLS: 'https://auth.rutba.io' }), /this computer/);
});

test('loopback means this computer and nothing that looks like it', () => {
    assert.ok(isLoopback('http://localhost:1'));
    assert.ok(isLoopback('http://127.0.0.1'));
    assert.ok(isLoopback('http://[::1]:4000/'));
    assert.ok(!isLoopback('http://127.0.0.2'));
    assert.ok(!isLoopback('http://localhost.example'));
    assert.ok(!isLoopback('file:///localhost'));
});
