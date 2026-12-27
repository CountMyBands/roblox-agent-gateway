// @ts-check
// `rojo serve` on a machine other than the hub (the rebuild plan §5.5,
// RojoProject.hostMachineId): what a remote host's processes look like
// (RemoteProcesses, made through its app by deviceHost.js), and the path
// checks every path named on a host goes through.
import path from 'node:path';

/**
 * @typedef {import('./adapters.js').RojoProcesses} RojoProcesses
 * @typedef {import('./adapters.js').ServerInfo} ServerInfo
 *
 * @typedef {object} RemoteExtras
 * @property {true} remote
 * @property {string} machine
 * @property {(pid: number|null, port: number, log: string, file?: string) => Promise<{alive: boolean, server: ServerInfo|null, last: string|null, placeIds?: number[]|null}>} check  one trip: the pid, port, log and project places; throws when the machine can't be reached
 * @property {(file: string) => Promise<string|null>} read  a file's text there, null when there is none
 * @property {(folder: string) => Promise<void>} reveal  shows a folder in its file browser there; throws when it is not there
 * @property {(project: {id: string}) => string} logOf  where a project's server log is there (for people)
 * @property {'windows'|'mac'|null} [os]  the host's OS (deviceHost.js)
 * @property {(file: *) => string} [checkPath]  a path there, checked for its OS (default checkRemotePath: a Mac's)
 *
 * @typedef {RojoProcesses & RemoteExtras} RemoteProcesses
 */

/** A POSIX path the gateway may name on a host: absolute, no control characters. @param {*} file */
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
