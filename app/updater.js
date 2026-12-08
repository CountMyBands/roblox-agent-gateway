// @ts-check
// Self-update for the app on a paired device. The hub relays the newest
// release (releases.js, GET /api/updates on the device port); this asks it for
// the version, downloads this platform's zip, checks its SHA-256
// (DEVICES_UPDATES_VERIFY_SHA256), unpacks it, and hands the swap to a small
// detached script that waits for the app to exit, replaces it in place and
// starts it again. A Mac keeps the old bundle aside and puts it back if the
// copy fails (DEVICES_UPDATES_MAC_ROLLBACK); Windows mirrors the folder in
// place (DEVICES_UPDATES_WINDOWS_ROLLBACK is off: the known gap).
//
// Processes (tar, ditto, PowerShell, sh) start only through the injected
// runner (src/machines/hosts/run.js createProcessRunner(), passed by
// app/main.js; tests pass a fake).
//
// v2: electron/updater.cjs (the same steps, the same scripts).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DEVICES_UPDATES_CHECK_MINUTES, DEVICES_UPDATES_DOWNLOAD_TIMEOUT_MS, DEVICES_UPDATES_FIRST_CHECK_MS, DEVICES_UPDATES_MAC_ROLLBACK,
  DEVICES_UPDATES_META_TIMEOUT_MS, DEVICES_UPDATES_PACKAGED_ONLY, DEVICES_UPDATES_SOURCE, DEVICES_UPDATES_UNPACK_TIMEOUT_MS, DEVICES_UPDATES_VERIFY_SHA256,
  DEVICES_UPDATES_WINDOWS_ROLLBACK,
} from '../src/constants/devices.js';
import { UPDATES_DEVICES_MATCH_HUB } from '../src/constants/app.js';

const MINUTE = 60 * 1000; // not-a-rule: ms per minute
const EXECUTABLE = 0o755; // not-a-rule: POSIX file mode (the swap script runs)

/** This platform's key in a release manifest ("win32-x64", "darwin-arm64"). */
export const platformKey = (platform = process.platform, arch = process.arch) => `${platform}-${arch}`;

/**
 * Compared part by part as numbers, not as text; anything that is not x.y.z sorts lowest. (releases.js uses the same.)
 * @param {*} a @param {*} b @returns {-1|0|1}
 */
export function compareVersions(a, b) {
  /** @param {*} value */
  const parts = (value) => (/^v?(\d+)\.(\d+)\.(\d+)/.exec(String(value || '')) ?? ['', '0', '0', '0']).slice(1).map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

/** @param {string} file @returns {Promise<string>} */
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * What gets replaced: the .app bundle on a Mac, the app folder on Windows.
 * @param {string} [execPath] @param {string} [platform] @returns {string|null}
 */
export function installTarget(execPath = process.execPath, platform = process.platform) {
  if (platform === 'darwin') {
    const bundle = execPath.split('/Contents/MacOS/')[0];
    return bundle.endsWith('.app') ? bundle : null;
  }
  return path.dirname(execPath);
}

/**
 * The unpacked new app inside staging: the .app bundle, or the folder that holds the exe.
 * @param {string} staging @param {string} exeName @param {string} [platform] @returns {string|null}
 */
export function findUnpacked(staging, exeName, platform = process.platform) {
  const entries = fs.readdirSync(staging);
  if (platform === 'darwin') {
    const bundle = entries.find((name) => name.endsWith('.app'));
    return bundle ? path.join(staging, bundle) : null;
  }
  if (entries.includes(exeName)) return staging;
  for (const name of entries) if (fs.existsSync(path.join(staging, name, exeName))) return path.join(staging, name);
  return null;
}

/** @param {string} text */
const shQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;
/** @param {string} text */
const psQuote = (text) => `'${String(text).replace(/'/g, "''")}'`;

/**
 * The script that swaps the app once this process (pid) has exited.
 * sign: on a Mac, {script, dir} to sign the new app with the Mac's own identity before it opens (macSigning.js),
 * so its permissions carry over. rollback: put the old app back when the copy fails (default: the platform's constant).
 * @param {{platform: string, pid: number, unpacked: string, target: string, exe: string, log: string, sign?: {script: string, dir: string}|null, rollback?: boolean}} o
 * @returns {string}
 */
export function swapScript({ platform, pid, unpacked, target, exe, log, sign = null, rollback }) {
  if (platform === 'darwin') {
    const keepOld = rollback ?? DEVICES_UPDATES_MAC_ROLLBACK;
    const signing = sign ? [`  sh ${shQuote(sign.script)} ${shQuote(target)} ${shQuote(sign.dir)} || echo "[$(date)] signing failed; the app signs itself when it starts"`] : [];
    return [
      '#!/bin/sh',
      `exec >>${shQuote(log)} 2>&1`,
      `echo "[$(date)] waiting for pid ${pid} to exit"`,
      `while kill -0 ${pid} 2>/dev/null; do sleep 0.5; done`,
      `old=${shQuote(`${target}.old`)}`,
      'rm -rf "$old"',
      keepOld
        ? `if mv ${shQuote(target)} "$old" && ditto ${shQuote(unpacked)} ${shQuote(target)}; then`
        : `if rm -rf ${shQuote(target)} && ditto ${shQuote(unpacked)} ${shQuote(target)}; then`,
      '  rm -rf "$old"',
      `  echo "[$(date)] updated ${target}"`,
      ...signing,
      'else',
      ...(keepOld
        ? ['  echo "[$(date)] update failed; putting the old app back"', `  rm -rf ${shQuote(target)}`, `  mv "$old" ${shQuote(target)}`]
        : ['  echo "[$(date)] update failed"']),
      'fi',
      `open ${shQuote(target)}`,
      '',
    ].join('\n');
  }
  const keepOld = rollback ?? DEVICES_UPDATES_WINDOWS_ROLLBACK;
  const old = `${target}.old`;
  return [
    "$ErrorActionPreference='Continue'",
    `Start-Transcript -Append -LiteralPath ${psQuote(log)} | Out-Null`,
    `while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 500 }`,
    'Start-Sleep -Seconds 1',
    ...(keepOld ? [`robocopy ${psQuote(target)} ${psQuote(old)} /MIR /R:5 /W:2 /NFL /NDL /NJH /NP | Out-Null`] : []),
    `robocopy ${psQuote(unpacked)} ${psQuote(target)} /MIR /R:5 /W:2 /NFL /NDL /NJH /NP | Out-Null`,
    '"robocopy exit code $LASTEXITCODE"',
    // robocopy: 8 and above is a failure.
    ...(keepOld ? [`if ($LASTEXITCODE -ge 8) { "putting the old app back"; robocopy ${psQuote(old)} ${psQuote(target)} /MIR /R:5 /W:2 /NFL /NDL /NJH /NP | Out-Null }`] : []),
    `Start-Process -FilePath ${psQuote(exe)} -WorkingDirectory ${psQuote(target)}`,
    'Stop-Transcript | Out-Null',
    '',
  ].join('\n');
}

/**
 * Throws unless a runner call succeeded.
 * @param {import('../src/machines/hosts/common.js').Run} run @param {string} command @param {string[]} args @param {object} [o]
 */
async function mustRun(run, command, args, o = {}) {
  const r = await run(command, args, { timeoutMs: DEVICES_UPDATES_UNPACK_TIMEOUT_MS, ...o });
  if (r.code !== 0 && r.code !== null) throw new Error(String(r.problem || r.stderr || `${command} exited ${r.code}`).trim());
  if (r.problem) throw new Error(r.problem);
  return r;
}

/**
 * Starts the swap script so that it outlives this process. On Windows a
 * detached powershell.exe (no console) exits 0 without running its script, so
 * a normal one hands the script to a Start-Process'd powershell and exits.
 * @param {import('../src/machines/hosts/common.js').Run} run @param {string} script @param {string} [platform]
 */
export async function startSwap(run, script, platform = process.platform) {
  if (platform === 'darwin') { await run('/bin/sh', [script], { detached: true }); return; }
  const relay = `Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',${psQuote(`"${script}"`)}`;
  await mustRun(run, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', relay]);
}

/**
 * @param {{
 *   isPackaged: boolean, version: string,
 *   hubOrigin: string|(() => string|null),
 *   token: () => Promise<string|null>|string|null,
 *   dataDir: string,
 *   run: import('../src/machines/hosts/common.js').Run,
 *   quit: () => Promise<void>|void,
 *   log?: (line: string) => void,
 *   onUpdate?: (o: {version: string}) => void,
 *   onAvailable?: (o: {version: string}) => void,
 *   autoInstall?: () => boolean|Promise<boolean>,
 *   signApp?: {script: string, dir: string}|null,
 *   fetch?: typeof fetch,
 *   execPath?: string, platform?: string, arch?: string, pid?: number,
 * }} o
 *   token: the device's own token (from the pairing in the secret store); hubOrigin: the hub address in use;
 *   quit: quits the app cleanly (the swap script waits for it); onUpdate: tells the person why the app vanishes (app.notify.updating);
 *   autoInstall: whether an update installs by itself (devices.updates.autoInstall for this machine), asked at each check;
 *   onAvailable: with it off, a newer version is ready (the tray offers it; check({install: true}) installs it)
 */
export function createUpdater({ isPackaged, version, hubOrigin, token, dataDir, run, quit, log = () => {}, onUpdate = () => {}, onAvailable = () => {}, autoInstall = () => true, signApp = null, fetch: doFetch = fetch, execPath = process.execPath, platform = process.platform, arch = process.arch, pid = process.pid }) {
  if (DEVICES_UPDATES_SOURCE !== 'hub') throw new Error(`devices update from '${DEVICES_UPDATES_SOURCE}', which this app does not know`);
  const dir = path.join(dataDir, 'updates');
  let busy = false;
  /** @type {NodeJS.Timeout[]} */
  let timers = [];
  const origin = () => (typeof hubOrigin === 'function' ? hubOrigin() : hubOrigin);
  const headers = async () => { const t = await token(); return t ? { authorization: `Bearer ${t}` } : {}; };

  /**
   * One check; the new version once it is being installed, else null. install: the person picked it (the tray), so it
   * installs whatever devices.updates.autoInstall says.
   * @param {{install?: boolean}} [o]
   */
  async function check({ install = false } = {}) {
    if (busy || (DEVICES_UPDATES_PACKAGED_ONLY && !isPackaged)) return null;
    const base = origin();
    if (!base) return null;
    busy = true;
    try {
      const response = await doFetch(`${base}/api/updates`, { headers: await headers(), signal: AbortSignal.timeout(DEVICES_UPDATES_META_TIMEOUT_MS) });
      if (!response.ok) return null;
      const latest = /** @type {*} */ (await response.json()).latest;
      // UPDATES_DEVICES_MATCH_HUB: whatever the hub offers, when it is not this version (older too: the hub's own version is the one to run).
      if (!latest || (UPDATES_DEVICES_MATCH_HUB ? latest.version === version : compareVersions(latest.version, version) <= 0)) return null;
      const asset = (latest.assets ?? []).find((/** @type {*} */ entry) => entry.platform === platformKey(platform, arch));
      if (!asset) return null;
      const target = installTarget(execPath, platform);
      if (!target) { log(`update ${latest.version}: cannot tell where this app is installed (${execPath})`); return null; }
      if (!install && !(await autoInstall())) { log(`update ${latest.version} is ready (this is ${version}); it installs when picked in the tray (devices.updates.autoInstall is off)`); onAvailable({ version: latest.version }); return null; }
      log(`update ${latest.version} available (this is ${version}); downloading ${asset.name}`);

      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, path.basename(String(asset.name)));
      const verified = async () => !DEVICES_UPDATES_VERIFY_SHA256 || (await sha256File(file)) === asset.sha256;
      if (!fs.existsSync(file) || !(await verified())) {
        const download = await doFetch(`${base}/api/updates/download/${encodeURIComponent(asset.name)}`, { headers: await headers(), signal: AbortSignal.timeout(DEVICES_UPDATES_DOWNLOAD_TIMEOUT_MS) });
        if (!download.ok || !download.body) throw new Error(`download failed (HTTP ${download.status})`);
        await pipeline(Readable.fromWeb(/** @type {*} */ (download.body)), fs.createWriteStream(`${file}.tmp`));
        fs.renameSync(`${file}.tmp`, file);
        if (!(await verified())) { fs.rmSync(file, { force: true }); throw new Error(`${asset.name} does not match its SHA-256`); }
      }

      const staging = path.join(dir, `staging-${latest.version}`);
      fs.rmSync(staging, { recursive: true, force: true });
      fs.mkdirSync(staging, { recursive: true });
      if (platform === 'darwin') await mustRun(run, 'ditto', ['-x', '-k', file, staging]);
      else await mustRun(run, 'tar', ['-xf', file, '-C', staging]);
      const exeName = path.basename(execPath);
      const unpacked = findUnpacked(staging, exeName, platform);
      if (!unpacked) throw new Error(`${asset.name} does not hold the app`);

      const logFile = path.join(dir, 'update.log');
      const script = path.join(dir, platform === 'darwin' ? 'swap.sh' : 'swap.ps1');
      fs.writeFileSync(script, swapScript({ platform, pid, unpacked, target, exe: path.join(target, exeName), log: logFile, sign: signApp }), { mode: EXECUTABLE });
      await startSwap(run, script, platform);
      log(`installing ${latest.version}: the app restarts by itself`);
      onUpdate({ version: latest.version });
      await quit();
      return latest.version;
    } catch (e) {
      log(`update check failed: ${/** @type {Error} */ (e).message}`);
      return null;
    } finally {
      busy = false;
    }
  }

  return {
    check,
    /** First check DEVICES_UPDATES_FIRST_CHECK_MS after start, then every DEVICES_UPDATES_CHECK_MINUTES. */
    start() {
      timers.push(setTimeout(() => void check(), DEVICES_UPDATES_FIRST_CHECK_MS));
      timers.push(setInterval(() => void check(), DEVICES_UPDATES_CHECK_MINUTES * MINUTE));
      for (const t of timers) t.unref?.();
    },
    stop() { for (const timer of timers) clearTimeout(timer); timers = []; },
  };
}

/** @typedef {ReturnType<typeof createUpdater>} Updater */
