// Where the window goes and how big it is, the way Rutba Office's capture and
// check runs ask for it (office packages/office-shell/src/electron/windows.js),
// so the film tools that drive Office drive this shell unchanged:
//
//   RUTBA_WINDOW_SIZE=1456x910     the window's size, whatever was saved
//   RUTBA_WINDOW_DISPLAY=offscreen to the right of every display: on no
//                                  screen, still drawn and typed into
//                      =above      above the primary display, which keeps a
//                                  large window its size at a forced scale
//                      =secondary  centred on the largest other display
//
// Pure: `displays` is screen.getAllDisplays() and `primary` its primary, so
// the placement is tested without Electron (test/display.js).

export const DEFAULT_SIZE = { width: 1440, height: 900 };

/** RUTBA_WINDOW_SIZE as { width, height }, or null when unset or malformed. */
export function forcedSize(value) {
    const m = /^(\d+)x(\d+)$/.exec(String(value ?? '').trim());
    return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
}

/** True when the window is kept off every screen and must not be throttled as hidden. */
export function isHiddenPlacement(env = {}) {
    return env.RUTBA_WINDOW_DISPLAY === 'offscreen' || env.RUTBA_WINDOW_DISPLAY === 'above';
}

/**
 * The window's bounds. Returns { width, height } and, when the placement
 * names one, { x, y }; without x and y the system places it.
 */
export function windowBounds({ env = {}, displays = [], primary = null, saved = null } = {}) {
    const forced = forcedSize(env.RUTBA_WINDOW_SIZE);
    const size = forced ?? (saved ? { width: saved.width, height: saved.height } : { ...DEFAULT_SIZE });
    const where = env.RUTBA_WINDOW_DISPLAY;

    if (where === 'offscreen' && displays.length) {
        const right = Math.max(...displays.map((d) => d.bounds.x + d.bounds.width));
        return { ...size, x: right + 100, y: 100 };
    }
    if (where === 'above' && primary) {
        return { ...size, x: primary.bounds.x + 100, y: primary.bounds.y - size.height - 100 };
    }
    if (where === 'secondary' && primary) {
        const others = displays.filter((d) => d.id !== primary.id);
        if (others.length) {
            const away = others.sort((a, b) => b.workArea.width * b.workArea.height - a.workArea.width * a.workArea.height)[0];
            const w = Math.min(size.width, away.workArea.width);
            const h = Math.min(size.height, away.workArea.height);
            return {
                width: w,
                height: h,
                x: away.workArea.x + Math.floor((away.workArea.width - w) / 2),
                y: away.workArea.y + Math.floor((away.workArea.height - h) / 2),
            };
        }
    }
    if (!forced && saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        return { ...size, x: saved.x, y: saved.y };
    }
    return size;
}
