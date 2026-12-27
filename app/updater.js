// @ts-check
// Self-update for the app on a paired device. The hub relays the newest
// release (releases.js, GET /api/updates on the device port); this asks it for
// the version, downloads this platform's zip, checks its SHA-256
// (DEVICES_UPDATES_VERIFY_SHA256), unpacks it, and hands the swap to a small
// detached script that waits for the app to exit (and ends one that hangs while
// it quits, DEVICES_UPDATES_QUIT_WAIT_MS), replaces it in place and starts it
// again. A Mac keeps the old bundle aside and puts it back if the copy fails
// (DEVICES_UPDATES_MAC_ROLLBACK); Windows copies the new files into the folder
// in place (DEVICES_UPDATES_WINDOWS_ROLLBACK is off: the known gap)
// and then removes only what the old version brought and the new one does not
// have (SHIPPED_FILE), so the installer's uninstaller and the person's own
// files in that folder stay. A version's zip and unpacked copy go once it runs,
// and any other version's go when the next one installs (ownDownload).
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
  DEVICES_UPDATES_META_TIMEOUT_MS, DEVICES_UPDATES_PACKAGED_ONLY, DEVICES_UPDATES_QUIT_WAIT_MS, DEVICES_UPDATES_SOURCE, DEVICES_UPDATES_UNPACK_TIMEOUT_MS, DEVICES_UPDATES_VERIFY_SHA256,
  DEVICES_UPDATES_SKIP_UNREPLACEABLE, DEVICES_UPDATES_WINDOWS_ROLLBACK,
} from '../src/constants/devices.js';
import { UPDATES_DEVICES_MATCH_HUB } from '../src/constants/app.js';

const MINUTE = 60 * 1000; // not-a-rule: ms per minute
const SECOND = 1000; // not-a-rule: ms per second
const SWAP_POLL_MS = 500; // not-a-rule: how often the Mac's swap script looks whether the app has exited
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

/** In <data>/updates on Windows: {version, files}, every file the installed version's zip put in the app folder. */
const SHIPPED_FILE = 'shipped.json';

/**
 * The version a file or folder in <data>/updates was downloaded or unpacked for by this updater ("RAG-3.0.7-win32-x64.zip",
 * its ".tmp", "staging-3.0.7"), or null for anything else there (its scripts and log, a hub's release folders).
 * @param {string} name @returns {string|null}
 */
export function ownDownload(name) {
  return (/^staging-(\d+\.\d+\.\d+)$/.exec(name) ?? /^.+-(\d+\.\d+\.\d+)-[a-z\d]+-[a-z\d]+\.zip(?:\.tmp)?$/.exec(name))?.[1] ?? null;
}

/**
 * Runs fn with app.asar as the plain file it is: Electron's fs shows an .asar as a folder, which a walk would go into.
 * @template T @param {() => T} fn @returns {T}
 */
function asarAsFile(fn) {
  const proc = /** @type {{noAsar?: boolean}} */ (process);
  const was = proc.noAsar;
  proc.noAsar = true;
  try { return fn(); } finally { proc.noAsar = was; }
}

/** Every file below a folder, relative to it, with "/" between folders. @param {string} folder @returns {string[]} */
export function filesBelow(folder) {
  return asarAsFile(() => fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(folder, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort());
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

/** Errors that mean a path can't be written (not that it is missing). */
const NOT_WRITABLE = new Set(['EACCES', 'EPERM', 'EROFS']);

/**
 * Why the installed app at target can't be replaced in place, or null. On a Mac: a bundle macOS runs from a read-only
 * copy (App Translocation: the app was opened where it was unzipped, still quarantined), where the swap can never
 * work, so the updater does not start one; or a folder this user can't write. Before this a Mac app run from its
 * Downloads folder quit to install a minute after each start, its swap failed and the old app opened again
 * (DEVICES_UPDATES_SKIP_UNREPLACEABLE).
 * @param {string} target installTarget() @param {string} [platform] @param {(file: string, mode: number) => void} [access]
 * @returns {string|null}
 */
export function cannotReplace(target, platform = process.platform, access = fs.accessSync) {
  if (platform === 'darwin' && /\/AppTranslocation\//.test(target)) {
    return `macOS runs this app from a read-only copy (App Translocation) because it was opened where it was unzipped; move ${path.basename(target)} into Applications and open it from there`;
  }
  for (const where of [path.dirname(target), target]) {
    try { access(where, fs.constants.W_OK); } catch (e) {
      const code = /** @type {*} */ (e)?.code;
      if (NOT_WRITABLE.has(code)) return `this user can't write ${where} (${code}), so an update can't replace the app there; move the app somewhere this user can write, such as Applications`;
    }
  }
  return null;
}

/**
 * How the last swap went, from the swap script's log (update.log): the lines of its last run when that run failed
 * and nobody was told yet, else null. Told once: the line REPORTED_MARK is added after it is read.
 * @param {string} logFile @returns {string|null}
 */
export function failedSwap(logFile) {
  let text = '';
  try { text = fs.readFileSync(logFile, 'utf8'); } catch { return null; }
  const runs = text.split(/^(?=\[[^\]]*\] waiting for pid )/m);
  const last = runs[runs.length - 1] ?? '';
  if (!SWAP_FAILED.test(last) || last.includes(REPORTED_MARK)) return null;
  try { fs.appendFileSync(logFile, `${REPORTED_MARK}\n`); } catch { /* told again next start */ }
  return last.trim().split(/\r?\n/).slice(-SWAP_LOG_LINES).join(' | ');
}
const REPORTED_MARK = '[told the hub]';
// The swap scripts' own failure lines (swapScript): the Mac's, and robocopy's exit codes from 8 up.
const SWAP_FAILED = /update failed|putting the old app back|robocopy exit code (?:[8-9]|[1-9]\d)\b/; // not-a-rule: robocopy's failure codes
const SWAP_LOG_LINES = 6; // not-a-rule: how many of the swap log's last lines the hub is told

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
 * remove: on Windows, files (relative to target) the old version brought and the new one does not have; they go once the copy worked.
 * quitWaitMs: how long the process gets to exit before it is ended (DEVICES_UPDATES_QUIT_WAIT_MS).
 * @param {{platform: string, pid: number, unpacked: string, target: string, exe: string, log: string, sign?: {script: string, dir: string}|null, rollback?: boolean, remove?: string[], quitWaitMs?: number}} o
 * @returns {string}
 */
export function swapScript({ platform, pid, unpacked, target, exe, log, sign = null, rollback, remove = [], quitWaitMs = DEVICES_UPDATES_QUIT_WAIT_MS }) {
  const stuck = `the old app (pid ${pid}) had not exited after ${quitWaitMs / SECOND} s, so it was ended`;
  if (platform === 'darwin') {
    const keepOld = rollback ?? DEVICES_UPDATES_MAC_ROLLBACK;
    const signing = sign ? [`  sh ${shQuote(sign.script)} ${shQuote(target)} ${shQuote(sign.dir)} || echo "[$(date)] signing failed; the app signs itself when it starts"`] : [];
    return [
      '#!/bin/sh',
      `exec >>${shQuote(log)} 2>&1`,
      `echo "[$(date)] waiting for pid ${pid} to exit"`,
      'tries=0',
      `while kill -0 ${pid} 2>/dev/null; do`,
      `  if [ "$tries" -eq ${Math.ceil(quitWaitMs / SWAP_POLL_MS)} ]; then`,
      // Another program that has the pid by now is never ended.
      `    case "$(ps -p ${pid} -o comm=)" in ${shQuote(`${target}/`)}*) echo "[$(date)] ${stuck}"; kill -9 ${pid};; esac`,
      '  fi',
      '  tries=$((tries + 1))',
      `  sleep ${SWAP_POLL_MS / SECOND}`,
      'done',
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
    // The same first line as the Mac's: failedSwap finds each run by it.
    `"[$(Get-Date)] waiting for pid ${pid} to exit"`,
    `$app = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    '$from = if ($app) { $app.Path }',
    // Another program that has the pid by now is never waited for or ended.
    `if ($app -and (-not $from -or $from -eq ${psQuote(exe)})) {`,
    `  if (-not $app.WaitForExit(${quitWaitMs})) {`,
    '    if ($from) {',
    `      "[$(Get-Date)] ${stuck}"`,
    // The app and its own helper processes, never its whole tree: a Studio it opened is its child too.
    `      Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | Where-Object { $_.ExecutablePath -eq ${psQuote(exe)} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
    '      Stop-Process -InputObject $app -Force',
    '    }',
    '    $app.WaitForExit()',
    '  }',
    '}',
    'Start-Sleep -Seconds 1',
    ...(keepOld ? [`robocopy ${psQuote(target)} ${psQuote(old)} /MIR /R:5 /W:2 /NFL /NDL /NJH /NP | Out-Null`] : []),
    // /E, never /MIR: what the app did not bring (the uninstaller, a person's files) is not this script's to delete.
    `robocopy ${psQuote(unpacked)} ${psQuote(target)} /E /R:5 /W:2 /NFL /NDL /NJH /NP | Out-Null`,
    '$copied = $LASTEXITCODE',
    '"robocopy exit code $copied"',
    // robocopy: 8 and above is a failure.
    ...(remove.length ? ['if ($copied -lt 8) {', ...remove.map((file) => `  Remove-Item -Force -LiteralPath ${psQuote(path.win32.join(target, file))}`), '}'] : []),
    ...(keepOld ? [`if ($copied -ge 8) { "putting the old app back"; robocopy ${psQuote(old)} ${psQuote(target)} /MIR /R:5 /W:2 /NFL /NDL /NJH /NP | Out-Null }`] : []),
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
 *   onBlocked?: (text: string, plain?: string) => void,
 *   autoInstall?: () => boolean|Promise<boolean>,
 *   signApp?: {script: string, dir: string}|null,
 *   fetch?: typeof fetch,
 *   execPath?: string, platform?: string, arch?: string, pid?: number,
 * }} o
 *   token: the device's own token (from the pairing in the secret store); hubOrigin: the hub address in use;
 *   quit: quits the app cleanly (the swap script waits for it); onUpdate: tells the person why the app vanishes (app.notify.updating);
 *   autoInstall: whether an update installs by itself (devices.updates.autoInstall for this machine), asked at each check;
 *   onAvailable: with it off, a newer version is ready (the tray offers it; check({install: true}) installs it);
 *   onBlocked: an update that can't install here (cannotReplace) or a swap that failed (failedSwap), for the hub's Activity;
 *     plain: the same for a notification, when text is a log's
 */
export function createUpdater({ isPackaged, version, hubOrigin, token, dataDir, run, quit, log = () => {}, onUpdate = () => {}, onAvailable = () => {}, onBlocked = () => {}, autoInstall = () => true, signApp = null, fetch: doFetch = fetch, execPath = process.execPath, platform = process.platform, arch = process.arch, pid = process.pid }) {
  if (DEVICES_UPDATES_SOURCE !== 'hub') throw new Error(`devices update from '${DEVICES_UPDATES_SOURCE}', which this app does not know`);
  const dir = path.join(dataDir, 'updates');
  let busy = false;
  /** @type {NodeJS.Timeout[]} */
  let timers = [];
  const origin = () => (typeof hubOrigin === 'function' ? hubOrigin() : hubOrigin);
  const headers = async () => { const t = await token(); return t ? { authorization: `Bearer ${t}` } : {}; };
  /** The last cannotReplace() told, so a check that finds the same block again stays quiet. @type {string|null} */
  let lastBlocked = null;
  const exeName = path.basename(execPath);
  const shippedFile = path.join(dir, SHIPPED_FILE);

  /** Removes this updater's own downloads and unpacked copies of the versions `which` picks. @param {(version: string) => boolean} which */
  function removeDownloads(which) {
    /** @type {string[]} */ let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      const of = ownDownload(name);
      if (!of || !which(of)) continue;
      try { asarAsFile(() => fs.rmSync(path.join(dir, name), { recursive: true, force: true })); } catch (e) { log(`could not remove the old download ${name}: ${/** @type {Error} */ (e).message}`); }
    }
  }

  /**
   * This version runs now, so its own download is done with: on Windows its files are noted first (SHIPPED_FILE), for
   * the next update to know which of them to take away, then its zip and unpacked copy go.
   */
  function finishInstalled() {
    try {
      const staging = path.join(dir, `staging-${version}`);
      const unpacked = platform === 'win32' && fs.existsSync(staging) ? findUnpacked(staging, exeName, platform) : null;
      if (unpacked) fs.writeFileSync(shippedFile, JSON.stringify({ version, files: filesBelow(unpacked) }));
    } catch (e) { log(`could not note which files ${version} brought (${/** @type {Error} */ (e).message}); the next update leaves its old files`); return; }
    removeDownloads((v) => v === version);
  }

  /** The files the running version brought that the new one does not have, or null when what it brought is not known. @param {string} unpacked */
  function outdatedFiles(unpacked) {
    /** @type {*} */ let shipped = null;
    try { shipped = JSON.parse(fs.readFileSync(shippedFile, 'utf8')); } catch { /* the installer put this version here */ }
    if (shipped?.version !== version || !Array.isArray(shipped.files)) return null;
    const now = new Set(filesBelow(unpacked).map((file) => file.toLowerCase()));
    return shipped.files.filter((/** @type {string} */ file) => !now.has(file.toLowerCase()));
  }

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
      const blocked = DEVICES_UPDATES_SKIP_UNREPLACEABLE ? cannotReplace(target, platform) : null;
      if (blocked) {
        if (blocked !== lastBlocked) {
          lastBlocked = blocked;
          log(`update ${latest.version} can't install: ${blocked}`);
          onBlocked(`Update ${latest.version} can't install (this is ${version}): ${blocked}`);
        }
        return null;
      }
      lastBlocked = null;
      if (!install && !(await autoInstall())) { log(`update ${latest.version} is ready (this is ${version}); it installs when picked in the tray (devices.updates.autoInstall is off)`); onAvailable({ version: latest.version }); return null; }
      log(`update ${latest.version} available (this is ${version}); downloading ${asset.name}`);

      fs.mkdirSync(dir, { recursive: true });
      removeDownloads((v) => v !== latest.version);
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
      asarAsFile(() => fs.rmSync(staging, { recursive: true, force: true }));
      fs.mkdirSync(staging, { recursive: true });
      if (platform === 'darwin') await mustRun(run, 'ditto', ['-x', '-k', file, staging]);
      else await mustRun(run, 'tar', ['-xf', file, '-C', staging]);
      const unpacked = findUnpacked(staging, exeName, platform);
      if (!unpacked) throw new Error(`${asset.name} does not hold the app`);
      const remove = platform === 'win32' ? outdatedFiles(unpacked) : [];
      if (!remove) log(`which files ${version} brought is not known (it was not installed by this updater); any that ${latest.version} no longer has stay in ${target}`);

      const logFile = path.join(dir, 'update.log');
      const script = path.join(dir, platform === 'darwin' ? 'swap.sh' : 'swap.ps1');
      fs.writeFileSync(script, swapScript({ platform, pid, unpacked, target, exe: path.join(target, exeName), log: logFile, sign: signApp, remove: remove ?? [] }), { mode: EXECUTABLE });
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
      // A swap that failed since the last start (the old app opened again) is told to the hub once.
      const failed = failedSwap(path.join(dir, 'update.log'));
      if (failed) { log(`the last update did not install: ${failed}`); onBlocked(`The last update did not install; the old app opened again: ${failed}`, `The last update did not install, so it is still on ${version}. It tries again by itself; if that keeps failing, install the app there by hand.`); }
      if (isPackaged || !DEVICES_UPDATES_PACKAGED_ONLY) finishInstalled();
      timers.push(setTimeout(() => void check(), DEVICES_UPDATES_FIRST_CHECK_MS));
      timers.push(setInterval(() => void check(), DEVICES_UPDATES_CHECK_MINUTES * MINUTE));
      for (const t of timers) t.unref?.();
    },
    stop() { for (const timer of timers) clearTimeout(timer); timers = []; },
  };
}

/** @typedef {ReturnType<typeof createUpdater>} Updater */
