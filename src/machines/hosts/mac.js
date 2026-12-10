// @ts-check
// A Mac's OS side, on this Mac or over ssh: sh one-liners, the same either
// way. Every agent-given value is a single-quoted literal, every id an integer.
//
//   - A published place opens with `open -g roblox-studio:...`.
//   - A file cannot go through `open`: that hands it to Studio's
//     protocol-handler stub, which relaunches Studio with
//     `-protocolString file://...` - launch intent None, a start page, and an
//     exit after 120 s (seen on Studio 0.741). So the Studio app is opened
//     with `-task EditFile -localPlaceFile`, which shows its window in the
//     logged-in session even when started over SSH.
//   - `open -g` leaves whatever the Mac's user is doing in front (the app's
//     focus guard sends the front back if Studio takes it later); -n starts a
//     new Studio even when one is open, which otherwise only comes forward and
//     drops the arguments. LaunchServices starts it, so it outlives the shell.
//   - Studio on a Mac ignores SIGTERM, so after a few seconds it gets SIGKILL.
// v2: lib/place-hosts.js:99-116, 277-278, 338-352, 446-480.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fill } from '../../core/text.js';
import { RECORDINGS_CAPTURE_FOLDER_MAC } from '../../constants/capture.js';
import {
  STUDIO_CLOSE_ENDS_PLAY_CHILDREN, STUDIO_CLOSE_MAC_KILL_GRACE_MS, STUDIO_HOST_CAPTURE_READ_TIMEOUT_MS, STUDIO_HOST_GLOBAL_SETTINGS_FILES, STUDIO_HOST_MAC_NOT_INSTALLED_MESSAGE,
  STUDIO_HOST_MAC_PROCESS_LIST, STUDIO_HOST_MAC_PROCESS_TREE,
  STUDIO_HOST_MAC_STUDIO_MCP, STUDIO_HOST_SH, STUDIO_HOST_SIGN_IN_LINE_CHARS, STUDIO_HOST_SIGN_IN_LINES, STUDIO_HOST_SIGN_IN_LOG_NAME,
  STUDIO_HOST_REPLICATION_LAG_SETTING, STUDIO_HOST_SIGN_IN_PLACE_GREP, STUDIO_HOST_STOP_POLL_MS, STUDIO_HOST_STOP_SETTLE_MS, STUDIO_PATHS_MAC_STUDIO, STUDIO_PROCESS_NAMES,
} from '../../constants/launches.js';
import {
  SIGN_IN_ACCOUNT_LOG_HEAD_BYTES, SIGN_IN_ACCOUNT_PATTERN, SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX, SIGN_IN_ASSISTANT_SETTINGS_FOLDERS, SIGN_IN_LOG_FOLDERS,
  SIGN_IN_LOGS_TO_SCAN,
} from '../../constants/signIn.js';
import { TEST_COPIES_DELIVER_STALL_MS, TEST_COPIES_DELIVER_TIMEOUT_MS, TEST_COPIES_MACHINE_FOLDER_MAC, TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS } from '../../constants/testCopies.js';
import {
  MARK, below, captureSegments, checkLaunchFile, checkPid, checkPlaceName, checkUserId, commands, lagLiteral, parseAccountScan, parseElapsed, parseLagSwap,
  placeFromCommandLine, protocolLaunch, readLocalAccount, saidTrue, shQuote, sshVia, swapLocalReplicationLag, writeLocalSettings, writtenPlace,
} from './common.js';
import { SIGN_IN_EVENTS } from './windows.js';
import { isTestCopyFile } from '../placeHost.js';

/**
 * @typedef {import('./common.js').Run} Run
 * @typedef {import('../placeHost.js').PlaceHost} PlaceHost
 * @typedef {import('../placeHost.js').PlaceProcess} PlaceProcess
 * @typedef {import('../placeHost.js').PlaceSpec} PlaceSpec
 */

const [, MAC_PROCESS] = STUDIO_PROCESS_NAMES;
const HOME = '~/';
const [, LOG_FOLDER_MAC] = SIGN_IN_LOG_FOLDERS;
const PLACES_BELOW = below(TEST_COPIES_MACHINE_FOLDER_MAC, HOME);
const CAPTURE_BELOW = below(RECORDINGS_CAPTURE_FOLDER_MAC, HOME);
const LOGS_BELOW = below(LOG_FOLDER_MAC, HOME);
const [, SETTINGS_FOLDER_MAC] = SIGN_IN_ASSISTANT_SETTINGS_FOLDERS;
const SETTINGS_BELOW = below(SETTINGS_FOLDER_MAC, HOME);
const [, GLOBAL_SETTINGS_MAC] = STUDIO_HOST_GLOBAL_SETTINGS_FILES;
const GLOBAL_SETTINGS_BELOW = below(GLOBAL_SETTINGS_MAC, HOME);
const POLLS = Math.round(STUDIO_CLOSE_MAC_KILL_GRACE_MS / STUDIO_HOST_STOP_POLL_MS);
const escapeRegExp = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const STUDIO_BINARY = new RegExp(`${escapeRegExp(MAC_PROCESS)}(?=\\s|$)`);
const UP_TO_BINARY = new RegExp(`^.*?${escapeRegExp(MAC_PROCESS)}`);
const STUDIO_MCP = new RegExp(STUDIO_HOST_MAC_STUDIO_MCP);
const BUNDLE_BINARY = new RegExp(`${escapeRegExp(MAC_PROCESS.replace(/^\/[^/]+\.app/, ''))}$`);

// ------------------------------------------------------------ scripts

/**
 * The Studio binary next to the StudioMCP the machine runs, or the default install.
 * @param {import('../backend.js').Machine} machine @param {boolean} remote
 */
export function macStudioBinary(machine, remote) {
  const command = remote ? String(machine.transport?.args?.at(-1) ?? '') : String(machine.transport?.command ?? '');
  const dir = STUDIO_MCP.exec(command.trim())?.[1];
  return dir ? `${dir}/${path.posix.basename(STUDIO_PATHS_MAC_STUDIO)}` : STUDIO_PATHS_MAC_STUDIO;
}

/**
 * Opens Studio on a place: the roblox-studio: link, or the app on a file.
 * @param {string} studio the Studio binary @param {PlaceSpec} spec @param {boolean} [background]
 */
export function macLaunchScript(studio, spec, background = true) {
  const open = background ? 'open -g' : 'open';
  const bundle = String(studio).replace(BUNDLE_BINARY, '');
  // No place: a new Studio on its Start Page (-n: never just bring an open one forward).
  if (spec.startPage) return `if test -x ${shQuote(studio)}; then ${open} -n -a ${shQuote(bundle)} && echo ${MARK}true; else echo ${MARK}false; fi`;
  if (!spec.file) return `${open} ${shQuote(protocolLaunch(spec))}`;
  return `if test -x ${shQuote(studio)}; then ${open} -n -a ${shQuote(bundle)} --args -task EditFile -localPlaceFile ${shQuote(checkLaunchFile(spec.file))} && echo ${MARK}true; else echo ${MARK}false; fi`;
}

/** @param {string} file */
export const macFileExists = (file) => `if test -f ${shQuote(file)}; then echo ${MARK}true; else echo ${MARK}false; fi`;

/**
 * SIGTERM, a few seconds of checks, then SIGKILL; with a test copy, delete
 * the file and Studio's lock beside it once the process is gone.
 * @param {number} pid @param {string|null} [file]
 */
export function macStop(pid, file = null) {
  const p = checkPid(pid);
  const remove = file && isTestCopyFile(file) ? `; rm -f ${shQuote(file)} ${shQuote(`${file}.lock`)}` : '';
  return `kill ${p} 2>/dev/null; i=0; while kill -0 ${p} 2>/dev/null && [ $i -lt ${POLLS} ]; do sleep ${STUDIO_HOST_STOP_POLL_MS / 1000}; i=$((i+1)); done; `
    + `if kill -0 ${p} 2>/dev/null; then kill -9 ${p}; sleep ${STUDIO_HOST_STOP_SETTLE_MS / 1000}; fi; if kill -0 ${p} 2>/dev/null; then echo ${MARK}false; else echo ${MARK}true${remove}; fi`;
}

/**
 * SIGTERM to several processes, a few seconds of checks, then SIGKILL to any left; true once all are gone.
 * @param {number[]} pids
 */
export function macStopAll(pids) {
  // The pids are written into the script, never kept in a variable: SSH runs it in the Mac's login shell, zsh, which
  // does not split an unquoted $var into words, so `kill $pp` with two pids killed nothing and the check said all gone.
  const list = pids.map(checkPid).join(' ');
  const anyAlive = `a=0; for p in ${list}; do kill -0 $p 2>/dev/null && a=1; done`;
  return `kill ${list} 2>/dev/null; i=0; while [ $i -lt ${POLLS} ]; do ${anyAlive}; [ $a = 0 ] && break; sleep ${STUDIO_HOST_STOP_POLL_MS / 1000}; i=$((i+1)); done; `
    + `k=0; for p in ${list}; do kill -0 $p 2>/dev/null && kill -9 $p && k=1; done; [ $k = 1 ] && sleep ${STUDIO_HOST_STOP_SETTLE_MS / 1000}; ${anyAlive}; if [ $a = 0 ]; then echo ${MARK}true; else echo ${MARK}false; fi`;
}

/** Studio's newest logs' login lines, as `LOG <name>`, `PLACE <path>` and the matching lines, newest log first. */
export const macSignInScan = () => `d="$HOME"/${LOGS_BELOW}; cd "$d" 2>/dev/null && ls -t | grep -E ${shQuote(STUDIO_HOST_SIGN_IN_LOG_NAME)} | head -${SIGN_IN_LOGS_TO_SCAN} | while IFS= read -r f; do `
  + `echo "LOG $f"; grep -m1 -o -E -- ${shQuote(STUDIO_HOST_SIGN_IN_PLACE_GREP)} "$f" | head -1 | sed 's/^/PLACE /'; grep -E ${shQuote(SIGN_IN_EVENTS)} "$f" | tail -${STUDIO_HOST_SIGN_IN_LINES} | cut -c1-${STUDIO_HOST_SIGN_IN_LINE_CHARS}; done; echo ${MARK}true`;

/**
 * The account Studio's newest logs name (the newest log with a match), and
 * that account's Assistant settings file: `LOG`, `USER`, then `FILE yes` and
 * the file, or `FILE no`. Reads only, and only the start of each log.
 */
export const macStudioAccount = () => `cd "$HOME"/${LOGS_BELOW} 2>/dev/null && for f in $(ls -t | grep -E ${shQuote(STUDIO_HOST_SIGN_IN_LOG_NAME)} | head -${SIGN_IN_LOGS_TO_SCAN}); do `
  + `u=$(head -c ${SIGN_IN_ACCOUNT_LOG_HEAD_BYTES} "$f" | grep -o -E ${shQuote(SIGN_IN_ACCOUNT_PATTERN)} | tail -1 | grep -o -E '[0-9]+' | tail -1); if [ -n "$u" ]; then echo "LOG $f"; echo "USER $u"; `
  + `p="$HOME"/${shQuote(SETTINGS_BELOW)}/"$u".json; if [ -f "$p" ]; then echo "FILE yes"; cat "$p"; echo; else echo "FILE no"; fi; break; fi; done; echo ${MARK}true`;

/**
 * An account's Assistant settings come in raw on stdin: the old file is
 * copied beside it first, then the new one replaces it in one move.
 * @param {string} userId
 */
/**
 * Studio's network delay in its settings file (launches.STUDIO_HOST_GLOBAL_SETTINGS_FILES): what it holds, and with
 * value (not null) set to it, the file replaced in one move. Answers {found, value}.
 * @param {number|null} value
 */
export const macReplicationLag = (value) => {
  const tag = `<double name="${STUDIO_HOST_REPLICATION_LAG_SETTING}">`;
  const notFound = `echo '${MARK}{"found":false}'; exit 0`;
  const write = value === null ? '' : `sed ${shQuote(`s|\\(${tag}\\)[^<]*\\(</double>\\)|\\1${lagLiteral(value)}\\2|`)} "$p" > "$p.part" && mv -f "$p.part" "$p" || exit 1; `;
  return `p="$HOME"/${shQuote(GLOBAL_SETTINGS_BELOW)}; [ -f "$p" ] || { ${notFound}; }; `
    + `v=$(sed -n ${shQuote(`s|.*${tag}\\([^<]*\\)</double>.*|\\1|p`)} "$p" | head -n 1); [ -n "$v" ] || { ${notFound}; }; `
    + `${write}printf '%s{"found":true,"value":"%s"}\\n' '${MARK}' "$v"`;
};

export const macAssistantSettingsWrite = (userId) => `d="$HOME"/${shQuote(SETTINGS_BELOW)} && mkdir -p "$d" && p="$d"/${checkUserId(userId)}.json && `
  + `{ [ ! -f "$p" ] || cp -p "$p" "$p"${shQuote(SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX)}; } && cat > "$p.part" && mv -f "$p.part" "$p" && echo ${MARK}true`;

/**
 * A test copy's bytes come in raw on stdin; copies older than a few days go first.
 * @param {string} name
 */
export const macPlaceWrite = (name) => `d="$HOME"/${shQuote(PLACES_BELOW)} && mkdir -p "$d" && find "$d" -type f -mtime +${TEST_COPIES_MACHINE_FOLDER_PURGE_DAYS} -delete 2>/dev/null; `
  + `p="$d"/${shQuote(checkPlaceName(name))} && cat > "$p.part" && mv -f "$p.part" "$p" && printf '%s{"path":"%s","size":%s}\\n' ${shQuote(MARK)} "$p" "$(wc -c < "$p" | tr -d ' ')"`;

/** @param {string[]} segments */
export const macCaptureRead = (segments) => `cat "$HOME"/${shQuote(CAPTURE_BELOW)}/${shQuote(segments.join('/'))}`;

// ------------------------------------------------------------ parsing

/**
 * `ps` output, Studio windows only (not StudioMCP, not the crash handler).
 * @param {string} stdout @returns {PlaceProcess[]}
 */
export function parseMacProcesses(stdout) {
  /** @type {PlaceProcess[]} */
  const out = [];
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const [, pid, elapsed, commandLine] = match;
    if (!STUDIO_BINARY.test(commandLine)) continue;
    // Only the arguments: the binary's own path is not a place file.
    const args = commandLine.replace(UP_TO_BINARY, '');
    out.push({ pid: Number(pid), age: parseElapsed(elapsed), session: null, title: null, commandLine, ...placeFromCommandLine(args) });
  }
  return out;
}

/**
 * The Studios a Studio started, from `ps -o pid=,ppid=,command=` output: every Studio process below it in the process
 * tree (a multi-client test's server, and the clients the server starts), deepest first. Other children (a crash
 * handler) are left alone, and so is anything below them.
 * @param {string} stdout @param {number} pid @returns {number[]}
 */
export function macPlayChildren(stdout, pid) {
  /** @type {Map<number, {pid: number, studio: boolean}[]>} */
  const byParent = new Map();
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const [, child, parent, command] = match;
    const kids = byParent.get(Number(parent)) ?? [];
    kids.push({ pid: Number(child), studio: STUDIO_BINARY.test(command) });
    byParent.set(Number(parent), kids);
  }
  /** @type {number[]} */
  const out = [];
  const seen = new Set([pid]);
  const walk = (/** @type {number} */ parent) => {
    for (const child of byParent.get(parent) ?? []) {
      if (seen.has(child.pid) || !child.studio) continue;
      seen.add(child.pid);
      walk(child.pid);
      out.push(child.pid);
    }
  };
  walk(pid);
  return out;
}

// ------------------------------------------------------------ the host

/**
 * @param {{machine: import('../backend.js').Machine, remote: boolean, run: Run, home?: string, files?: typeof fs.promises}} o
 *   home, files: this Mac's home folder and file system (local machines; tests pass temp ones)
 * @returns {PlaceHost & {readCapture: (relative: string|string[]) => Promise<Buffer>}}
 */
export function createMacHost({ machine, remote, run, home = os.homedir(), files = fs.promises }) {
  const cmd = commands(run);
  const ssh = remote ? sshVia(machine) : null;
  const [shell, shellFlag] = STUDIO_HOST_SH;
  /** @param {string} script @returns {[string, string[]]} */
  const shCall = (script) => (ssh ? ssh(script) : [shell, [shellFlag, script]]);
  /** @param {string} script */
  const sh = (script) => cmd.text(...shCall(script));
  /** @param {string} below */
  const local = (below) => path.join(home, ...below.split('/'));

  return {
    os: 'mac',
    remote,

    async listStudioProcesses() { return parseMacProcesses(await sh(STUDIO_HOST_MAC_PROCESS_LIST)); },

    async fileExists(file) { return saidTrue(await sh(macFileExists(file))); },

    async launch(spec, { background = true } = { background: true }) {
      const studio = macStudioBinary(machine, remote);
      const out = await sh(macLaunchScript(studio, spec, background));
      if ((spec.file || spec.startPage) && !saidTrue(out)) throw new Error(fill(STUDIO_HOST_MAC_NOT_INSTALLED_MESSAGE, { studio }));
      return { pid: null };
    },

    async stopStudio(pid, { file = null } = {}) {
      checkPid(pid);
      // STUDIO_CLOSE_ENDS_PLAY_CHILDREN: its test server and clients first; once it is gone they belong to no one.
      if (STUDIO_CLOSE_ENDS_PLAY_CHILDREN) {
        const children = await this.playChildren(pid).catch(() => []);
        if (children.length) await this.stopProcesses(children).catch(() => {});
      }
      if (!saidTrue(await sh(macStop(pid, file)))) throw new Error(`process ${pid} is still running after SIGKILL`);
    },

    async playChildren(pid) {
      const p = checkPid(pid);
      return macPlayChildren(await sh(STUDIO_HOST_MAC_PROCESS_TREE), p);
    },

    async stopProcesses(pids) {
      if (!pids.length) return;
      if (!saidTrue(await sh(macStopAll(pids)))) throw new Error(`processes ${pids.join(', ')} are still running after SIGKILL`);
    },

    async writePlace(name, bytes) {
      checkPlaceName(name);
      if (!ssh) {
        const dir = local(PLACES_BELOW);
        await files.mkdir(dir, { recursive: true });
        const file = path.join(dir, name);
        await files.writeFile(`${file}.part`, bytes);
        await files.rename(`${file}.part`, file);
        return { path: file };
      }
      const [command, args] = ssh(macPlaceWrite(name));
      return writtenPlace(await cmd.text(command, args, { input: bytes, timeoutMs: TEST_COPIES_DELIVER_TIMEOUT_MS, stallMs: TEST_COPIES_DELIVER_STALL_MS }), bytes);
    },

    async scanSignIn() { return sh(macSignInScan()); },

    async readStudioAccount() {
      if (ssh) return parseAccountScan(await sh(macStudioAccount()));
      return readLocalAccount({ files, logs: local(LOGS_BELOW), settings: local(SETTINGS_BELOW), logName: new RegExp(STUDIO_HOST_SIGN_IN_LOG_NAME) });
    },

    async writeAssistantSettings(userId, text) {
      if (!ssh) return writeLocalSettings({ files, folder: local(SETTINGS_BELOW), userId, text });
      const [command, args] = ssh(macAssistantSettingsWrite(userId));
      if (!saidTrue(await cmd.text(command, args, { input: Buffer.from(text, 'utf8') }))) throw new Error(`could not write ${SETTINGS_FOLDER_MAC}/${userId}.json on '${machine.id}'`);
    },

    // run_playtest's network option (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE).
    async replicationLag(value = null) {
      if (!ssh) return swapLocalReplicationLag({ files, file: local(GLOBAL_SETTINGS_BELOW), value });
      return parseLagSwap(await sh(macReplicationLag(value)));
    },

    async readCapture(relative) {
      const segments = captureSegments(relative);
      if (!ssh) return files.readFile(path.join(local(CAPTURE_BELOW), ...segments));
      const [command, args] = ssh(macCaptureRead(segments));
      return cmd.bytes(command, args, { timeoutMs: STUDIO_HOST_CAPTURE_READ_TIMEOUT_MS });
    },
  };
}

