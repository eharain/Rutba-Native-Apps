// Window size and placement, as Office's film and check tools ask for them.

import assert from 'node:assert/strict';
import test from 'node:test';
import { forcedSize, isHiddenPlacement, windowBounds } from '../display.js';

const primary = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const second = { id: 2, bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, workArea: { x: 1920, y: 0, width: 2560, height: 1400 } };
const displays = [primary, second];

test('RUTBA_WINDOW_SIZE wins over a saved size', () => {
    assert.deepEqual(forcedSize('1456x910'), { width: 1456, height: 910 });
    assert.equal(forcedSize('big'), null);
    const b = windowBounds({ env: { RUTBA_WINDOW_SIZE: '1456x910' }, displays, primary, saved: { width: 800, height: 600, x: 5, y: 5 } });
    assert.deepEqual(b, { width: 1456, height: 910 });
});

test('offscreen is to the right of every display', () => {
    const b = windowBounds({ env: { RUTBA_WINDOW_DISPLAY: 'offscreen', RUTBA_WINDOW_SIZE: '1456x910' }, displays, primary });
    assert.deepEqual(b, { width: 1456, height: 910, x: 4580, y: 100 });
    assert.ok(isHiddenPlacement({ RUTBA_WINDOW_DISPLAY: 'offscreen' }));
    assert.ok(!isHiddenPlacement({ RUTBA_WINDOW_DISPLAY: 'secondary' }));
});

test('above sits over the primary display at its full size', () => {
    const b = windowBounds({ env: { RUTBA_WINDOW_DISPLAY: 'above', RUTBA_WINDOW_SIZE: '1440x900' }, displays, primary });
    assert.deepEqual(b, { width: 1440, height: 900, x: 100, y: -1000 });
});

test('secondary centres on the largest other display, or falls back', () => {
    const b = windowBounds({ env: { RUTBA_WINDOW_DISPLAY: 'secondary' }, displays, primary });
    assert.deepEqual(b, { width: 1440, height: 900, x: 1920 + 560, y: 250 });
    const alone = windowBounds({ env: { RUTBA_WINDOW_DISPLAY: 'secondary' }, displays: [primary], primary });
    assert.deepEqual(alone, { width: 1440, height: 900 });
});

test('a normal start reopens where the window was', () => {
    assert.deepEqual(windowBounds({ displays, primary, saved: { width: 1000, height: 700, x: 40, y: 30 } }), { width: 1000, height: 700, x: 40, y: 30 });
    assert.deepEqual(windowBounds({ displays, primary }), { width: 1440, height: 900 });
});
