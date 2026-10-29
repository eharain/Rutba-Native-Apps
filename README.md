# Rutba Native Apps

Native desktop builds of the Rutba web apps, for Windows tills and workstations that
must keep working when the internet does not.

This repo is repo #7 in the estate map — see [REPOS.md](../REPOS.md) at the workspace
root. It is cloned into `native-apps/` and ignored by the root `rutba` repo, matching
the nested-working-trees model used by the other tiers. (It was #8 while
`rutba-portal` was still counted separately; that tree belongs to
`rutba-management` and the estate is seven repos.)

## What lives here

| Path | What it is |
|---|---|
| `packages/sync` | **@rutba/sync** — the offline sync framework: the phase-1 pass-through bridge and the contract-level replication engine. Moved here from `consumer/packages/sync` on 2026-08-23. |
| `apps/rutba-desktop` | **The one Electron shell**, compiled once per consumer app: 44 profiles generated from consumer's own app records, each build bound to its app's host. See [apps/README.md](apps/README.md). |
| `packages/shell-common` | The shell's machinery: the host lock, the sign-in window, the film and check switches, the bridge in a UtilityProcess for local mode. |
| `docs/` | The offline/desktop program: [offline-pos-options.md](docs/offline-pos-options.md) and [offline-desktop-program/](docs/offline-desktop-program/), moved from `consumer/docs/todo/` on 2026-08-23. |

## Design lineage

The working design is [docs/offline-pos-options.md](docs/offline-pos-options.md) §§1-5
and §10, generalized by [docs/offline-desktop-program/](docs/offline-desktop-program/README.md).
Both documents were written against the consumer tree; relative links into `consumer/…`
paths resolve against a full workspace checkout (`d:\Rutba2.0`), not against this repo
alone.

## One shell, compiled per app

The program's original **decision 1** ("one Rutba Desktop container hosting
many apps") was superseded on 2026-08-23 by one Electron shell per product
(three folders, `rutba-pos-desktop`, `rutba-mail-desktop`,
`rutba-studio-desktop`, over shared packages). On 2026-10-29 the owner
replaced that too: "i am not happy to build three shells , we should rather
have a same shell compiled for different consumer apps" (D-2026-10-29-04 in
`specs/DECISIONS.md`). There is now one app, `apps/rutba-desktop`, and an
installer per consumer app built from it, each with its own identity and
bound to its own host (D-2026-10-29-06). Offline is part of the same
programme: every app works online against its rutba.io host, and the till
also gets its offline mode (D-2026-10-29-05). The recorded amendment is in
[docs/offline-desktop-program/README.md](docs/offline-desktop-program/README.md).

## Two outbound paths that skip the bridge

Two of Studio's outbound paths do **not** cross the bridge in local mode, and
the offline program should not assume they do: `pages/api/media-proxy.js` and
`pages/api/relay/[action].js` run in the app's own Node process, so bytes from
the Media FileServer and the hand-off to the Social Relay leave the machine
without the bridge ever seeing them. That is a scope note for bridge phases
2-4, not a blocker for the window.

## Status

- `@rutba/sync`: bridge phase 1 (pass-through proxy) done and verified; engine
  read + plan + apply done and verified. Bridge phases 2-4 (response cache,
  SQLite replica, outbox/replayer) are designed, and are being built for the
  till (D-2026-10-29-05).
- The shell: one app for 44 consumer apps, each bound to its app's host,
  sign-in through auth.rutba.io in a sign-in window, the film and check
  switches, local mode behind the bridge, and unsigned Windows installers per
  app. Not yet: code signing, an updater, or connection and outbox state in
  the window frame.

## One-click build & run

```bat
native-build.bat                       :: install workspaces (+ Electron, first run)
apps\rutba-desktop\run.bat crm         :: CRM against crm.rutba.io
apps\rutba-desktop\run.bat pos local   :: the till: web app :4002 + bridge :4030 + window
npm run dist -- crm                    :: CRM's installer, in apps\rutba-desktop\dist\crm
```

Or from anywhere in the estate, the same convention as `dev.cmd` / `rutba.cmd`:

```bat
native-apps build | test | <app> [local]
```

Local mode starts the app's dev server (pointed at the shell's bridge via
`NEXT_PUBLIC_API_URL`), then the shell, which hosts the bridge in a
UtilityProcess. Prerequisite: the consumer API up (`api/core` on :4020), which
`consumer\devkit\dev-start-core.bat` covers.

## Tests

```bash
npm install
npm test
```

## License

Proprietary. Copyright (C) 2026 Tech Style Ltd (Company No. 11101491), all
rights reserved; see [LICENSE](LICENSE). This repository does not accept
outside contributions. Copies published before 29 October 2026 keep the AGPL
they were published under.
