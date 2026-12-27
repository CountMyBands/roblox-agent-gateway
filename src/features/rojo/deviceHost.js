// @ts-check
// `rojo serve` on a machine paired by code (the rebuild plan §5.5, RojoProject.hostMachineId): the
// RemoteProcesses remote.js describes, done by that machine's gateway app over the device link
// (machines/deviceLink.js call). The app answers structured rojo.* methods (devices/rojoHost.js) on its own machine,
// a Windows PC or a Mac, with the hub's own local code: it never runs a command the hub sends. The hub reaches the
// served project through the link's L tunnel (links.js, tunnel.js createAppTunnel).
//
//   rojo.read     a project file's text (to name the project), or a git HEAD (the Projects drawer's branch)
//   rojo.start    `rojo serve` of an existing .project.json(c) there, on ROJO_SERVE_ADDRESS only, at the hub's port
//   rojo.check    one trip per polling pass: is the pid alive, does the port answer /api/rojo, the log's last line
//   rojo.isRojo / rojo.kill   a pid there; the app stops only real Rojo (ROJO_KILL_ONLY_REAL_ROJO)
//   rojo.reveal   shows a project's folder in that machine's file browser
// And the "Host a Rojo project here" picker there (picker.js, Host kind 'device'):
//   rojo.picker.detect / rojo.picker.list / rojo.picker.clone
import path from 'node:path';
import { checkHostPath } from './remote.js';
import { ROJO_REMOTE_CALL_TIMEOUT_MS } from '../../constants/rojo.js';

/** The methods an app must offer to host Rojo projects there. */
export const ROJO_HOST_METHODS = Object.freeze(['rojo.read', 'rojo.start', 'rojo.check', 'rojo.isRojo', 'rojo.kill', 'rojo.reveal']);
/** The methods an app must offer for the "Host a Rojo project here" picker there. */
export const ROJO_PICKER_METHODS = Object.freeze(['rojo.picker.detect', 'rojo.picker.list', 'rojo.picker.clone']);

/** What the hub says when the app there lacks them. @param {string} machine */
export const appTooOld = (machine) => `The app on '${machine}' is too old to host Rojo projects: update it there.`;

/**
 * @typedef {import('./remote.js').RemoteProcesses} RemoteProcesses
 * @typedef {(method: string, params?: *, o?: {timeoutMs?: number}) => Promise<*>} AppCall  one request to the machine's app
 */

/** A positive integer, or throw (pids and ports cross as numbers only). @param {*} n */
function int(n) {
  const v = Number(n);
  if (!Number.isSafeInteger(v) || v <= 0) throw new Error(`not a number the gateway sends: ${n}`);
  return v;
}

/**
 * The processes of one machine paired by code, through its app.
 * @param {{machine: {id: string}, call: AppCall, os?: 'windows'|'mac'|null}} o
 *   call: the device link's call for that machine; os: its OS (machines.os, else what its app said), for its paths
 * @returns {RemoteProcesses}
 */
export function createDeviceRojoProcesses({ machine, call, os = null }) {
  /** pid → alive, from the last answer (alive() is asked synchronously). @type {Map<number, boolean>} */
  const known = new Map();
  /** The app's Rojo logs folder there, as it last said. @type {string|null} */
  let logDir = null;
  /** @param {string} method @param {*} params */
  const ask = async (method, params) => {
    const out = await call(method, params, { timeoutMs: ROJO_REMOTE_CALL_TIMEOUT_MS });
    if (typeof out?.logDir === 'string' && out.logDir) logDir = out.logDir;
    return out ?? {};
  };
  const checkPath = (/** @type {*} */ file) => checkHostPath(file, os);

  /** @param {number|null} pid @param {number} port @param {string} log the server log's file name there ('' none) @param {string} [file] */
  async function check(pid, port, log, file) {
    const out = await ask('rojo.check', { pid: pid ? int(pid) : null, port: int(port), log: log || null, ...(file ? { file: checkPath(file) } : {}) });
    const alive = Boolean(pid) && out.alive === true;
    if (pid) known.set(pid, alive);
    const server = out.server && typeof out.server === 'object' ? out.server : null;
    const last = typeof out.last === 'string' && out.last.trim() ? out.last.replace(/\s+$/, '') : null;
    return { alive, server, last, placeIds: out.placeIds };
  }

  return {
    remote: true,
    machine: machine.id,
    os,
    checkPath,
    // Where the app keeps a project's server log there; unknown until the app first says its folder.
    logOf: (project) => (logDir ? `${logDir}${(os === 'windows' ? path.win32 : path.posix).sep}${project.id}.log` : ''),
    spawn({ args, logPath }) {
      // args: ['serve', file, '--address', address, '--port', port] (projects.js launch); the app works out the folder.
      const address = args[args.indexOf('--address') + 1];
      /** @type {((e: Error) => void)[]} */
      const handlers = [];
      const started = (async () => {
        // Checked in here, so a bad path fails this start (with its backoff), never the polling pass.
        const file = checkPath(args[1]);
        const port = int(args[args.indexOf('--port') + 1]);
        const out = await ask('rojo.start', { file, address, port, log: path.basename(logPath) });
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
      const out = await ask('rojo.isRojo', { pid: int(pid) });
      known.set(pid, out.alive === true);
      return out.rojo === true;
    },
    async kill(pid) {
      await ask('rojo.kill', { pid: int(pid) });
      known.set(pid, false);
    },
    async probe(port) {
      return (await check(null, port, '')).server;
    },
    check,
    async read(file) {
      const out = await ask('rojo.read', { file: checkPath(file) });
      return out.missing ? null : String(out.text ?? '');
    },
    async reveal(folder) {
      const out = await ask('rojo.reveal', { folder: checkPath(folder) });
      if (!out.ok) throw new Error(`the folder ${folder} is not there`);
    },
  };
}
