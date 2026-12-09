// @ts-check
// `rojo serve` on a machine other than the hub (the rebuild plan §5.5,
// RojoProject.hostMachineId): the same RojoProcesses projects.js uses for this
// PC, done with short sh commands over the machine's own SSH link through the
// injected process runner (machines/hosts/run.js; tests: a fake). Built for
// Macs (ROJO_REMOTE_HOST_OS).
//
// Every command starts with `: rojo-<what> ...;` (the shell's no-op), so a
// person reading the Activity log or a test's fake can tell them apart. Only
// numbers (pids, ports) and sh-quoted paths reach a command; no agent text.
//
//   read   a project file's text (base64), to name the project when it is added
//   start  cd to the project's folder, start `rojo serve` detached with its
//          output in ROJO_REMOTE_LOGS_FOLDER, answer its pid
//   check  one trip per polling pass: is the pid alive and Rojo, does the port
//          answer /api/rojo (its body, base64), the log's last line (base64)
//   isrojo / kill  as on this PC (ROJO_KILL_ONLY_REAL_ROJO is checked by projects.js)
import path from 'node:path';
import { MARK, extractResult, shQuote, sshVia } from '../../machines/hosts/common.js';
import { decodeMsgpack } from './adapters.js';
import {
  ROJO_REMOTE_APP_FOLDERS, ROJO_REMOTE_BUNDLED_ROJO, ROJO_REMOTE_CALL_TIMEOUT_MS, ROJO_REMOTE_COMMAND, ROJO_REMOTE_LOGS_FOLDER, ROJO_REMOTE_PATH,
} from '../../constants/rojo.js';
import { APP_ID, APP_PRODUCT_NAME } from '../../constants/app.js';

/**
 * @typedef {import('./adapters.js').RojoProcesses} RojoProcesses
 * @typedef {import('./adapters.js').ServerInfo} ServerInfo
 * @typedef {import('../../machines/hosts/common.js').Run} Run
 *
 * @typedef {object} RemoteExtras
 * @property {true} remote
 * @property {string} machine
 * @property {(pid: number|null, port: number, log: string) => Promise<{alive: boolean, server: ServerInfo|null, last: string|null}>} check  one trip: the pid, the port and the log's last line; throws when the machine can't be reached
 * @property {(file: string) => Promise<string|null>} read  a file's text there, null when there is none
 * @property {(folder: string) => Promise<void>} reveal  shows a folder in Finder there; throws when it is not there
 * @property {(project: {id: string}) => string} logOf  where a project's server log is there (for people)
 * @property {'windows'|'mac'|null} [os]  the host's OS, when it is not a Mac (a machine paired by code: deviceHost.js)
 * @property {(file: *) => string} [checkPath]  a path there, checked for its OS (default checkRemotePath: a Mac's)
 *
 * @typedef {RojoProcesses & RemoteExtras} RemoteProcesses
 */

const LOGS = ROJO_REMOTE_LOGS_FOLDER.replace(/^~\//, '');
/** The logs folder in sh: "$HOME"/'Library/Logs/...'. */
const LOGS_SH = `"$HOME"/${shQuote(LOGS)}`;
/** A sh line that prints `<MARK>{...}` with the given JSON fields (values are sh expressions inside double quotes). @param {Record<string, string>} fields */
const answer = (fields) => `printf '%s\\n' "${MARK}{${Object.entries(fields).map(([k, v]) => `\\"${k}\\":${v}`).join(',')}}"`;

/** A positive integer, or throw (pids and ports only ever reach a command as numbers). @param {*} n */
function int(n) {
  const v = Number(n);
  if (!Number.isSafeInteger(v) || v <= 0) throw new Error(`not a number the gateway sends: ${n}`);
  return v;
}

/** A POSIX path the gateway may quote into a command: absolute, no control characters. @param {*} file */
export function checkRemotePath(file) {
  const f = String(file ?? '');
  // eslint-disable-next-line no-control-regex
  if (!f.startsWith('/') || /[\u0000-\u001f]/.test(f)) throw new Error(`not an absolute path on the host: ${JSON.stringify(f)}`);
  return path.posix.normalize(f);
}

/** A Windows path with a drive letter ('C:\x' or 'C:/x'); never a share (\\server\x). */
const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;

/**
 * A path on a host of that OS the gateway may name there: absolute in its own style (a Mac's /…, a Windows PC's
 * drive-letter path, never a network share), no control characters. os null (not known): either style.
 * @param {*} file @param {'windows'|'mac'|null} [os]
 */
export function checkHostPath(file, os = 'mac') {
  const f = String(file ?? '');
  // eslint-disable-next-line no-control-regex
  const bad = /[\u0000-\u001f]/.test(f);
  if (!bad && (os === 'windows' || (os === null && WINDOWS_ABSOLUTE.test(f)))) {
    if (!WINDOWS_ABSOLUTE.test(f)) throw new Error(`not an absolute path on the host: ${JSON.stringify(f)}`);
    return path.win32.normalize(f);
  }
  return checkRemotePath(f);
}

/** The path functions of the host a path is on: Windows-style for a drive-letter path, else POSIX. @param {string} file */
export const hostPaths = (file) => (WINDOWS_ABSOLUTE.test(String(file ?? '')) ? path.win32 : path.posix);

/** A folder in sh: '~/x' as "$HOME"/'x', anything else quoted whole. @param {string} folder */
const shFolder = (folder) => (folder.startsWith('~/') ? `"$HOME"/${shQuote(folder.slice(2))}` : shQuote(folder));
const APP_BUNDLE = `${APP_PRODUCT_NAME}.app`;

/**
 * Sets R to the Rojo to run: ROJO_REMOTE_COMMAND when it is on PATH (a
 * project's Rokit pin wins), else the gateway app's own (ROJO_REMOTE_APP_FOLDERS,
 * then Spotlight by APP_ID), else ROJO_REMOTE_COMMAND so the log says
 * "command not found". Run after PATH is set. Exported for tests.
 */
export const pickRojo = [
  `R=${shQuote(ROJO_REMOTE_COMMAND)}`,
  `if ! command -v "$R" >/dev/null 2>&1; then a=$({ printf '%s\\n' ${ROJO_REMOTE_APP_FOLDERS.map((f) => `${shFolder(f)}/${shQuote(APP_BUNDLE)}`).join(' ')}; mdfind ${shQuote(`kMDItemCFBundleIdentifier == '${APP_ID}'`)} 2>/dev/null; } | while IFS= read -r b; do if [ -x "$b"/${shQuote(ROJO_REMOTE_BUNDLED_ROJO)} ]; then printf '%s' "$b"/${shQuote(ROJO_REMOTE_BUNDLED_ROJO)}; break; fi; done); if [ -n "$a" ]; then R="$a"; fi; fi`,
].join('; ');

/** The scripts, exported for tests and for people reading Activity. */
export const scripts = {
  /** @param {string} file */
  read: (file) => `: rojo-read; f=${shQuote(checkRemotePath(file))}; if [ -f "$f" ]; then ${answer({ b64: `\\"$(base64 < "$f" | tr -d '\\n')\\"` })}; else ${answer({ missing: 'true' })}; fi`,
  /** Shows a project's folder in Finder there (the Projects drawer's Open folder). @param {string} folder */
  reveal: (folder) => `: rojo-reveal; f=${shQuote(checkRemotePath(folder))}; if [ -d "$f" ] && open "$f"; then ${answer({ ok: 'true' })}; else ${answer({ ok: 'false' })}; fi`,
  /** @param {{folder: string, file: string, address: string, port: number, log: string}} o */
  start: ({ folder, file, address, port, log }) => [
    `: rojo-start port=${int(port)}`,
    `d=${LOGS_SH}`, 'mkdir -p "$d"',
    `if [ ! -f ${shQuote(checkRemotePath(file))} ]; then ${answer({ error: '\\"the project file is gone\\"' })}; exit 0; fi`,
    `cd ${shQuote(checkRemotePath(folder))} || exit 1`,
    `PATH="${ROJO_REMOTE_PATH}:$PATH"; export PATH`,
    pickRojo,
    `nohup "$R" serve ${shQuote(checkRemotePath(file))} --address ${shQuote(address)} --port ${int(port)} >> "$d"/${shQuote(log)} 2>&1 < /dev/null &`,
    answer({ pid: '$!' }),
  ].join('; '),
  /** @param {{pid: number|null, port: number, log: string}} o */
  check: ({ pid, port, log }) => [
    `: rojo-check pid=${pid ? int(pid) : 0} port=${int(port)}`,
    `d=${LOGS_SH}`,
    pid ? `c=$(ps -p ${int(pid)} -o comm= 2>/dev/null | tr -d '\\n"\\\\')` : 'c=',
    `b=$(curl -s -f -m 2 http://127.0.0.1:${int(port)}/api/rojo 2>/dev/null | base64 | tr -d '\\n')`, // not-a-rule: curl's own seconds for one loopback answer
    // The log's last line as base64, like the body: an ANSI colour code or other control character can't break the JSON answer.
    `l=$(tail -n 1 "$d"/${shQuote(log)} 2>/dev/null | cut -c1-300 | base64 | tr -d '\\n')`, // not-a-rule: a log line's width
    answer({ comm: '\\"$c\\"', body: '\\"$b\\"', last: '\\"$l\\"' }),
  ].join('; '),
  /** @param {number} pid */
  isRojo: (pid) => `: rojo-isrojo pid=${int(pid)}; c=$(ps -p ${int(pid)} -o comm= 2>/dev/null | tr -d '\\n"\\\\'); ${answer({ comm: '\\"$c\\"' })}`,
  /** @param {number} pid */
  kill: (pid) => `: rojo-kill pid=${int(pid)}; pkill -TERM -P ${int(pid)} 2>/dev/null; kill -TERM ${int(pid)} 2>/dev/null; ${answer({ ok: 'true' })}`,
};

/** `ps -o comm=` names Rojo (or a shim named rojo), as isRojoProcess on this PC. @param {*} comm */
const isRojoName = (comm) => /(^|\/)rojo(-[0-9a-f]+)?$/.test(String(comm ?? '').trim());

/** A server's /api/rojo answer, base64: MessagePack (Rojo 7.7) or JSON; {} when it answered but can't be read; null when it did not. @param {string} b64 */
function serverInfo(b64) {
  if (!b64) return null;
  const body = Buffer.from(b64, 'base64');
  if (!body.length) return null;
  try { return body[0] === 0x7b ? JSON.parse(body.toString('utf8')) : decodeMsgpack(body); } catch { return {}; } // not-a-rule: '{' starts a JSON answer
}

/**
 * The processes of one remote host.
 * @param {{machine: import('../../machines/backend.js').Machine, run: Run}} o
 * @returns {RemoteProcesses}
 */
export function createRemoteProcesses({ machine, run }) {
  const via = sshVia(machine);
  /** pid → alive, from the last check (alive() is asked synchronously). @type {Map<number, boolean>} */
  const known = new Map();

  /** Runs one script there and reads its answer; throws with ssh's own words when it can't. @param {string} script */
  async function call(script) {
    const [command, args] = via(script);
    const r = await run(command, args, { timeoutMs: ROJO_REMOTE_CALL_TIMEOUT_MS });
    const stdout = String(r.stdout ?? '');
    if (!stdout.includes(MARK)) {
      throw new Error(`could not reach '${machine.id}': ${r.problem ?? (String(r.stderr || '').trim().split(/\r?\n/).pop() || `exit code ${r.code}`)}`);
    }
    return extractResult(stdout);
  }

  const logOf = (/** @type {{id: string}} */ project) => `${project.id}.log`;

  /** @param {number|null} pid @param {number} port @param {string} log the server log's file name there */
  async function check(pid, port, log) {
    const out = await call(scripts.check({ pid, port, log }));
    const alive = Boolean(pid) && Boolean(out.comm);
    if (pid) known.set(pid, alive);
    const last = Buffer.from(String(out.last ?? ''), 'base64').toString('utf8').replace(/\s+$/, '');
    return { alive, server: serverInfo(String(out.body ?? '')), last: last || null };
  }

  return {
    remote: true,
    machine: machine.id,
    logOf: (project) => `${ROJO_REMOTE_LOGS_FOLDER}/${logOf(project)}`,
    spawn({ args, cwd, logPath }) {
      // args: ['serve', file, '--address', address, '--port', port] (projects.js launch)
      const file = args[1];
      const address = args[args.indexOf('--address') + 1];
      const port = Number(args[args.indexOf('--port') + 1]);
      /** @type {((e: Error) => void)[]} */
      const handlers = [];
      const started = (async () => {
        const out = await call(scripts.start({ folder: cwd, file, address, port, log: path.basename(logPath) }));
        if (out.error) throw new Error(`${out.error} on '${machine.id}'`);
        const pid = int(out.pid);
        known.set(pid, true);
        return pid;
      })();
      started.catch((e) => { for (const fn of handlers) fn(e); });
      return { pid: null, started, onError: (fn) => { handlers.push(fn); } };
    },
    // Unknown until the next check: a pid the gateway started counts as alive, so it is never started twice.
    alive: (pid) => Boolean(pid) && (known.get(/** @type {number} */ (pid)) ?? true),
    async isRojo(pid) {
      if (!pid) return false;
      const out = await call(scripts.isRojo(pid));
      const rojo = isRojoName(out.comm);
      known.set(pid, Boolean(out.comm));
      return rojo;
    },
    async kill(pid) {
      await call(scripts.kill(pid));
      known.set(pid, false);
    },
    async probe(port) {
      return (await check(null, port, 'none.log')).server;
    },
    check: (pid, port, log) => check(pid, port, log),
    async read(file) {
      const out = await call(scripts.read(file));
      return out.missing ? null : Buffer.from(String(out.b64 ?? ''), 'base64').toString('utf8');
    },
    async reveal(folder) {
      const out = await call(scripts.reveal(folder));
      if (!out.ok) throw new Error(`the folder ${folder} is not there`);
    },
  };
}
