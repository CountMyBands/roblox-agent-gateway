// @ts-check
// How the gateway reaches a machine's operating system, for what Studio MCP
// cannot do: list the Studio processes, check a place file exists, launch
// Studio on a place, end a Studio process, write a place file there and read
// Studio's sign-in log lines. One adapter per kind of machine (Windows or Mac,
// local or over SSH), all with the same PlaceHost interface, so open_place,
// test copies, close_studio and the sign-in watch never care which.
//
// The real adapters are not ported yet: each method throws NotYetPorted with
// the v2 file:line it must port from. Tests use the in-memory fake in
// placeHostFake.js. Nothing an agent typed may ever reach a shell as code:
// ids are integers and paths travel as base64 (PowerShell) or single-quoted
// literals (sh), as in v2.
// v2: lib/place-hosts.js (createPlaceHost, backendOs, isTestCopyFile).
import { STUDIO_LAUNCH_PLACE_FILE_RULES } from '../constants/launches.js';
import { TEST_COPIES_RECOGNISE_PATTERN, TEST_COPIES_RECOGNISE_RBXLX } from '../constants/testCopies.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../rules/decision.js').DecisionInit} DecisionInit
 * @typedef {import('./backend.js').Machine} Machine
 *
 * @typedef {object} PlaceProcess  one Studio process on a machine
 * @property {number} pid
 * @property {number|null} age        seconds it has run, when known
 * @property {number|null} [session]  Windows session id
 * @property {string|null} [title]    main window title (Windows)
 * @property {string} [commandLine]
 * @property {number|null} placeId    the published place its command line names
 * @property {number|null} [universeId]
 * @property {string|null} file       the place file its command line names
 *
 * @typedef {{placeId?: number, universeId?: number|null, file?: string}} PlaceSpec  a published place or a place file
 *
 * @typedef {object} PlaceHost
 * @property {'windows'|'mac'} os
 * @property {boolean} remote
 * @property {() => Promise<PlaceProcess[]>} listStudioProcesses
 * @property {(file: string) => Promise<boolean>} fileExists
 * @property {(spec: PlaceSpec, o: {background: boolean}) => Promise<{pid: number|null}>} launch
 *   starts Studio on the place; background: never take the front (Mac open -g)
 * @property {(pid: number, o?: {file?: string|null}) => Promise<void>} stopStudio
 *   ends the process and waits until it is gone; with a test-copy file, deletes it and its .lock too
 * @property {(name: string, bytes: Buffer) => Promise<{path: string}>} writePlace
 *   writes a place file into the machine's test-copy folder and answers its path there
 * @property {() => Promise<string>} scanSignIn
 *   Studio's newest logs' sign-in lines, as `LOG <name>` / `PLACE <path>` / matching lines (features/signIn/scan.js)
 *
 * @typedef {{host: PlaceHost, label: string}} Reach
 * @typedef {{problem: DecisionInit}} NoReach   why the machine can't be reached; record it with activity.decide
 */

/** A real adapter method that has not been ported from v2 yet. */
export class NotYetPorted extends Error {
  /** @param {string} what @param {string} from v2 file:line to port from */
  constructor(what, from) {
    super(`${what} is not yet ported to v3 (port from v2 ${from})`);
    this.name = 'NotYetPorted';
    this.from = from;
  }
}

// ------------------------------------------------------------ paths

/** @param {*} file */
export const isWindowsPath = (file) => /^[A-Za-z]:\\/.test(String(file ?? ''));
/** Windows paths compare case-insensitively with backslashes. @param {string} file */
export const normalizeFile = (file) => (isWindowsPath(file) ? file.replace(/\//g, '\\').toLowerCase() : file);
/** @param {*} file */
export const baseName = (file) => String(file ?? '').split(/[\\/]/).pop() ?? '';
/** Same file, whichever slashes or case. @param {*} a @param {*} b */
export const sameFile = (a, b) => Boolean(a) && Boolean(b) && String(a).replace(/\\/g, '/').toLowerCase() === String(b).replace(/\\/g, '/').toLowerCase();

const COPY = new RegExp(TEST_COPIES_RECOGNISE_PATTERN, 'i');
const COPY_XML = new RegExp(TEST_COPIES_RECOGNISE_PATTERN.replace(/\\\.rbxl\$$/, '\\.rbxlx$'), 'i');

/**
 * A test copy wherever it lives: a machine's places folder or the hub's
 * <data>/places/copies, named <project>-<yyyymmdd>-<hhmmss>.rbxl. Only these
 * may be closed by the sweeps and have their file deleted.
 * @param {*} file
 */
export function isTestCopyFile(file) {
  const f = String(file ?? '');
  return COPY.test(f) || (TEST_COPIES_RECOGNISE_RBXLX && COPY_XML.test(f));
}

/** Whether a name ends in a place file extension Studio opens. @param {*} file */
export const isPlaceFile = (file) => STUDIO_LAUNCH_PLACE_FILE_RULES.some((ext) => String(file ?? '').toLowerCase().endsWith(ext));

// ------------------------------------------------------------ which OS

/**
 * The OS a machine runs: the machines.os rule, else (auto) this PC's for a
 * local machine, else what its remote Studio MCP command gives away.
 * @param {Machine} machine @param {Registry} rules @param {boolean} remote
 * @returns {'windows'|'mac'|null}
 */
export function osOf(machine, rules, remote) {
  const set = rules.get('machines.os', { machine: machine.id });
  if (set === 'windows' || set === 'mac') return set;
  if (!remote) return process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : null;
  const command = String(machine.transport?.args?.at(-1) ?? '');
  if (/\.app\/|\/Applications\//.test(command)) return 'mac';
  if (/mcp\.bat|%LOCALAPPDATA%|\\Roblox/i.test(command)) return 'windows';
  return null;
}

// ------------------------------------------------------------ the real adapters (stubs)

/** Where each method lives in v2, per OS. */
const V2 = {
  windows: {
    listStudioProcesses: 'lib/place-hosts.js:411 (PS_LIST :126-130, parseWindowsProcesses :136-147, placeFromCommandLine :82-97)',
    fileExists: 'lib/place-hosts.js:413 (psFileExists :149-150)',
    launch: 'lib/place-hosts.js:414-442 (local: WMI Win32_Process Create :426-432, detached spawn :435-441; remote: psInteractiveLaunch scheduled task :157-176)',
    stopStudio: 'lib/place-hosts.js:399-410 (Stop-Process -Force, then delete a test copy and its .lock)',
    writePlace: 'lib/place-hosts.js:392-396 (local writeLocalPlace :299-305; remote psPlaceWrite :327-336 fed base64Lines :264-269 through execWithInput :216-255)',
    scanSignIn: 'lib/place-hosts.js:412 (psSignInScan :279-284)',
  },
  mac: {
    listStudioProcesses: 'lib/place-hosts.js:472 (ps -axww -o pid=,etime=,command=; parseMacProcesses :342-352, parseElapsed :71-76)',
    fileExists: 'lib/place-hosts.js:474',
    launch: 'lib/place-hosts.js:475-479 (macLaunchScript :112-116 open -g [-n -a <bundle> --args -task EditFile -localPlaceFile]; macStudioBinary :100-104)',
    stopStudio: 'lib/place-hosts.js:465-471 (SIGTERM, 12 x 0.25 s, then SIGKILL; delete a test copy and its .lock)',
    writePlace: 'lib/place-hosts.js:455-461 (local writeLocalPlace :299-305; remote cat > .part over ssh stdin, purge files older than 3 days)',
    scanSignIn: 'lib/place-hosts.js:473 (macSignInScan :277-278)',
  },
};

/**
 * The real adapter for a machine. Not ported yet: every method throws
 * NotYetPorted naming the v2 code to port.
 * @param {{machine: Machine, os: 'windows'|'mac', remote: boolean}} o
 * @returns {PlaceHost}
 */
export function createPlaceHost({ machine, os, remote }) {
  const where = `${os} ${remote ? 'over SSH' : 'local'} place host for '${machine.id}'`;
  const stub = (/** @type {keyof typeof V2.windows} */ name) => async () => { throw new NotYetPorted(`${where}: ${name}`, V2[os][name]); };
  return {
    os, remote,
    listStudioProcesses: stub('listStudioProcesses'),
    fileExists: stub('fileExists'),
    launch: stub('launch'),
    stopStudio: stub('stopStudio'),
    writePlace: stub('writePlace'),
    scanSignIn: stub('scanSignIn'),
  };
}

// ------------------------------------------------------------ choosing a machine's host

/**
 * Builds hostFor(machine, {launch}): the machine's PlaceHost and label, or
 * the Decision that says why it can't be reached. launch: true for
 * open_place, which also needs machines.allowOpenPlace on.
 * @param {{router: {backends: Map<string, *>, enabled: () => *[]}, rules: Registry, make?: (machine: string, backend: *) => PlaceHost|null}} o
 *   make: tests' and the integrator's way to supply hosts (the fake); null or absent = the real adapter
 * @returns {(machine: string, o?: {launch?: boolean}) => Reach|NoReach}
 */
export function placeHostResolver({ router, rules, make }) {
  /** @type {Map<string, PlaceHost>} */
  const made = new Map();
  return (machine, { launch = false } = {}) => {
    const backend = router.backends.get(machine);
    if (!backend || !backend.enabled) {
      const names = router.enabled().map((b) => `'${b.id}'`).join(', ') || 'none';
      return { problem: { rule: 'machines.enabled', machine, summary: `Machine '${machine}' is not enabled`, agentText: `Machine '${machine}' is not enabled in the gateway. Machines: ${names}.`, detail: { machine } } };
    }
    const label = backend.label;
    if (launch && rules.get('machines.allowOpenPlace', { machine }) === false) {
      return { problem: { rule: 'machines.allowOpenPlace', machine, summary: `Refused to open a place on '${machine}': opening places is turned off there`, detail: { machine, label } } };
    }
    let host = made.get(machine) ?? make?.(machine, backend) ?? null;
    if (!host) {
      const remote = Boolean(backend.remote);
      const os = osOf(backend.machine, rules, remote);
      if (!os) {
        return { problem: { rule: 'machines.os', machine, summary: `Can't tell which OS '${machine}' runs`, agentText: `the gateway cannot tell which OS machine '${machine}' runs; set its operating system in Settings.`, detail: { machine } } };
      }
      host = createPlaceHost({ machine: backend.machine, os, remote });
    }
    made.set(machine, host);
    return { host, label };
  };
}
