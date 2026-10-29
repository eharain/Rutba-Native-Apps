// Which consumer app this shell is (D-2026-10-29-04: one shell, compiled once
// per app). An installer carries its app's key in the packaged package.json
// (`rutbaApp`, written by apps/rutba-desktop/build/dist.mjs), so a shipped
// shell is one app for good. A development run names it with --app=<key> or
// RUTBA_APP; the packaged key wins over both, so an installed CRM cannot be
// started as another app.
//
// Pure (test/profile.js).

/**
 * @param {Array<object>} profiles   apps/rutba-desktop/profiles.json's `apps`
 * @param {{ packaged?: string|null, argv?: string[], env?: Record<string,string|undefined> }} from
 * @returns {object} the profile
 */
export function pickProfile(profiles, { packaged = null, argv = [], env = {} } = {}) {
    const flag = argv.find((a) => a.startsWith('--app='))?.slice('--app='.length);
    const key = packaged || flag || env.RUTBA_APP;
    if (!key) {
        throw new Error(`no app named: start with --app=<key> or RUTBA_APP=<key>, one of ${profiles.map((p) => p.key).join(', ')}`);
    }
    const profile = profiles.find((p) => p.key === key);
    if (!profile) throw new Error(`no app "${key}" in profiles.json (one of ${profiles.map((p) => p.key).join(', ')})`);
    return profile;
}

/** Whether this run is the app's local mode (the till's own copy behind the bridge). */
export function wantsLocal(profile, { argv = [], env = {} } = {}) {
    const asked = argv.includes('--local') || env.RUTBA_MODE === 'local';
    if (asked && !profile.local) throw new Error(`${profile.name} has no local mode (only apps with a "local" entry in profiles.json)`);
    return asked;
}
