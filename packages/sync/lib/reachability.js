/**
 * Whether the upstream is reachable, as a debounced state rather than a
 * per-request coin flip (01-sync-core.md section 1): flapping between the
 * upstream and the cache in the middle of a sale is worse than either.
 *
 * Online until `failAfter` network failures in a row (a refused connection,
 * a DNS failure, a timeout; never an HTTP status, which is the upstream
 * answering). Offline until the upstream answers again: any HTTP response,
 * from a request or from the probe the bridge runs while offline.
 */

export function createReachability({ failAfter = 2, now = Date.now, onChange = null } = {}) {
    let state = 'online';
    let since = now();
    let failures = 0;
    let changes = 0;

    function set(next) {
        if (next === state) return;
        state = next;
        since = now();
        changes += 1;
        onChange?.(state);
    }

    return {
        get state() {
            return state;
        },
        get online() {
            return state === 'online';
        },
        /** The upstream answered (any status). */
        markAnswer() {
            failures = 0;
            set('online');
        },
        /** A request or probe could not reach the upstream at all. */
        markFailure() {
            failures += 1;
            if (failures >= failAfter) set('offline');
        },
        snapshot() {
            return { state, since: new Date(since).toISOString(), changes, failuresInARow: failures };
        },
    };
}
