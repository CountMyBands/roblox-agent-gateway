// @ts-check
// The Rojo feature's OS and network side, as injectable adapters: starting a
// detached `rojo serve`, telling whether a pid is still Rojo, stopping a
// process tree, asking a port whether Rojo answers there, finding the Rojo
// program and Studio's plugins folder. createFeature uses these unless
// deps gives its own (tests always do: src/features/rojo/fakes.js), so no
// test ever starts Rojo or opens a project port.
// v2: lib/rojo-projects.js probe(), isRojoProcess(), killTree(), pidAlive(),
// decodeMsgpack(), launch(); server.js bundledFile(), runnableRojo(), ROJO_COMMAND.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARK, shQuote } from '../../machines/hosts/common.js';
import {
  ROJO_BIN_FOLDER, ROJO_COMMAND, ROJO_PLUGIN_FILE_NAME, ROJO_PLUGIN_INSTALL_FOLDER, ROJO_PLUGIN_INSTALL_FOLDER_MAC, ROJO_PROBE_MAX_BYTES, ROJO_PROBE_TIMEOUT_MS,
} from '../../constants/rojo.js';

/**
 * @typedef {object} ServerInfo  what GET /api/rojo answers ({} when it answered but could not be read)
 * @property {string} [projectName]
 * @property {string} [serverVersion]
 * @property {number} [protocolVersion]
 * @property {number[]|null} [expectedPlaceIds]
 *
 * @typedef {object} RojoProcesses  how Rojo servers are started, checked and stopped
 * @property {(o: {command: string, args: string[], cwd: string, logPath: string}) => {pid: number|null, onError: (fn: (e: Error) => void) => void}} spawn  detached, output to logPath
 * @property {(pid: number|null|undefined) => boolean} alive
 * @property {(pid: number|null|undefined) => Promise<boolean>} isRojo  true only for a live process whose image is Rojo (ROJO_KILL_ONLY_REAL_ROJO)
 * @property {(pid: number) => Promise<void>} kill  the process and its children
 * @property {(port: number, host?: string) => Promise<ServerInfo|null>} probe  a Rojo server's info on the port (at host, default loopback), or null
 *
 * @typedef {{tailscale: string|null, lan: string|null}} HubAddresses  this PC's tailnet and local network IPv4 addresses, if any
 */

/** @param {number|null|undefined} pid */
export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return /** @type {*} */ (e).code === 'EPERM'; }
}

/**
 * Just enough MessagePack for Rojo's server info (the current protocol answers in it):
 * maps, arrays, strings, binaries, numbers, booleans and nil.
 * @param {Buffer} buffer @returns {*}
 */
export function decodeMsgpack(buffer) {
  let at = 0;
  /** @param {number} n */
  const take = (n) => { const slice = buffer.subarray(at, at + n); at += n; if (slice.length < n) throw new Error('truncated'); return slice; };
  /** @param {number} n */
  const map = (n) => { /** @type {Record<string, *>} */ const value = {}; for (let i = 0; i < n; i++) { const key = read(); value[String(key)] = read(); } return value; };
  /** @param {number} n */
  const array = (n) => Array.from({ length: n }, () => read());
  /** @returns {*} */
  function read() {
    const byte = take(1)[0];
    if (byte <= 0x7f) return byte; // not-a-rule: msgpack format byte
    if (byte >= 0xe0) return byte - 0x100; // not-a-rule: msgpack format byte
    if ((byte & 0xf0) === 0x80) return map(byte & 0x0f); // not-a-rule: msgpack format byte
    if ((byte & 0xf0) === 0x90) return array(byte & 0x0f); // not-a-rule: msgpack format byte
    if ((byte & 0xe0) === 0xa0) return take(byte & 0x1f).toString('utf8'); // not-a-rule: msgpack format byte
    switch (byte) {
      case 0xc0: return null; // not-a-rule: msgpack format byte
      case 0xc2: return false; // not-a-rule: msgpack format byte
      case 0xc3: return true; // not-a-rule: msgpack format byte
      case 0xc4: return take(take(1)[0]).toString('hex'); // not-a-rule: msgpack format byte
      case 0xc5: return take(take(2).readUInt16BE(0)).toString('hex'); // not-a-rule: msgpack format byte
      case 0xc6: return take(take(4).readUInt32BE(0)).toString('hex'); // not-a-rule: msgpack format byte
      case 0xca: return take(4).readFloatBE(0); // not-a-rule: msgpack format byte
      case 0xcb: return take(8).readDoubleBE(0); // not-a-rule: msgpack format byte
      case 0xcc: return take(1)[0]; // not-a-rule: msgpack format byte
      case 0xcd: return take(2).readUInt16BE(0); // not-a-rule: msgpack format byte
      case 0xce: return take(4).readUInt32BE(0); // not-a-rule: msgpack format byte
      case 0xcf: return Number(take(8).readBigUInt64BE(0)); // not-a-rule: msgpack format byte
      case 0xd0: return take(1).readInt8(0); // not-a-rule: msgpack format byte
      case 0xd1: return take(2).readInt16BE(0); // not-a-rule: msgpack format byte
      case 0xd2: return take(4).readInt32BE(0); // not-a-rule: msgpack format byte
      case 0xd3: return Number(take(8).readBigInt64BE(0)); // not-a-rule: msgpack format byte
      case 0xd9: return take(take(1)[0]).toString('utf8'); // not-a-rule: msgpack format byte
      case 0xda: return take(take(2).readUInt16BE(0)).toString('utf8'); // not-a-rule: msgpack format byte
      case 0xdb: return take(take(4).readUInt32BE(0)).toString('utf8'); // not-a-rule: msgpack format byte
      case 0xdc: return array(take(2).readUInt16BE(0)); // not-a-rule: msgpack format byte
      case 0xdd: return array(take(4).readUInt32BE(0)); // not-a-rule: msgpack format byte
      case 0xde: return map(take(2).readUInt16BE(0)); // not-a-rule: msgpack format byte
      case 0xdf: return map(take(4).readUInt32BE(0)); // not-a-rule: msgpack format byte
      default: throw new Error(`unsupported msgpack byte 0x${byte.toString(16)}`); // not-a-rule: hex radix
    }
  }
  return read();
}

/**
 * GET /api/rojo on a project's port: the server's own description, or null.
 * Current Rojo answers in MessagePack; older servers in JSON. Any OK
 * answer means a Rojo server is serving there, even if its info can't be read.
 * @param {number} port @param {{host?: string, timeoutMs?: number}} [o] @returns {Promise<ServerInfo|null>}
 */
export function probe(port, { host = '127.0.0.1', timeoutMs = ROJO_PROBE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: '/api/rojo', headers: { host: `localhost:${port}` }, timeout: timeoutMs }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => { if (size < ROJO_PROBE_MAX_BYTES) { chunks.push(chunk); size += chunk.length; } });
      res.on('end', () => {
        if (res.statusCode !== 200) return resolve(null); // not-a-rule: HTTP OK
        const body = Buffer.concat(chunks);
        const type = String(res.headers['content-type'] || '');
        try { resolve(/msgpack/i.test(type) ? decodeMsgpack(body) : JSON.parse(body.toString('utf8'))); } catch { resolve({}); }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

/**
 * A saved pid can belong to something else after a reboot. Only a process
 * whose image is Rojo (or a Rokit/Aftman/Foreman shim named rojo) counts. The
 * gateway runs a copy named rojo-<hash>.exe.
 * @param {number|null|undefined} pid @returns {Promise<boolean>}
 */
export function isRojoProcess(pid) {
  return new Promise((resolve) => {
    if (!pid || !pidAlive(pid)) return resolve(false);
    if (process.platform === 'win32') {
      execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }, (error, stdout) => {
        resolve(!error && /^"rojo(-[0-9a-f]+)?(\.exe)?"/im.test(String(stdout).trim()));
      });
    } else {
      execFile('ps', ['-p', String(pid), '-o', 'comm='], { windowsHide: true }, (error, stdout) => resolve(!error && /(^|\/)rojo(-[0-9a-f]+)?$/m.test(String(stdout).trim())));
    }
  });
}

/** @param {number} pid @returns {Promise<void>} */
export function killTree(pid) {
  return new Promise((resolve) => {
    if (!pidAlive(pid)) return resolve();
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    } else {
      try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
      resolve();
    }
  });
}

/**
 * Starts `rojo serve` detached, its output appended to the project's log, from
 * the project's folder so Rokit/Aftman/Foreman shims pick the Rojo version
 * that project pins.
 * @type {RojoProcesses['spawn']}
 */
export function spawnRojo({ command, args, cwd, logPath }) {
  const out = fs.openSync(logPath, 'a');
  try {
    const child = spawn(command, args, { cwd, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
    child.unref();
    return { pid: child.pid ?? null, onError: (fn) => { child.on('error', fn); } };
  } finally {
    fs.closeSync(out);
  }
}

/** The real processes. @type {RojoProcesses} */
export const realProcesses = Object.freeze({
  spawn: spawnRojo, alive: pidAlive, isRojo: isRojoProcess, kill: killTree,
  probe: (/** @type {number} */ port, /** @type {string|undefined} */ host) => probe(port, host ? { host } : {}),
});

/** An IPv4 address as a number. @param {string} ip */
const ipNumber = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0); // not-a-rule: IPv4 octets
/** @param {string} ip @param {string} base @param {number} bits */
const inRange = (ip, base, bits) => Math.floor(ipNumber(ip) / 2 ** (32 - bits)) === Math.floor(ipNumber(base) / 2 ** (32 - bits)); // not-a-rule: IPv4 width
// Tailscale hands out 100.64.0.0/10 (RFC 6598); local networks use RFC 1918's ranges.
const TAILNET = /** @type {const} */ (['100.64.0.0', 10]); // not-a-rule: RFC 6598 range
const PRIVATE = /** @type {const} */ ([['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16]]); // not-a-rule: RFC 1918 ranges

/**
 * This PC's tailnet and LAN addresses, read from its network interfaces (no
 * program is run): the first IPv4 address in Tailscale's range, and the
 * first private one outside it.
 * @param {() => ReturnType<typeof os.networkInterfaces>} [interfaces] @returns {HubAddresses}
 */
export function hubAddresses(interfaces = os.networkInterfaces) {
  const all = Object.values(interfaces()).flat().filter((a) => a && !a.internal && (a.family === 'IPv4' || /** @type {*} */ (a.family) === 4)).map((a) => /** @type {*} */ (a).address); // not-a-rule: Node's IPv4 family tag
  const tailscale = all.find((ip) => inRange(ip, ...TAILNET)) ?? null;
  const lan = all.find((ip) => ip !== tailscale && PRIVATE.some(([base, bits]) => inRange(ip, base, bits))) ?? null;
  return { tailscale, lan };
}

/** The app's bundled files (bin/<parts> in the repo, or the packaged app's resources). @param {...string} parts */
export function bundledFile(...parts) {
  const v3 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const resources = /** @type {*} */ (process).resourcesPath;
  // v3's own bin/ first, then the repo's (where v2 keeps rojo.exe and the plugin today).
  const candidates = [resources && path.join(resources, ...parts), path.join(v3, 'bin', ...parts), path.join(v3, '..', 'bin', ...parts)].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file)) || null;
}

/**
 * The servers outlive the app and Windows locks a running exe, so they run a
 * copy kept in the data folder (named by its contents).
 * @param {string|null} bundled @param {string} dataDir @returns {string|null}
 */
export function runnableRojo(bundled, dataDir) {
  if (!bundled) return null;
  try {
    const bytes = fs.readFileSync(bundled);
    const hash = createHash('sha1').update(bytes).digest('hex').slice(0, 12); // not-a-rule: file name hash width, as v2
    const dir = path.join(dataDir, ROJO_BIN_FOLDER);
    const copy = path.join(dir, `rojo-${hash}${path.extname(bundled)}`);
    if (!fs.existsSync(copy)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${copy}.tmp`, bytes);
      fs.renameSync(`${copy}.tmp`, copy);
      if (process.platform !== 'win32') fs.chmodSync(copy, 0o755); // not-a-rule: file mode rwxr-xr-x
    }
    // Older copies go once nothing runs them (a running one stays locked).
    for (const name of fs.readdirSync(dir)) {
      if (path.join(dir, name) !== copy) fs.rm(path.join(dir, name), { force: true }, () => {});
    }
    return copy;
  } catch {
    return bundled;
  }
}

/**
 * The Rojo program (ROJO_COMMAND): RAG_ROJO (or v2's ROJO_MULTIPLEX_ROJO), then
 * the bundled Rojo (with the Windows symlink fix), then rojo on PATH.
 * @param {{dataDir: string, env?: NodeJS.ProcessEnv}} o
 */
export function resolveRojoCommand({ dataDir, env = process.env }) {
  return ROJO_COMMAND ?? env.RAG_ROJO ?? env.ROJO_MULTIPLEX_ROJO ?? runnableRojo(bundledFile('rojo', process.platform === 'win32' ? 'rojo.exe' : 'rojo'), dataDir) ?? 'rojo';
}

/** The bundled Rojo Multiplex plugin (the ROJO_PLUGIN_MANAGED fallback only), or null. The gateway's own plugin is built into features/rojo/plugin/build/. */
export const bundledPlugin = () => bundledFile('rojo', ROJO_PLUGIN_FILE_NAME);

/** A ~/ folder constant as the part below the home folder. @param {string} folder */
const belowHome = (folder) => folder.replace(/^~\//, '');

/**
 * This PC's Studio plugins folder: ROJO_PLUGIN_INSTALL_FOLDER (%VARS% from env)
 * on Windows, ROJO_PLUGIN_INSTALL_FOLDER_MAC (~ = home) on a Mac.
 * @param {NodeJS.ProcessEnv} [env] @param {{platform?: string, home?: string}} [o]
 */
export function pluginsFolder(env = process.env, { platform = process.platform, home = os.homedir() } = {}) {
  if (platform === 'darwin') return path.join(home, ...belowHome(ROJO_PLUGIN_INSTALL_FOLDER_MAC).split('/'));
  return ROJO_PLUGIN_INSTALL_FOLDER.replace(/%(\w+)%/g, (_m, name) => env[name] ?? '').replace(/\\/g, path.sep);
}

/**
 * The sh script that writes a plugin file (the gateway's own, or Rojo
 * Multiplex as the fallback) into a Mac's plugins folder
 * (ROJO_PLUGIN_INSTALL_FOLDER_MAC), its bytes coming in raw on stdin, removes
 * the named older files there (exact names, nothing else), and answers
 * `<MARK>true` once the file is in place. No agent text reaches it.
 * @param {string} [fileName] @param {readonly string[]} [remove] file names to remove from that folder
 */
export function macPluginInstallScript(fileName = ROJO_PLUGIN_FILE_NAME, remove = []) {
  const dir = shQuote(belowHome(ROJO_PLUGIN_INSTALL_FOLDER_MAC));
  const part = shQuote(`${fileName}.part`);
  // Staged beside the plugins folder (same disk, so mv is a rename), never inside it, and removed if the write fails:
  // a write cut short leaves nothing Studio would see. An older version's .part inside the folder is removed too.
  const staged = shQuote(`.${fileName}.part`);
  const gone = remove.filter((n) => n && !/[/\\]/.test(n) && n !== fileName).map((n) => `"$d"/${shQuote(n)}`);
  return `d="$HOME"/${dir} && mkdir -p "$d" && t="$(dirname "$d")"/${staged}.$$ && { cat > "$t" && mv -f "$t" "$d"/${shQuote(fileName)} || { rm -f "$t"; false; }; } && rm -f "$d"/${part}${gone.length ? ` && rm -f ${gone.join(' ')}` : ''} && echo ${MARK}true`;
}
