// @ts-check
// v2's pairing, adopted on the app's first start on a paired machine
// (DEVICES_V2_PAIRING_ADOPTED). v2's app kept {hubUrl, device, token, routes}
// in device.json in v2's data folder (DEVICES_V2_PAIRING_FILE), and the routes
// the hub last sent in client/client.json (DEVICES_V2_CLIENT_STATE_FILE). When
// that app updates to v3's, v3's own data folder holds no pairing; the shell
// calls adoptV2Pairing() before it picks hub or device, and the pairing goes
// into the secret store as client.js keeps it (DEVICES_CLIENT_PAIRING_SECRET_NAME),
// once. The token is the one the hub already knows (its v2 import carried the
// hash), so the app connects at once. v2's files are only read, and nothing
// here logs the token.
// v2: electron/main.cjs:54-66 (readDeviceConfig), 727-736 (client.json).
import fs from 'node:fs';
import path from 'node:path';
import { hubBase } from './client.js';
import { defaultV2Folder } from '../import/firstRun.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_V2_CLIENT_STATE_FILE, DEVICES_V2_PAIRING_ADOPTED, DEVICES_V2_PAIRING_FILE } from '../constants/devices.js';

/** @param {string} file @returns {*} */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** ws:// and wss:// routes only, as {kind, url}. @param {*} routes */
const cleanRoutes = (routes) => (Array.isArray(routes) ? routes : [])
  .filter((r) => r && typeof r.url === 'string' && /^wss?:\/\//.test(r.url))
  .map((r) => ({ kind: String(r.kind ?? 'manual'), url: String(r.url) }));

/**
 * v2's pairing in a v2 data folder, in v3's shape, or null.
 * @param {string} v2Dir @returns {{hubUrl: string, machine: string, token: string, routes: {kind: string, url: string}[]}|null}
 */
export function readV2Pairing(v2Dir) {
  const d = readJson(path.join(v2Dir, DEVICES_V2_PAIRING_FILE));
  if (!d || typeof d.hubUrl !== 'string' || typeof d.device !== 'string' || typeof d.token !== 'string' || !d.device || !d.token) return null;
  let hubUrl;
  try { hubUrl = hubBase(d.hubUrl); } catch { return null; }
  // The client's routes are newer (the hub sends them on every welcome), when they belong to this token.
  const c = readJson(path.join(v2Dir, ...DEVICES_V2_CLIENT_STATE_FILE.split('/')));
  const newer = c && c.token === d.token && c.device === d.device ? cleanRoutes(c.routes) : [];
  return { hubUrl, machine: d.device, token: d.token, routes: newer.length ? newer : cleanRoutes(d.routes) };
}

/**
 * Copies v2's pairing into the secret store unless a pairing is kept already.
 * @param {{secrets: import('../secrets/index.js').SecretStore, v2Dir?: string, log?: (line: string) => void}} o
 * @returns {Promise<{adopted: boolean, machine?: string, why: string}>}
 */
export async function adoptV2Pairing({ secrets, v2Dir = defaultV2Folder(), log = () => {} }) {
  if (!DEVICES_V2_PAIRING_ADOPTED) return { adopted: false, why: 'off' };
  if (await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)) return { adopted: false, why: 'already paired' };
  const p = readV2Pairing(v2Dir);
  if (!p) return { adopted: false, why: `no v2 pairing in ${v2Dir}` };
  await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify(p));
  log(`kept v2's pairing: '${p.machine}' with the hub at ${p.hubUrl}`);
  return { adopted: true, machine: p.machine, why: 'v2 pairing adopted' };
}
