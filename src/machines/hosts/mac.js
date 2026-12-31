// @ts-check
// A Mac's OS side, on this Mac (another Mac runs the same code in its own
// gateway app): sh one-liners. Every agent-given value is a single-quoted
// literal, every id an integer.
//
//   - A published place opens with `open -g roblox-studio:...`.
//   - A file cannot go through `open`: that hands it to Studio's
//     protocol-handler stub, which relaunches Studio with
//     `-protocolString file://...` - launch intent None, a start page, and an
//     exit after 120 s (seen on Studio 0.741). So the Studio app is opened
//     with `-task EditFile -localPlaceFile`, which shows its window in the
//     logged-in session.
//   - `open -g` asks macOS to leave the current app in front. Test copies
//     also suppress Qt's own activation requests (see macLaunchScript). -n starts a
//     new Studio even when one is open, which otherwise only comes forward and
//     drops the arguments. LaunchServices starts it, so it outlives the shell.
//   - Studio on a Mac ignores SIGTERM, so after a few seconds it gets SIGKILL.
//     macOS can take seconds to clear a killed Studio away; until then
//     `kill -0` still finds it, so ps says whether it is ending (ENDED).
// v2: lib/place-hosts.js:99-116, 277-278, 338-352, 446-480.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fill } from '../../core/text.js';
import { RECORDINGS_CAPTURE_FOLDER_MAC } from '../../constants/capture.js';
import {
  STUDIO_CLOSE_ENDS_PLAY_CHILDREN, STUDIO_CLOSE_MAC_KILL_GRACE_MS, STUDIO_HOST_GLOBAL_SETTINGS_FILES, STUDIO_HOST_LOG_OPEN_PLACE_PATTERN,
  STUDIO_HOST_LOG_OPEN_PLACE_START, STUDIO_HOST_MAC_NOT_INSTALLED_MESSAGE,
  STUDIO_HOST_MAC_PROCESS_LIST, STUDIO_HOST_MAC_PROCESS_TREE,
  STUDIO_HOST_MAC_STUDIO_MCP, STUDIO_HOST_SH, STUDIO_HOST_SIGN_IN_LINE_CHARS, STUDIO_HOST_SIGN_IN_LINES, STUDIO_HOST_SIGN_IN_LOG_NAME,
  STUDIO_HOST_SIGN_IN_PLACE_GREP, STUDIO_HOST_STOP_POLL_MS, STUDIO_HOST_STOP_SETTLE_MS, STUDIO_PATHS_MAC_STUDIO, STUDIO_PROCESS_NAMES,
} from '../../constants/launches.js';
import { SIGN_IN_ASSISTANT_SETTINGS_FOLDERS, SIGN_IN_LOG_FOLDERS, SIGN_IN_LOGS_TO_SCAN } from '../../constants/signIn.js';
import { TEST_COPIES_MACHINE_FOLDER_MAC } from '../../constants/testCopies.js';
import {
  MARK, below, captureSegments, checkLaunchFile, checkPid, checkPlaceName, commands, parseElapsed, placeFromCommandLine,
  protocolLaunch, readLocalAccount, readLocalTokenRenewal, saidTrue, shQuote, swapLocalReplicationLag, writeLocalSettings,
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
 * @param {import('../backend.js').Machine} machine
 */
export function macStudioBinary(machine) {
  const command = String(machine.transport?.command ?? '');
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
  // Studio unhides itself with -j. Keep the window drawable and ask Qt's
  // Cocoa plugin to skip foreground promotion at startup and on raise().
  // open --env applies only to this new instance, never the user's Studio.
  const qt = background && isTestCopyFile(spec.file)
    ? ' --env QT_MAC_DISABLE_FOREGROUND_APPLICATION_TRANSFORM=1 --env QT_MAC_SET_RAISE_PROCESS=0'
    : '';
  return `if test -x ${shQuote(studio)}; then ${open}${qt} -n -a ${shQuote(bundle)} --args -task EditFile -localPlaceFile ${shQuote(checkLaunchFile(spec.file))} && echo ${MARK}true; else echo ${MARK}false; fi`;
}

/** @param {string} file */
export const macFileExists = (file) => `if test -f ${shQuote(file)}; then echo ${MARK}true; else echo ${MARK}false; fi`;

/**
 * Whether process $1 has ended: gone, or macOS is already ending it (ps state E, "trying to exit", or Z, a zombie),
 * where it runs no more code. `kill -0` alone finds those two as well.
 */
const ENDED = "ended() { kill -0 $1 2>/dev/null || return 0; case $(ps -o stat= -p $1 2>/dev/null) in Z*|*E*) return 0;; esac; return 1; }; ";

/** The states ps gave for processes that outlived SIGKILL (the stop scripts' STATE line), for the error. @param {string} out */
const statesSaid = (out) => /^STATE (.*\S)\s*$/m.exec(String(out ?? ''))?.[1] ?? 'unknown';
/** What a stop that left something says. @param {string} what "process 1", "processes 1, 2" @param {string} out the script's output */
const notEnded = (what, out) => `${what} got SIGKILL, but macOS had not ended it ${STUDIO_HOST_STOP_SETTLE_MS / 1000} s later (ps state: ${statesSaid(out)}). It may still end by itself: look again before you close it a second time`;

/**
 * SIGTERM, a few seconds of checks, then SIGKILL; with a test copy, delete
 * the file and Studio's lock beside it once the process has ended.
 * @param {number} pid @param {string|null} [file]
 */
export function macStop(pid, file = null) {
  const p = checkPid(pid);
  const remove = file && isTestCopyFile(file) ? `; rm -f ${shQuote(file)} ${shQuote(`${file}.lock`)}` : '';
  return `${ENDED}kill ${p} 2>/dev/null; i=0; while kill -0 ${p} 2>/dev/null && [ $i -lt ${POLLS} ]; do sleep ${STUDIO_HOST_STOP_POLL_MS / 1000}; i=$((i+1)); done; `
    + `if kill -0 ${p} 2>/dev/null; then kill -9 ${p}; sleep ${STUDIO_HOST_STOP_SETTLE_MS / 1000}; fi; if ended ${p}; then echo ${MARK}true${remove}; else echo STATE $(ps -o stat= -p ${p}); echo ${MARK}false; fi`;
}

/**
 * SIGTERM to several processes, a few seconds of checks, then SIGKILL to any left; true once all have ended.
 * @param {number[]} pids
 */
export function macStopAll(pids) {
  // The pids are written into the script, never kept in a variable: a Mac's login shell, zsh, does not split an
  // unquoted $var into words, so `kill $pp` with two pids killed nothing and the check said all gone.
  const list = pids.map(checkPid).join(' ');
  const anyAlive = `a=0; for p in ${list}; do kill -0 $p 2>/dev/null && a=1; done`;
  return `${ENDED}kill ${list} 2>/dev/null; i=0; while [ $i -lt ${POLLS} ]; do ${anyAlive}; [ $a = 0 ] && break; sleep ${STUDIO_HOST_STOP_POLL_MS / 1000}; i=$((i+1)); done; `
    + `k=0; for p in ${list}; do kill -0 $p 2>/dev/null && kill -9 $p && k=1; done; [ $k = 1 ] && sleep ${STUDIO_HOST_STOP_SETTLE_MS / 1000}; `
    + `a=0; for p in ${list}; do ended $p || a=1; done; if [ $a = 0 ]; then echo ${MARK}true; else echo STATE $(for p in ${list}; do ps -o stat= -p $p; done); echo ${MARK}false; fi`;
}

/** Studio's newest logs' login lines, as `LOG <name>`, `PLACE <path>` and the matching lines, newest log first. */
export const macSignInScan = () => `d="$HOME"/${LOGS_BELOW}; cd "$d" 2>/dev/null && ls -t | grep -E ${shQuote(STUDIO_HOST_SIGN_IN_LOG_NAME)} | head -${SIGN_IN_LOGS_TO_SCAN} | while IFS= read -r f; do `
  + `echo "LOG $f"; grep -m1 -o -E -- ${shQuote(STUDIO_HOST_SIGN_IN_PLACE_GREP)} "$f" | head -1 | sed 's/^/PLACE /'; grep -E ${shQuote(SIGN_IN_EVENTS)} "$f" | tail -${STUDIO_HOST_SIGN_IN_LINES} | cut -c1-${STUDIO_HOST_SIGN_IN_LINE_CHARS}; done; echo ${MARK}true`;

/**
 * The log each Studio process holds open, and the last place that log says opened: `PID <pid> <log>`, then `OPEN <line>`
 * when one was. A process with no such log, or more than one, is left out: nothing is known of it. Only reads.
 * The pids are written into the script (macStopAll says why).
 * @param {number[]} pids
 */
export const macStudioLogPlaces = (pids) => `for p in ${pids.map(checkPid).join(' ')}; do `
  + `l=$(lsof -nP -p $p -Fn 2>/dev/null | sed -n 's/^n//p' | grep -E ${shQuote(STUDIO_HOST_SIGN_IN_LOG_NAME)} | sort -u); `
  + `if [ -f "$l" ] && [ -r "$l" ]; then echo "PID $p $(basename "$l")"; grep -F ${shQuote(STUDIO_HOST_LOG_OPEN_PLACE_START)} "$l" | tail -1 | sed 's/^/OPEN /'; fi; done; echo ${MARK}true`;

// ------------------------------------------------------------ parsing

/**
 * macStudioLogPlaces's answer. noPlace: its log never opened a place, not even a new one, which it names with nothing.
 * @param {string} stdout @returns {import('../placeHost.js').LogPlace[]}
 */
export function parseMacLogPlaces(stdout) {
  /** @type {import('../placeHost.js').LogPlace[]} */
  const out = [];
  if (!saidTrue(stdout)) return out;
  for (const line of String(stdout).split(/\r?\n/)) {
    const head = /^PID (\d+) (.+)$/.exec(line);
    if (head) { out.push({ pid: Number(head[1]), log: head[2].trim(), placeId: null, file: null, noPlace: true }); continue; }
    const last = out.at(-1);
    if (!last || !line.startsWith('OPEN ')) continue;
    last.noPlace = false;
    const place = new RegExp(STUDIO_HOST_LOG_OPEN_PLACE_PATTERN).exec(line)?.[1].trim() ?? '';
    const id = /^\d+$/.test(place) ? Number(place) : null;
    last.placeId = id && Number.isSafeInteger(id) ? id : null;
    last.file = place && !id ? place : null;
  }
  return out;
}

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
 * @param {{machine: import('../backend.js').Machine, run: Run, home?: string, files?: typeof fs.promises}} o
 *   home, files: this Mac's home folder and file system (tests pass temp ones)
 * @returns {PlaceHost & {readCapture: (relative: string|string[]) => Promise<Buffer>}}
 */
export function createMacHost({ machine, run, home = os.homedir(), files = fs.promises }) {
  const cmd = commands(run);
  const [shell, shellFlag] = STUDIO_HOST_SH;
  /** @param {string} script */
  const sh = (script) => cmd.text(shell, [shellFlag, script]);
  /** @param {string} below */
  const local = (below) => path.join(home, ...below.split('/'));

  return {
    os: 'mac',
    remote: false,

    async listStudioProcesses() { return parseMacProcesses(await sh(STUDIO_HOST_MAC_PROCESS_LIST)); },

    async studioLogPlaces() {
      const pids = (await this.listStudioProcesses()).map((p) => p.pid);
      return pids.length ? parseMacLogPlaces(await sh(macStudioLogPlaces(pids))) : [];
    },

    async fileExists(file) { return saidTrue(await sh(macFileExists(file))); },

    async launch(spec, { background = true } = { background: true }) {
      const studio = macStudioBinary(machine);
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
      const out = await sh(macStop(pid, file));
      if (!saidTrue(out)) throw new Error(notEnded(`process ${pid}`, out));
    },

    async playChildren(pid) {
      const p = checkPid(pid);
      return macPlayChildren(await sh(STUDIO_HOST_MAC_PROCESS_TREE), p);
    },

    async stopProcesses(pids) {
      if (!pids.length) return;
      const out = await sh(macStopAll(pids));
      if (!saidTrue(out)) throw new Error(notEnded(`processes ${pids.join(', ')}`, out));
    },

    async writePlace(name, place) {
      checkPlaceName(name);
      const dir = local(PLACES_BELOW);
      await files.mkdir(dir, { recursive: true });
      const file = path.join(dir, name);
      if (Buffer.isBuffer(place)) await files.writeFile(`${file}.part`, place);
      else await files.copyFile(place.file, `${file}.part`);
      await files.rename(`${file}.part`, file);
      return { path: file };
    },

    async scanSignIn() { return sh(macSignInScan()); },

    async readStudioAccount() {
      return readLocalAccount({ files, logs: local(LOGS_BELOW), settings: local(SETTINGS_BELOW), logName: new RegExp(STUDIO_HOST_SIGN_IN_LOG_NAME) });
    },

    // playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN: when Studio here last renewed its sign-in token.
    async tokenRenewedAt() {
      return readLocalTokenRenewal({ files, logs: local(LOGS_BELOW), logName: new RegExp(STUDIO_HOST_SIGN_IN_LOG_NAME) });
    },

    async writeAssistantSettings(userId, text) {
      return writeLocalSettings({ files, folder: local(SETTINGS_BELOW), userId, text });
    },

    // run_playtest's network option (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE).
    async replicationLag(value = null) {
      return swapLocalReplicationLag({ files, file: local(GLOBAL_SETTINGS_BELOW), value });
    },

    async readCapture(relative) {
      return files.readFile(path.join(local(CAPTURE_BELOW), ...captureSegments(relative)));
    },
  };
}

