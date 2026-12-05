// @ts-check
// The one-time first-run step: when v3 starts on a data folder that was never
// set up and a v2 data folder exists, carry v2's install over (importV2 +
// applyImport: back up, write, report) and make one Activity entry
// ("Migrated from v2: ..."). It runs again only while a secret is waiting
// (an Open Cloud key v2 sealed, carried once the desktop app can unseal it);
// otherwise never twice. v2's folder is only read.
//
// The app shell calls it before createGateway, with the same secret store it
// then passes the gateway (deps.secrets), and hands the gateway's Activity to
// announce():
//
//   const secrets = createSecretStore({ kind: SECRETS_STORE, dataDir, deps: { safeStorage } });
//   const migration = await migrateFromV2OnFirstRun({ dataDir, secrets, run });   // run: the process runner (hosts/run.js)
//   const gateway = await createGateway({ ..., machines: loadMachines(path.join(dataDir, DATA_MACHINES_FILE)), deps: { secrets, safeStorage } });
//   migration.announce(gateway.activity);
//
// The CLI does the same by hand: node scripts/import-v2.mjs --apply --to <v3 data folder>.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../rules/catalog/index.js';
import { importV2 } from './v2.js';
import { applyImport } from './apply.js';
import { chromiumUnsealer, dpapiWithRunner } from './unseal.js';
import { DATA_MACHINES_FILE, DATA_V2_FOLDER_NAME, DATA_V2_IMPORT_RECORD_FILE } from '../constants/data.js';

/**
 * @typedef {import('./apply.js').ApplyOutcome} ApplyOutcome
 * @typedef {{ran: false, why: string, announce: (activity: {event: Function}) => void}
 *   | {ran: true, outcome: ApplyOutcome, announce: (activity: {event: Function}) => void}} FirstRun
 */

/**
 * Where v2 keeps its data on this OS (Electron's userData for the app named DATA_V2_FOLDER_NAME).
 * @param {{platform?: string, env?: Record<string, string|undefined>, home?: string}} [o]
 */
export function defaultV2Folder({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), DATA_V2_FOLDER_NAME);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', DATA_V2_FOLDER_NAME);
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), DATA_V2_FOLDER_NAME);
}

/**
 * Where v3's data folder stands with the import:
 *   'fresh'   never set up (no rules.json, no machines file, no import record): import now
 *   'waiting' imported, with secrets still waiting: run again to carry them
 *   'done'    imported, nothing waiting
 *   'setUp'   set up without an import (v3 used before v2's data was there): leave it
 * @param {string} dataDir
 * @returns {'fresh'|'waiting'|'done'|'setUp'}
 */
export function importState(dataDir) {
  const record = path.join(dataDir, DATA_V2_IMPORT_RECORD_FILE);
  if (fs.existsSync(record)) {
    let waiting = [];
    try { waiting = JSON.parse(fs.readFileSync(record, 'utf8')).waiting ?? []; } catch { /* an unreadable record: treat as done */ }
    return Array.isArray(waiting) && waiting.length ? 'waiting' : 'done';
  }
  const setUp = ['rules.json', DATA_MACHINES_FILE].some((f) => fs.existsSync(path.join(dataDir, f)));
  return setUp ? 'setUp' : 'fresh';
}

/**
 * The first-run hook. Safe to call on every start: it does nothing unless
 * the folder is fresh (or has secrets waiting) and v2's folder exists.
 * @param {object} o
 * @param {string} o.dataDir           v3's data folder
 * @param {import('../secrets/index.js').SecretStore} o.secrets  the store the gateway will use
 * @param {string} [o.v2Dir]           default: defaultV2Folder()
 * @param {(sealed: string) => string|Promise<string>} [o.unseal]  opens v2's sealed values; default on Windows with run:
 *   chromiumUnsealer over v2's Local State with DPAPI through the runner (unseal.js). Without either, sealed keys wait.
 * @param {import('../machines/hosts/common.js').Run} [o.run]  the process runner (the app shell's), for DPAPI
 * @param {string} [o.platform]
 * @param {import('../rules/registry.js').Registry} [o.registry]
 * @param {() => number} [o.now]
 * @returns {Promise<FirstRun>}
 */
export async function migrateFromV2OnFirstRun({ dataDir, secrets, v2Dir = defaultV2Folder(), unseal, run, platform = process.platform, registry, now }) {
  const quiet = () => {};
  const state = importState(dataDir);
  if (state === 'done' || state === 'setUp') return { ran: false, why: state === 'done' ? 'already migrated from v2' : 'v3 was set up without an import', announce: quiet };
  if (!fs.existsSync(path.join(v2Dir, 'config.json'))) return { ran: false, why: `no v2 data folder at ${v2Dir}`, announce: quiet };
  if (path.resolve(v2Dir) === path.resolve(dataDir)) return { ran: false, why: "v3's data folder is v2's; give v3 its own", announce: quiet };
  const reg = registry ?? createRegistry();
  const result = importV2(v2Dir, reg);
  const localState = path.join(v2Dir, 'Local State');
  const open = unseal ?? (run && platform === 'win32' && fs.existsSync(localState) ? chromiumUnsealer({ localStateFile: localState, dpapi: dpapiWithRunner(run) }) : undefined);
  const outcome = await applyImport(result, { dataDir, secrets, registry: reg, unseal: open, ...(now ? { now } : {}) });
  return {
    ran: true, outcome,
    // One entry, and only when something was carried.
    announce: (activity) => { if (outcome.changed) activity.event(outcome.activity); },
  };
}
