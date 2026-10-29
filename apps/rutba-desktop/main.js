// Rutba desktop: the one shell, compiled once per consumer app
// (D-2026-10-29-04). Which app this is comes from the installer (its packaged
// package.json names it, build/dist.mjs), or in development from --app=<key>
// or RUTBA_APP. The profiles are profiles.json, generated from consumer's own
// app records by build/make-profiles.mjs.
//
//   npx electron . --app=crm                  CRM against crm.rutba.io
//   npx electron . --app=pos --local          the till's local mode: its dev
//                                             server on :4002 behind the bridge
//   RUTBA_APP_URL=http://localhost:4005 npx electron . --app=crm
//                                             CRM against a dev server or a
//                                             film tenant (this computer only)

import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickProfile, startShell } from '@rutba/shell-common';

const here = path.dirname(fileURLToPath(import.meta.url));
const { apps, signIn } = JSON.parse(fs.readFileSync(path.join(here, 'profiles.json'), 'utf8'));
const own = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));

const profile = pickProfile(apps, { packaged: app.isPackaged ? own.rutbaApp : null, argv: process.argv, env: process.env });
startShell({ signIn, ...profile });
