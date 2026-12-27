// @ts-check
// Writing the Studio plugin file on one machine, each way a machine is
// reached (installPlugin in index.js picks the way and makes the bytes):
//   - this PC: the file written here (writePluginFiles), through a .part
//     file and a rename;
//   - a machine paired by code: the bytes over the device link in pieces
//     (DEVICES_LINK_CHUNK_BYTES), then the app there writes them with
//     writePluginFiles (devices/client.js plugin.install).
// The file's bytes carry the machine's secret (plugin/model.js), so they go
// only over the link, never on a command line, and nothing logs them.
// Only the gateway's own plugin file name is ever written (PLUGIN_FILE_NAMES),
// by exact name in the plugins folder; no other file there is touched.
// The write never runs on the app's own thread: on a Mac the plugins folder is
// in Documents, where macOS holds the first touch until someone answers its
// question about that folder (2026-12-27: a Mac's app froze in a rename).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEVICES_LINK_CHUNK_BYTES } from '../../constants/devices.js';
import { ROJO_GATEWAY_PLUGIN_FILE_NAME } from '../../constants/rojo.js';

/** @typedef {{installed: string}} Installed  the file's path there */

const ID_BYTES = 8; // not-a-rule: width of a transfer id

/** The only file name an install writes: the gateway's plugin. Installs never remove other files. */
export const PLUGIN_FILE_NAMES = Object.freeze([ROJO_GATEWAY_PLUGIN_FILE_NAME]);

/** One of PLUGIN_FILE_NAMES, else it throws (no path, no other plugin). @param {*} name */
export function checkPluginName(name) {
  const n = String(name ?? '');
  if (!PLUGIN_FILE_NAMES.includes(n)) throw new Error(`not a plugin file the gateway installs: ${JSON.stringify(n)}`);
  return n;
}

/** The write to each plugin file that runs or waits now: one at a time, so writes that macOS holds never pile up. @type {Map<string, Promise<unknown>>} */
const writing = new Map();

/**
 * Writes the plugin file in a plugins folder on this machine (the hub, or the
 * device app on its own machine).
 * @param {{dir: string, name: string, bytes: Buffer, files?: typeof fs.promises}} o files: tests pass a slow disk
 * @returns {Promise<Installed>}
 */
export async function writePluginFiles({ dir, name, bytes, files = fs.promises }) {
  const destination = path.join(dir, checkPluginName(name));
  const mine = (writing.get(destination) ?? Promise.resolve()).then(() => writeOne({ dir, destination, bytes, files }));
  const settled = mine.catch(() => {});
  writing.set(destination, settled);
  try { return await mine; } finally { if (writing.get(destination) === settled) writing.delete(destination); }
}

/** @param {{dir: string, destination: string, bytes: Buffer, files: typeof fs.promises}} o @returns {Promise<Installed>} */
async function writeOne({ dir, destination, bytes, files }) {
  await files.mkdir(dir, { recursive: true });
  // Written beside the plugins folder (same disk, so the rename is atomic), never inside it: a write cut short leaves
  // nothing Studio would see (2026-12-05: a half-written RobloxAgentGateway.rbxmx.part sat in a Mac's plugins folder).
  const staging = path.join(path.dirname(dir), `.${path.basename(destination)}.${process.pid}.part`);
  try {
    await files.writeFile(staging, bytes);
    await files.rename(staging, destination);
  } catch (e) {
    await files.rm(staging, { force: true });
    throw e;
  }
  await files.rm(`${destination}.part`, { force: true }); // one left inside by an older version
  return { installed: destination };
}

/**
 * Installs on a machine paired by code: the bytes over the device link in
 * pieces (plugin.installChunk), then plugin.install, which the app answers
 * once the file is written there (devices/client.js). Throws with why.
 * @param {{devices: {call: (machine: string, method: string, params?: *) => Promise<*>}, machine: string, name: string, bytes: Buffer}} o
 * @returns {Promise<Installed>}
 */
export async function installOverDeviceLink({ devices, machine, name, bytes }) {
  const file = checkPluginName(name);
  const upload = crypto.randomBytes(ID_BYTES).toString('hex');
  const pieces = Math.max(1, Math.ceil(bytes.length / DEVICES_LINK_CHUNK_BYTES));
  for (let i = 0; i < pieces; i++) {
    await devices.call(machine, 'plugin.installChunk', { upload, index: i, data: bytes.subarray(i * DEVICES_LINK_CHUNK_BYTES, (i + 1) * DEVICES_LINK_CHUNK_BYTES).toString('base64') });
  }
  const out = await devices.call(machine, 'plugin.install', { upload, name: file, size: bytes.length, pieces });
  return { installed: String(out?.installed ?? '') };
}
