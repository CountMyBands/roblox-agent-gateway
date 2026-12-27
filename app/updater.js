// @ts-check
// Self-update for the app on a paired device. The hub relays the newest
// release (releases.js, GET /api/updates on the device port); this asks it for
// the version, downloads this platform's zip, checks its SHA-256
// (DEVICES_UPDATES_VERIFY_SHA256), unpacks it, and hands the swap to a small
// detached script that waits for the app to exit (and ends one that hangs while
// it quits, DEVICES_UPDATES_QUIT_WAIT_MS), replaces it in place and starts it
// again. Windows copies the new files into the folder in place and then removes
// only what the old version brought and the new one does not have
// (SHIPPED_FILE), so the installer's uninstaller and the person's own files in
// that folder stay. A version's zip and unpacked copy go once it runs, and any
// other version's go when the next one installs (ownDownload).
//
// The update is downloaded and unpacked at once, and installed when nothing is
// being tested on this machine: the hub says when (testsEnded: the device
// link's, src/devices/client.js; DEVICES_UPDATES_WAIT_FOR_TESTS). The person
// can install it at once from the tray, and a check that finds another version
// meanwhile replaces the one that waits.
//
// The old version is kept until the new one is known to run: a Mac moves its
// bundle aside (DEVICES_UPDATES_MAC_ROLLBACK), Windows copies the files the
// update replaces or removes to <data>/updates/previous, one version, until the
// next update (DEVICES_UPDATES_WINDOWS_ROLLBACK). When the copy fails, or the
// new app ends before its run record says it is ready
// (DEVICES_UPDATES_ROLLBACK_UNTIL_READY), the script puts the old one back and
// starts it; that app tells the hub once and leaves that version alone until
// another is offered (failedSwap, failedVersion).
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
  DEVICES_UPDATES_META_TIMEOUT_MS, DEVICES_UPDATES_PACKAGED_ONLY, DEVICES_UPDATES_QUIT_WAIT_MS, DEVICES_UPDATES_ROLLBACK_UNTIL_READY, DEVICES_UPDATES_SOURCE, DEVICES_UPDATES_UNPACK_TIMEOUT_MS, DEVICES_UPDATES_VERIFY_SHA256,
  DEVICES_UPDATES_SKIP_UNREPLACEABLE, DEVICES_UPDATES_WINDOWS_ROLLBACK,
} from '../src/constants/devices.js';
import { APP_RUN_RECORD, APP_RUN_RECORD_FILE, UPDATES_DEVICES_MATCH_HUB } from '../src/constants/app.js';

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
/** In <data>/updates on Windows: the files of the version before that the last update replaced or removed. */
const PREVIOUS_FOLDER = 'previous';
/** What a file in use is renamed with while the update replaces it (after its name and the script's pid); it goes at the end, or at the next update. */
const ASIDE = '.rag-replaced';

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

/** The swap script's log of its last run, or '' (update.log). @param {string} logFile */
function lastSwap(logFile) {
  try { return fs.readFileSync(logFile, 'utf8').split(/^(?=\[[^\]]*\] waiting for pid )/m).pop() ?? ''; } catch { return ''; }
}

/**
 * How the last swap went, from the swap script's log (update.log): the lines of its last run when that run failed
 * and nobody was told yet, else null. Told once: the line REPORTED_MARK is added after it is read.
 * @param {string} logFile @returns {string|null}
 */
export function failedSwap(logFile) {
  const last = lastSwap(logFile);
  if (!SWAP_FAILED.test(last) || last.includes(REPORTED_MARK)) return null;
  try { fs.appendFileSync(logFile, `${REPORTED_MARK}\n`); } catch { /* told again next start */ }
  // Without the frame PowerShell's transcript puts around its lines.
  return last.split(TRANSCRIPT_FRAME)[0].trim().split(/\r?\n/).slice(-SWAP_LOG_LINES).join(' | ');
}
/** The version the last swap could not install, told or not, or null when it worked. @param {string} logFile @returns {string|null} */
export const failedVersion = (logFile) => SWAP_FAILED_VERSION.exec(lastSwap(logFile))?.[1] ?? null;
const REPORTED_MARK = '[told the hub]';
const TRANSCRIPT_FRAME = '**********';
// The swap scripts' own failure lines (swapScript): the Mac's, and robocopy's exit codes from 8 up.
const SWAP_FAILED = /update failed|putting the old app back|robocopy exit code (?:[8-9]|[1-9]\d)\b/; // not-a-rule: robocopy's failure codes
const SWAP_FAILED_VERSION = /update failed: (\d+\.\d+\.\d+) /;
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
 * version: the version it installs, for the log's failure line (failedVersion).
 * sign: on a Mac, {script, dir} to sign the new app with the Mac's own identity before it opens (macSigning.js),
 * so its permissions carry over. rollback: put the old app back when the update fails (default: the platform's constant).
 * previous: on Windows, the folder that keeps the old version's files for it (none: no rollback).
 * runRecord: the app's run record (app-run.json): the new app is watched until its record says it is ready, and one that
 * ends before that is a failed update too. There is no time limit: a slow start that still runs is not a failure. null: not watched.
 * remove: on Windows, files (relative to target) the old version brought and the new one does not have; they go once the copy worked.
 * quitWaitMs: how long the process gets to exit before it is ended (DEVICES_UPDATES_QUIT_WAIT_MS).
 * @param {{platform: string, pid: number, unpacked: string, target: string, exe: string, log: string, version?: string, sign?: {script: string, dir: string}|null, rollback?: boolean, previous?: string|null, runRecord?: string|null, remove?: string[], quitWaitMs?: number}} o
 * @returns {string}
 */
export function swapScript({ platform, pid, unpacked, target, exe, log, version = 'the new version', sign = null, rollback, previous = null, runRecord = null, remove = [], quitWaitMs = DEVICES_UPDATES_QUIT_WAIT_MS }) {
  const stuck = `the old app (pid ${pid}) had not exited after ${quitWaitMs / SECOND} s, so it was ended`;
  const notReady = `update failed: ${version} ended before it was ready`;
  if (platform === 'darwin') {
    const keepOld = rollback ?? DEVICES_UPDATES_MAC_ROLLBACK;
    const watch = keepOld && runRecord;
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
      ...(keepOld ? [
        'put_back() {',
        // Nothing was moved aside: the old app is still where it was.
        '  [ -e "$old" ] || return',
        `  rm -rf ${shQuote(target)}`,
        `  mv "$old" ${shQuote(target)}`,
        '}',
      ] : []),
      keepOld
        ? `if mv ${shQuote(target)} "$old" && ditto ${shQuote(unpacked)} ${shQuote(target)}; then`
        : `if rm -rf ${shQuote(target)} && ditto ${shQuote(unpacked)} ${shQuote(target)}; then`,
      ...(watch ? [] : ['  rm -rf "$old"']),
      `  echo "[$(date)] updated ${target}"`,
      ...signing,
      ...(watch ? [
        `  record=${shQuote(runRecord)}`,
        `  started() { sed -n 's/.*"startedAt":"\\([^"]*\\)".*/\\1/p' "$record" 2>/dev/null; }`,
        '  before=$(started)',
        // open -W ends with the app it opened.
        `  open -W ${shQuote(target)} &`,
        '  opened=$!',
        '  while :; do',
        // Looked at before the record is read: a record written just before the app ended still counts.
        `    ended=; kill -0 "$opened" 2>/dev/null || ps -axo comm= | grep -qxF ${shQuote(exe)} || ended=1`,
        '    if [ "$(started)" != "$before" ] && grep -qE \'"readyAt":"|"stopped":\\{\' "$record"; then',
        '      kill "$opened" 2>/dev/null',
        '      rm -rf "$old"',
        '      exit 0',
        '    fi',
        '    [ -z "$ended" ] || break',
        `    sleep ${SWAP_POLL_MS / SECOND}`,
        '  done',
        `  echo "[$(date)] ${notReady}; putting the old app back"`,
        '  put_back',
      ] : []),
      'else',
      ...(keepOld
        ? [`  echo "[$(date)] update failed: ${version} could not be copied; putting the old app back"`, '  put_back']
        : [`  echo "[$(date)] update failed: ${version} could not be copied"`]),
      'fi',
      `open ${shQuote(target)}`,
      '',
    ].join('\n');
  }
  const keepOld = (rollback ?? DEVICES_UPDATES_WINDOWS_ROLLBACK) && previous;
  const watch = keepOld && runRecord;
  const robocopy = (/** @type {string} */ from) => `robocopy ${from} ${psQuote(target)} /E /R:5 /W:2 /NFL /NDL /NJH /NP | Out-Null`;
  // The working directory is read as a pattern (a "[" in it), the program's path as it is.
  const start = `Start-Process -FilePath ${psQuote(exe)} -WorkingDirectory ([WildcardPattern]::Escape(${psQuote(target)}))`;
  const removing = remove.map((file) => `  Remove-Item -Force -LiteralPath ${psQuote(path.win32.join(target, file))}`);
  const waiting = [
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
  ];
  // /E, never /MIR: what the app did not bring (the uninstaller, a person's files) is not this script's to delete.
  if (!keepOld) {
    return [
      ...waiting,
      robocopy(psQuote(unpacked)),
      '$copied = $LASTEXITCODE',
      '"robocopy exit code $copied"',
      // robocopy: 8 and above is a failure.
      `if ($copied -ge 8) { "update failed: ${version} could not be copied" }`,
      ...(removing.length ? ['if ($copied -lt 8) {', ...removing, '}'] : []),
      start,
      'Stop-Transcript | Out-Null',
      '',
    ].join('\n');
  }
  return [
    ...waiting,
    `$new = ${psQuote(unpacked)}`,
    `$target = ${psQuote(target)}`,
    `$previous = ${psQuote(previous)}`,
    'function Files($folder) {',
    '  $root = (Get-Item -LiteralPath $folder -Force).FullName',
    '  Get-ChildItem -LiteralPath $root -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($root.Length + 1) }',
    '}',
    // A file still in use can't be written over, but one a program runs from (a Rojo server) can be renamed, and it runs on.
    'function CopyIn($folder) {',
    '  foreach ($file in @(Files $folder)) {',
    '    $there = Get-Item -LiteralPath (Join-Path $target $file) -Force -ErrorAction SilentlyContinue',
    '    if (-not $there) { continue }',
    '    $here = Get-Item -LiteralPath (Join-Path $folder $file) -Force',
    '    if ($there.Length -eq $here.Length -and $there.LastWriteTimeUtc -eq $here.LastWriteTimeUtc) { continue }',
    "    try { [IO.File]::Open($there.FullName, 'Open', 'Write', 'None').Close() }",
    `    catch { try { [IO.File]::Move($there.FullName, "$($there.FullName).$PID${ASIDE}") } catch { "in use: $file" } }`,
    '  }',
    `  ${robocopy('$folder')}`,
    '  $LASTEXITCODE',
    '}',
    `function ClearAside { Get-ChildItem -LiteralPath $target -Recurse -File -Force -Filter '*${ASIDE}' | Remove-Item -Force -ErrorAction SilentlyContinue }`,
    'function PutBack {',
    // Of the files the new version brought, the ones that were not there before go; every other file is not this script's.
    '  foreach ($file in $files) { if (-not (Test-Path -LiteralPath (Join-Path $previous $file))) { Remove-Item -Force -LiteralPath (Join-Path $target $file) -ErrorAction SilentlyContinue } }',
    '  $back = @(CopyIn $previous)',
    '  $back | Where-Object { $_ -is [string] }',
    '  if ($back[-1] -ge 8) { "the old app could not be put back whole (robocopy exit code $($back[-1]))" }',
    '}',
    'ClearAside',
    '$files = @(Files $new)',
    `$remove = @(${remove.map((file) => psQuote(path.win32.normalize(file))).join(', ')})`,
    '$why = $null',
    'try {',
    '  if (Test-Path -LiteralPath $previous) { Remove-Item -Recurse -Force -LiteralPath $previous -ErrorAction Stop }',
    '  foreach ($file in $files + $remove) {',
    '    $from = Join-Path $target $file',
    '    if (-not (Test-Path -LiteralPath $from)) { continue }',
    '    $to = Join-Path $previous $file',
    '    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to))',
    // As often as robocopy tries a file (/R:5 /W:2).
    '    for ($try = 0; ; $try++) { try { [IO.File]::Copy($from, $to, $true); break } catch { if ($try -ge 5) { throw }; Start-Sleep -Seconds 2 } }',
    '  }',
    '} catch { $why = $_.Exception.Message }',
    '$running = $false',
    'if ($why) {',
    `  "update failed: ${version} was not copied, because the old version could not be kept first: $why"`,
    '} else {',
    '  $result = @(CopyIn $new)',
    '  $copied = $result[-1]',
    '  $result | Where-Object { $_ -is [string] }',
    '  "robocopy exit code $copied"',
    // robocopy: 8 and above is a failure.
    '  if ($copied -ge 8) {',
    `    "update failed: ${version} could not be copied; putting the old app back"`,
    '    PutBack',
    '  } else {',
    ...removing.map((line) => `  ${line}`),
    ...(watch ? [
      // The file is shared for writing and deleting while it is read: the app writes it meanwhile.
      '    function ReadRun {',
      '      try {',
      `        $file = [IO.File]::Open(${psQuote(runRecord)}, 'Open', 'Read', 'ReadWrite, Delete')`,
      '        try { (New-Object IO.StreamReader $file).ReadToEnd() | ConvertFrom-Json } finally { $file.Close() }',
      '      } catch { }',
      '    }',
      '    $before = (ReadRun).startedAt',
      `    $app = ${start} -PassThru`,
      '    if ($app) { [void]$app.Handle }',
      '    while ($true) {',
      // Looked at before the record is read: a record written just before the app ended still counts.
      '      $ended = -not $app -or $app.HasExited',
      '      $run = ReadRun',
      '      if ($run -and $run.startedAt -ne $before -and ($run.readyAt -or $run.stopped)) { $running = $true; break }',
      '      if ($ended) {',
      // One that was open already (a person started it meanwhile) took over from the one started here.
      `        $other = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq ${psQuote(exe)} -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1`,
      '        if (-not $other) { break }',
      '        $app = Get-Process -Id $other.ProcessId -ErrorAction SilentlyContinue',
      '      }',
      `      Start-Sleep -Milliseconds ${SWAP_POLL_MS}`,
      '    }',
      '    if (-not $running) {',
      `      "${notReady}$(if ($app) { " (exit code $($app.ExitCode))" }); putting the old app back"`,
      '      PutBack',
      '    }',
    ] : [
      `    ${start}`,
      '    $running = $true',
    ]),
    '  }',
    '}',
    'ClearAside',
    // The log is whole before the old app starts and reads it.
    'Stop-Transcript | Out-Null',
    `if (-not $running) { ${start} }`,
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
 *   onAvailable?: (o: {version: string, waiting?: boolean}) => void,
 *   onBlocked?: (text: string, plain?: string) => void,
 *   autoInstall?: () => boolean|Promise<boolean>,
 *   testsEnded?: (version: string) => {waits: boolean, done: Promise<boolean>},
 *   updateOff?: () => void,
 *   signApp?: {script: string, dir: string}|null,
 *   fetch?: typeof fetch,
 *   execPath?: string, platform?: string, arch?: string, pid?: number,
 * }} o
 *   token: the device's own token (from the pairing in the secret store); hubOrigin: the hub address in use;
 *   quit: quits the app cleanly (the swap script waits for it); onUpdate: tells the person why the app vanishes (app.notify.updating);
 *   autoInstall: whether an update installs by itself (devices.updates.autoInstall for this machine), asked at each check;
 *   onAvailable: a newer version is ready and does not install yet: autoInstall is off, it failed here before, or (waiting) it
 *   waits for the playtests here (the tray offers it; check({install: true}) installs it);
 *   testsEnded: done is true once nothing is being tested here, false when the update is not to be installed any more;
 *   waits: that may take a while; updateOff: the update no longer waits, so the hub sends test copies here again;
 *   onBlocked: an update that can't install here (cannotReplace) or a swap that failed (failedSwap), for the hub's Activity;
 *     plain: the same for a notification, when text is a log's
 */
export function createUpdater({ isPackaged, version, hubOrigin, token, dataDir, run, quit, log = () => {}, onUpdate = () => {}, onAvailable = () => {}, onBlocked = () => {}, autoInstall = () => true, testsEnded = () => ({ waits: false, done: Promise.resolve(true) }), updateOff = () => {}, signApp = null, fetch: doFetch = fetch, execPath = process.execPath, platform = process.platform, arch = process.arch, pid = process.pid }) {
  if (DEVICES_UPDATES_SOURCE !== 'hub') throw new Error(`devices update from '${DEVICES_UPDATES_SOURCE}', which this app does not know`);
  const dir = path.join(dataDir, 'updates');
  let busy = false;
  /** An unpacked update that waits for the playtests here to end, or is being installed. @type {{version: string, install: () => Promise<string|null>, installing: boolean}|null} */
  let ready = null;
  /** The update that waits is not installed after all. @param {string} why */
  function dropReady(why) {
    if (!ready || ready.installing) return;
    log(`update ${ready.version} no longer waits: ${why}`);
    ready = null;
    updateOff();
  }
  /** @type {NodeJS.Timeout[]} */
  let timers = [];
  const origin = () => (typeof hubOrigin === 'function' ? hubOrigin() : hubOrigin);
  const headers = async () => { const t = await token(); return t ? { authorization: `Bearer ${t}` } : {}; };
  /** The last cannotReplace() told, so a check that finds the same block again stays quiet. @type {string|null} */
  let lastBlocked = null;
  /** The failed version last skipped, so the next checks skip it quietly. @type {string|null} */
  let lastFailed = null;
  const exeName = path.basename(execPath);
  const shippedFile = path.join(dir, SHIPPED_FILE);
  const logFile = path.join(dir, 'update.log');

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
   * One check; the new version once it is being installed (after the wait for the playtests here), else null. install:
   * the person picked it (the tray), so it installs at once, whatever devices.updates.autoInstall says.
   * @param {{install?: boolean}} [o]
   */
  async function check({ install = false } = {}) {
    // Unpacked and waiting: the person's pick installs it now, with nothing more to ask the hub for.
    if (install && ready) return ready.install();
    if (busy || (DEVICES_UPDATES_PACKAGED_ONLY && !isPackaged)) return null;
    const base = origin();
    if (!base) return null;
    busy = true;
    /** @type {typeof ready} */
    let next = null;
    try {
      const response = await doFetch(`${base}/api/updates`, { headers: await headers(), signal: AbortSignal.timeout(DEVICES_UPDATES_META_TIMEOUT_MS) });
      if (!response.ok) return null;
      const latest = /** @type {*} */ (await response.json()).latest;
      // UPDATES_DEVICES_MATCH_HUB: whatever the hub offers, when it is not this version (older too: the hub's own version is the one to run).
      if (ready?.installing) return null;
      if (!latest || (UPDATES_DEVICES_MATCH_HUB ? latest.version === version : compareVersions(latest.version, version) <= 0)) { dropReady(`the hub offers ${latest ? `${version}, which this is` : 'none now'}`); return null; }
      if (ready && ready.version !== latest.version) dropReady(`the hub offers ${latest.version} now`);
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
      // It did not install or start here before (the hub was told, start() below): only the person can try it again.
      if (!install && failedVersion(logFile) === latest.version) {
        if (lastFailed !== latest.version) log(`update ${latest.version} did not install here before, so this stays on ${version} until another version is offered; the tray can still install it`);
        lastFailed = latest.version;
        onAvailable({ version: latest.version });
        return null;
      }
      if (!install && !(await autoInstall())) { dropReady('devices.updates.autoInstall is off'); log(`update ${latest.version} is ready (this is ${version}); it installs when picked in the tray (devices.updates.autoInstall is off)`); onAvailable({ version: latest.version }); return null; }
      // Unpacked already: it still waits.
      if (ready) return null;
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

      const entry = { version: String(latest.version), installing: false, install: () => handOver(entry, { unpacked, target, remove: remove ?? [] }) };
      ready = next = entry;
      if (install) return await entry.install();
    } catch (e) {
      log(`update check failed: ${/** @type {Error} */ (e).message}`);
      return null;
    } finally {
      busy = false;
    }
    // Not busy meanwhile: checks go on, for another version or the person's pick.
    const tests = testsEnded(next.version);
    if (tests.waits) {
      log(`update ${next.version} is ready; it installs when the playtests here end, or when picked in the tray`);
      onAvailable({ version: next.version, waiting: true });
    }
    return (await tests.done) && ready === next ? next.install() : null;
  }

  /**
   * Hands an unpacked update to the swap script and quits. Its version, or null when it could not start (or already did).
   * @param {NonNullable<typeof ready>} update @param {{unpacked: string, target: string, remove: string[]}} o
   */
  async function handOver(update, { unpacked, target, remove }) {
    if (update.installing) return null;
    update.installing = true;
    try {
      const script = path.join(dir, platform === 'darwin' ? 'swap.sh' : 'swap.ps1');
      // An older version may be one that never says it is ready (UPDATES_DEVICES_MATCH_HUB moves back too), so its start is not judged.
      const runRecord = DEVICES_UPDATES_ROLLBACK_UNTIL_READY && APP_RUN_RECORD && compareVersions(update.version, version) > 0 ? path.join(dataDir, APP_RUN_RECORD_FILE) : null;
      const swap = swapScript({ platform, pid, unpacked, target, exe: execPath, log: logFile, version: update.version, sign: signApp, previous: path.join(dir, PREVIOUS_FOLDER), runRecord, remove });
      // Windows PowerShell reads a script with no byte order mark in the PC's old code page: a folder name such as "Jörg" would be another one.
      fs.writeFileSync(script, platform === 'win32' ? `\uFEFF${swap}` : swap, { mode: EXECUTABLE });
      await startSwap(run, script, platform);
      log(`installing ${update.version}: the app restarts by itself`);
      onUpdate({ version: update.version });
      await quit();
      ready = null;
      return update.version;
    } catch (e) {
      log(`update ${update.version} could not start: ${/** @type {Error} */ (e).message}; the next check tries again`);
      ready = null;
      updateOff();
      return null;
    }
  }

  return {
    check,
    /** First check DEVICES_UPDATES_FIRST_CHECK_MS after start, then every DEVICES_UPDATES_CHECK_MINUTES. */
    start() {
      // A swap that failed since the last start (the old app opened again) is told to the hub once.
      const failed = failedSwap(logFile);
      if (failed) {
        const which = failedVersion(logFile);
        log(`the last update did not install: ${failed}`);
        const tried = which && which !== version ? `Update ${which} did not install here, so this machine stays on ${version} until a different version is offered (or someone picks it in the app's tray menu).` : null;
        onBlocked(tried ? `${tried} What happened: ${failed}` : `The last update did not install; the old app opened again: ${failed}`,
          tried ?? `The last update did not install, so it is still on ${version}. It tries again by itself; if that keeps failing, install the app there by hand.`);
      }
      if (isPackaged || !DEVICES_UPDATES_PACKAGED_ONLY) finishInstalled();
      timers.push(setTimeout(() => void check(), DEVICES_UPDATES_FIRST_CHECK_MS));
      timers.push(setInterval(() => void check(), DEVICES_UPDATES_CHECK_MINUTES * MINUTE));
      for (const t of timers) t.unref?.();
    },
    stop() { for (const timer of timers) clearTimeout(timer); timers = []; dropReady('the app is quitting'); },
  };
}

/** @typedef {ReturnType<typeof createUpdater>} Updater */
