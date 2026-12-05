// @ts-check
// Writing the Studio plugin file on one machine, each way a machine is
// reached (installPlugin in index.js picks the way and makes the bytes):
//   - this PC: the file written here (writePluginFiles), through a .part
//     file and a rename;
//   - a Mac over its SSH link: one sh command, the bytes raw on stdin
//     (adapters.js macPluginInstallScript);
//   - a Windows machine over its SSH link: one PowerShell script
//     (-EncodedCommand, as every other Windows host script), the bytes on
//     stdin as base64 lines it decodes: PowerShell over SSH reads stdin only
//     through $input, line by line (machines/hosts/windows.js);
//   - a machine paired by code: the bytes over the device link in pieces
//     (DEVICES_LINK_CHUNK_BYTES), then the app there writes them with
//     writePluginFiles (devices/client.js plugin.install).
// The file's bytes carry the machine's secret (plugin/model.js), so they go
// only on stdin or the link, never on a command line, and nothing logs them.
// Only the plugin file names the gateway itself writes are ever written or
// removed (PLUGIN_FILE_NAMES), by exact name in the plugins folder.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MARK, base64Lines, below, extractResult, failure, saidTrue, sshVia } from '../../machines/hosts/common.js';
import { powershellVia } from '../../machines/hosts/windows.js';
import { macPluginInstallScript } from './adapters.js';
import { DEVICES_LINK_CHUNK_BYTES } from '../../constants/devices.js';
import {
  ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES, ROJO_PLUGIN_FILE_NAME, ROJO_PLUGIN_INSTALL_FOLDER,
  ROJO_PLUGIN_INSTALL_FOLDER_MAC, ROJO_PLUGIN_INSTALL_TIMEOUT_MS,
} from '../../constants/rojo.js';

/** @typedef {{installed: string, removed: string[]}} Installed  the file's path there and the old files removed */

const ID_BYTES = 8; // not-a-rule: width of a transfer id

/** The only file names an install writes or removes: the gateway's plugin, Rojo Multiplex and v2's small plugin. */
export const PLUGIN_FILE_NAMES = Object.freeze([...new Set([ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_PLUGIN_FILE_NAME, ...ROJO_GATEWAY_PLUGIN_OLD_FILE_NAMES])]);

/** One of PLUGIN_FILE_NAMES, else it throws (no path, no other plugin). @param {*} name */
export function checkPluginName(name) {
  const n = String(name ?? '');
  if (!PLUGIN_FILE_NAMES.includes(n)) throw new Error(`not a plugin file the gateway installs: ${JSON.stringify(n)}`);
  return n;
}

/** The names to remove: checked, and never the file being written. @param {readonly string[]} remove @param {string} name */
const toRemove = (remove, name) => remove.map(checkPluginName).filter((n) => n !== name);

/**
 * Writes the plugin file in a plugins folder on this machine (the hub, or the
 * device app on its own machine) and removes the named old files there.
 * @param {{dir: string, name: string, bytes: Buffer, remove?: readonly string[]}} o @returns {Installed}
 */
export function writePluginFiles({ dir, name, bytes, remove = [] }) {
  const file = checkPluginName(name);
  const gone = toRemove(remove, file);
  fs.mkdirSync(dir, { recursive: true });
  const destination = path.join(dir, file);
  // Written beside the plugins folder (same disk, so the rename is atomic), never inside it: a write cut short leaves
  // nothing Studio would see (2026-12-05: a half-written RobloxAgentGateway.rbxmx.part sat in a Mac's plugins folder).
  const staging = path.join(path.dirname(dir), `.${file}.${process.pid}.part`);
  try {
    fs.writeFileSync(staging, bytes);
    fs.renameSync(staging, destination);
  } catch (e) {
    fs.rmSync(staging, { force: true });
    throw e;
  }
  fs.rmSync(`${destination}.part`, { force: true }); // one left inside by an older version
  const removed = gone.map((n) => path.join(dir, n)).filter((f) => {
    try { fs.rmSync(f); return true; } catch { return false; }
  });
  return { installed: destination, removed };
}

const WINDOWS_FOLDER_BELOW = below(ROJO_PLUGIN_INSTALL_FOLDER, '%LOCALAPPDATA%\\');
/** A PowerShell single-quoted literal. @param {string} text */
const psText = (text) => `'${text.replace(/'/g, "''")}'`;

/**
 * The PowerShell script that writes the plugin file into a Windows machine's
 * plugins folder (ROJO_PLUGIN_INSTALL_FOLDER, below that user's
 * %LOCALAPPDATA%), its bytes coming in on stdin as base64 lines
 * (base64Lines), then removes the named old files that are there (exact
 * names, nothing else). It answers one JSON line after the marker:
 * {path, size, removed} (removed: the full paths it deleted), or {error}.
 * No agent text reaches it: the names are the gateway's own constants.
 * @param {string} fileName @param {readonly string[]} [remove]
 */
export function windowsPluginInstallScript(fileName, remove = []) {
  const name = checkPluginName(fileName);
  const gone = toRemove(remove, name);
  return `$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$d=Join-Path $env:LOCALAPPDATA ${psText(WINDOWS_FOLDER_BELOW)}
$p=Join-Path $d ${psText(name)}
try{
New-Item -ItemType Directory -Force -Path $d|Out-Null
$f=[IO.File]::Create($p+'.part')
try{foreach($l in $input){if($l){$b=[Convert]::FromBase64String($l);$f.Write($b,0,$b.Length)}}}finally{$f.Close()}
Move-Item -Force -LiteralPath ($p+'.part') -Destination $p
$r=@()
foreach($n in @(${gone.map(psText).join(',')})){$o=Join-Path $d $n;if(Test-Path -LiteralPath $o -PathType Leaf){Remove-Item -LiteralPath $o -Force;$r+=$o}}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{path=$p;size=(Get-Item -LiteralPath $p).Length;removed=$r})
}catch{Remove-Item -LiteralPath ($p+'.part') -Force -ErrorAction SilentlyContinue;'${MARK}'+(ConvertTo-Json -Compress -InputObject @{error=$_.Exception.Message})}`;
}

/**
 * Installs over a machine's SSH link through the process runner: a Mac
 * (bytes raw on stdin) or a Windows machine (base64 lines on stdin). Throws
 * with why when it fails.
 * @param {{machine: import('../../machines/backend.js').Machine, os: 'mac'|'windows', run: import('../../machines/hosts/common.js').Run, name: string, remove: readonly string[], bytes: Buffer}} o
 * @returns {Promise<Installed>}
 */
export async function installOverSsh({ machine, os, run, name, remove, bytes }) {
  const file = checkPluginName(name);
  const gone = toRemove(remove, file);
  if (os === 'mac') {
    const [command, args] = sshVia(machine)(macPluginInstallScript(file, gone));
    const r = await run(command, args, { input: bytes, timeoutMs: ROJO_PLUGIN_INSTALL_TIMEOUT_MS });
    if (!saidTrue(r.stdout)) throw new Error(r.problem ?? (String(r.stderr || '').trim() || `exit code ${r.code}`));
    // The script removes the old names that are there; it does not say which, so all are listed as gone.
    return { installed: `${ROJO_PLUGIN_INSTALL_FOLDER_MAC}/${file}`, removed: gone.map((n) => `${ROJO_PLUGIN_INSTALL_FOLDER_MAC}/${n}`) };
  }
  const [command, args] = powershellVia(machine)(windowsPluginInstallScript(file, gone));
  const r = await run(command, args, { input: base64Lines(bytes), timeoutMs: ROJO_PLUGIN_INSTALL_TIMEOUT_MS });
  const stdout = Buffer.isBuffer(r.stdout) ? r.stdout.toString('utf8') : String(r.stdout ?? '');
  if (!stdout.includes(MARK)) throw failure(r);
  const result = extractResult(stdout);
  if (result?.error) throw new Error(String(result.error));
  if (Number(result?.size) !== bytes.length) throw new Error(`the file at ${result?.path} has ${result?.size} bytes, not ${bytes.length}`);
  const removed = result.removed == null ? [] : Array.isArray(result.removed) ? result.removed : [result.removed];
  return { installed: String(result.path), removed: removed.map(String) };
}

/**
 * Installs on a machine paired by code: the bytes over the device link in
 * pieces (plugin.installChunk), then plugin.install, which the app answers
 * once the file is written there (devices/client.js). Throws with why.
 * @param {{devices: {call: (machine: string, method: string, params?: *) => Promise<*>}, machine: string, name: string, remove: readonly string[], bytes: Buffer}} o
 * @returns {Promise<Installed>}
 */
export async function installOverDeviceLink({ devices, machine, name, remove, bytes }) {
  const file = checkPluginName(name);
  const gone = toRemove(remove, file);
  const upload = crypto.randomBytes(ID_BYTES).toString('hex');
  const pieces = Math.max(1, Math.ceil(bytes.length / DEVICES_LINK_CHUNK_BYTES));
  for (let i = 0; i < pieces; i++) {
    await devices.call(machine, 'plugin.installChunk', { upload, index: i, data: bytes.subarray(i * DEVICES_LINK_CHUNK_BYTES, (i + 1) * DEVICES_LINK_CHUNK_BYTES).toString('base64') });
  }
  const out = await devices.call(machine, 'plugin.install', { upload, name: file, remove: gone, size: bytes.length, pieces });
  return { installed: String(out?.installed ?? ''), removed: Array.isArray(out?.removed) ? out.removed.map(String) : [] };
}
