// @ts-check
// How the gateway reaches a machine's operating system, for what Studio MCP
// cannot do: list the Studio processes, check a place file exists, launch
// Studio on a place, end a Studio process, write a place file there and read
// Studio's sign-in log lines and capture files. One adapter per kind of
// machine (Windows or Mac, this PC or through its app), all with the same PlaceHost
// interface, so open_place, test copies, close_studio and the sign-in watch
// never care which.
//
// The real adapters live in hosts/ (windows.js, mac.js). They start
// processes only through an injected runner, `run` (hosts/run.js is the real
// one): without one, every method throws NotYetPorted, so nothing that forgot
// to wire a runner (tests above all) can reach a real machine. Tests use the
// in-memory fake in placeHostFake.js or a fake runner. A machine paired by
// code gets its host from its app instead (machines/deviceLink.js placeHost()).
// Nothing an agent typed may ever reach a shell as code: ids are integers and
// paths travel as base64 (PowerShell) or single-quoted literals (sh), as in v2. The gateway shares
// one short-lived Studio process list per machine across all its hosts
// (createProcessListCache, STUDIO_PROCESS_LIST_CACHE_MS).
// v2: lib/place-hosts.js (createPlaceHost, backendOs, isTestCopyFile).
import { STUDIO_CLOSE_MATCH_BY_LOG, STUDIO_LAUNCH_PLACE_FILE_RULES, STUDIO_PROCESS_LIST_CACHE_MS } from '../constants/launches.js';
import { TEST_COPIES_RECOGNISE_PATTERN } from '../constants/testCopies.js';
import { createWindowsHost } from './hosts/windows.js';
import { createMacHost } from './hosts/mac.js';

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
 * @property {number} [mem]           bytes of memory it holds, page file included (Windows)
 * @property {number} [memFree]       bytes the whole machine can still give out (Windows)
 * @property {number|null} placeId    the published place its command line names
 * @property {number|null} [universeId]
 * @property {string|null} file       the place file its command line names
 *
 * @typedef {{placeId?: number, universeId?: number|null, file?: string, startPage?: boolean}} PlaceSpec  a published place, a place
 *   file, or startPage: Studio with no place (its Start Page; a Restart whose place the gateway can't know)
 *
 * @typedef {object} PlaceHost
 * @property {'windows'|'mac'} os
 * @property {boolean} remote
 * @property {(o?: {fresh?: boolean}) => Promise<PlaceProcess[]>} listStudioProcesses
 *   fresh: a new listing, never the machine's shared one (createProcessListCache); the adapters themselves always list anew
 * @property {(file: string) => Promise<boolean>} fileExists
 * @property {(spec: PlaceSpec, o: {background: boolean}) => Promise<{pid: number|null}>} launch
 *   starts Studio on the place; background: never take the front (Mac open -g)
 * @property {(pid: number, o?: {file?: string|null}) => Promise<void>} stopStudio
 *   ends the process and waits until it is gone; with a test-copy file, deletes it and its .lock too. The Studios it
 *   started (a multi-client test's server and clients) end first (STUDIO_CLOSE_ENDS_PLAY_CHILDREN), on a Mac or Windows PC
 * @property {(pid: number) => Promise<number[]>} [playChildren]
 *   the Studio processes a Studio started (a multi-client test's server and its clients), deepest first (Mac, Windows)
 * @property {(pids: number[]) => Promise<void>} [stopProcesses]
 *   ends those processes and waits until they are gone (Mac, Windows)
 * @property {(name: string, place: Buffer|{file: string}, o?: {keepAs?: string|null}) => Promise<{path: string, reused?: boolean}>} writePlace
 *   writes a place file into the machine's test-copy folder and answers its path there; {file}: from that file on the
 *   hub, never read into memory whole (several copies of a big place at once froze the gateway). keepAs: its sha256: the
 *   machine keeps it (TEST_COPIES_KEPT_PLACES_SUBDIR), and one that has it makes the copy itself (reused)
 * @property {(name: string, sha256: string) => Promise<{path: string}|null>} [reusePlace]
 *   a new copy of a place file the machine kept, null when it has none with this content
 * @property {() => Promise<string>} scanSignIn
 *   Studio's newest logs' sign-in lines, as `LOG <name>` / `PLACE <path>` / matching lines (features/signIn/scan.js)
 * @property {() => Promise<import('./hosts/common.js').StudioAccount|null>} [readStudioAccount]
 *   the Roblox account the newest Studio log names and its AssistantSettings file (null: not readable on this machine)
 * @property {(userId: string, text: string) => Promise<void>} [writeAssistantSettings]
 *   replaces that account's AssistantSettings file, the old one kept beside it (SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX)
 * @property {(relative: string|string[]) => Promise<Buffer>} [readCapture]
 *   one file below Studio's tmp-capture-storage folder there, by its plain path segments (recordings)
 * @property {() => Promise<LogPlace[]>} [studioLogPlaces]
 *   per Studio process, the place its own log last opened (STUDIO_CLOSE_MATCH_BY_LOG)
 * @property {(value?: number|null) => Promise<import('./hosts/common.js').LagSwap>} [replicationLag]
 *   Studio's network delay in the machine's settings file: what it holds, and with value set to it (run_playtest network)
 * @property {() => Promise<string|null>} [tokenRenewedAt]
 *   when Studio there last renewed its sign-in token, from its logs (ISO time, null: none lately;
 *   playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_TOKEN_TURN)
 *
 * @typedef {{pid: number, log: string|null, placeId: number|null, file: string|null, noPlace?: boolean}} LogPlace  noPlace: its log never opened one (Mac)
 *
 * @typedef {import('./hosts/common.js').Run} Run
 * @typedef {{run?: Run, env?: Record<string, string|undefined>, home?: string, files?: typeof import('node:fs').promises}} HostDeps
 *   run: the process runner (hosts/run.js createProcessRunner(); tests: a fake). env, home, files: this PC's, for local machines
 *
 * @typedef {{host: PlaceHost, label: string}} Reach
 * @typedef {{problem: DecisionInit}} NoReach   why the machine can't be reached; record it with activity.decide
 */

/**
 * A real adapter method called with no process runner wired in, so it does
 * not reach the machine. (The name dates from before the port; kept so
 * callers and tests that check for it keep working.)
 */
export class NotYetPorted extends Error {
  /** @param {string} what @param {string} from the v2 file:line it ports */
  constructor(what, from) {
    super(`${what}: no process runner was passed in, so it does not reach the machine (v2 ${from})`);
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
/** What sameFile compares: a caller that compares one file with many keeps it. @param {*} file */
export const fileKey = (file) => String(file).replace(/\\/g, '/').toLowerCase();
/** Same file, whichever slashes or case. @param {*} a @param {*} b */
export const sameFile = (a, b) => Boolean(a) && Boolean(b) && (a === b || fileKey(a) === fileKey(b));

const COPY = new RegExp(TEST_COPIES_RECOGNISE_PATTERN, 'i');

/**
 * A test copy wherever it lives: a machine's places folder or the hub's
 * <data>/places/copies, named <project>-<yyyymmdd>-<hhmmss>.v3.rbxl (or
 * .v3.rbxlx). Only these may be closed by the sweeps and have their file deleted.
 * @param {*} file
 */
export function isTestCopyFile(file) {
  return COPY.test(String(file ?? ''));
}

/** Whether a name ends in a place file extension Studio opens. @param {*} file */
export const isPlaceFile = (file) => STUDIO_LAUNCH_PLACE_FILE_RULES.some((ext) => String(file ?? '').toLowerCase().endsWith(ext));

// ------------------------------------------------------------ which OS

/**
 * The OS a machine runs: the machines.os rule, else what it said when it was
 * added (a machine paired by code), else (auto) this PC's for a local
 * machine; a remote machine that never said is unknown (null).
 * @param {Machine} machine @param {Registry} rules @param {boolean} remote
 * @returns {'windows'|'mac'|null}
 */
export function osOf(machine, rules, remote) {
  const set = rules.get('machines.os', { machine: machine.id });
  if (set === 'windows' || set === 'mac') return set;
  if (machine.os === 'windows' || machine.os === 'mac') return machine.os; // what it said when it was added (machines/pairing.js)
  if (remote) return null;
  return process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : null;
}

// ------------------------------------------------------------ the real adapters

/** Where each method lives in v2, per OS (named when no runner was wired). */
const V2 = {
  windows: {
    listStudioProcesses: 'lib/place-hosts.js:411 (PS_LIST :126-130, parseWindowsProcesses :136-147, placeFromCommandLine :82-97)',
    fileExists: 'lib/place-hosts.js:413 (psFileExists :149-150)',
    launch: 'lib/place-hosts.js:414-442 (local: WMI Win32_Process Create :426-432, detached spawn :435-441)',
    stopStudio: 'lib/place-hosts.js:399-410 (Stop-Process -Force, then delete a test copy and its .lock)',
    writePlace: 'lib/place-hosts.js:392-396 (local writeLocalPlace :299-305)',
    scanSignIn: 'lib/place-hosts.js:412 (psSignInScan :279-284)',
    readCapture: 'lib/place-hosts.js:388-391 (psCaptureRead :318-323)',
  },
  mac: {
    listStudioProcesses: 'lib/place-hosts.js:472 (ps -axww -o pid=,etime=,command=; parseMacProcesses :342-352, parseElapsed :71-76)',
    fileExists: 'lib/place-hosts.js:474',
    launch: 'lib/place-hosts.js:475-479 (macLaunchScript :112-116 open -g [-n -a <bundle> --args -task EditFile -localPlaceFile]; macStudioBinary :100-104)',
    stopStudio: 'lib/place-hosts.js:465-471 (SIGTERM, 12 x 0.25 s, then SIGKILL; delete a test copy and its .lock)',
    writePlace: 'lib/place-hosts.js:455-461 (local writeLocalPlace :299-305)',
    scanSignIn: 'lib/place-hosts.js:473 (macSignInScan :277-278)',
    readCapture: 'lib/place-hosts.js:451-454',
  },
};

/**
 * The real adapter for a machine (hosts/windows.js or hosts/mac.js). Without
 * deps.run every method throws NotYetPorted: nothing starts a process unless
 * a runner was passed in on purpose.
 * @param {{machine: Machine, os: 'windows'|'mac', remote: boolean} & HostDeps} o
 * @returns {PlaceHost}
 */
export function createPlaceHost({ machine, os, remote, run, env, home, files }) {
  if (run) {
    const local = { ...(home ? { home } : {}), ...(files ? { files } : {}) };
    return os === 'windows'
      ? createWindowsHost({ machine, run, ...(env ? { env } : {}), ...local })
      : createMacHost({ machine, run, ...local });
  }
  const where = `${os} ${remote ? 'remote' : 'local'} place host for '${machine.id}'`;
  const stub = (/** @type {keyof typeof V2.windows} */ name) => async () => { throw new NotYetPorted(`${where}: ${name}`, V2[os][name]); };
  return {
    os, remote,
    listStudioProcesses: stub('listStudioProcesses'),
    fileExists: stub('fileExists'),
    launch: stub('launch'),
    stopStudio: stub('stopStudio'),
    writePlace: stub('writePlace'),
    scanSignIn: stub('scanSignIn'),
    readCapture: stub('readCapture'),
  };
}

/**
 * The real hosts as a maker for placeHostResolver (and the features'
 * deps.placeHost): each machine's adapter by its OS, or null when the OS
 * can't be told (the resolver then answers the machines.os problem).
 * @param {{rules: Registry} & HostDeps} o  run is required: hosts/run.js createProcessRunner()
 * @returns {(machine: string, backend: {machine: Machine, remote?: boolean}) => PlaceHost|null}
 */
export function realPlaceHosts({ rules, run, ...rest }) {
  if (typeof run !== 'function') throw new Error('realPlaceHosts needs a process runner (hosts/run.js createProcessRunner())');
  return (_machine, backend) => {
    const remote = Boolean(backend.remote);
    const os = osOf(backend.machine, rules, remote);
    return os ? createPlaceHost({ machine: backend.machine, os, remote, run, ...rest }) : null;
  };
}

/**
 * STUDIO_CLOSE_MATCH_BY_LOG: processes that show neither a place nor a window title (a Studio started without a window, a place
 * opened from the Start Page) get the place their own Studio log last opened (placeFrom: 'log'). The rest, and hosts
 * that can't read logs, are left as they are; a failed read is answered in logProblem so the caller can say why.
 * @param {PlaceHost} host @param {PlaceProcess[]} procs
 * noPlace: its log was read and never opened a place.
 * @returns {Promise<{procs: (PlaceProcess & {placeFrom?: 'log', noPlace?: true})[], logProblem: string|null}>}
 */
export async function withLogPlaces(host, procs) {
  const blind = procs.filter((p) => !p.placeId && !p.file && !p.title);
  if (!STUDIO_CLOSE_MATCH_BY_LOG || !blind.length || typeof host.studioLogPlaces !== 'function') return { procs, logProblem: null };
  /** @type {LogPlace[]} */
  let logs;
  try { logs = await host.studioLogPlaces(); } catch (e) { return { procs, logProblem: `its Studio logs could not be read (${e instanceof Error ? e.message : e})` }; }
  const byPid = new Map(logs.map((l) => [l.pid, l]));
  return {
    procs: procs.map((p) => {
      const l = blind.includes(p) ? byPid.get(p.pid) : null;
      return l && (l.placeId || l.file) ? { ...p, placeId: l.placeId, file: l.file, placeFrom: /** @type {const} */ ('log') }
        : l?.noPlace ? { ...p, noPlace: /** @type {const} */ (true) } : p;
    }),
    logProblem: null,
  };
}

/** Why a machine's processes can't be told apart, for the log: each pid and what it shows. @param {(PlaceProcess & {placeFrom?: string})[]} procs */
export function processesShown(procs) {
  if (!procs.length) return 'no Studio processes';
  return procs.map((p) => `pid ${p.pid}: ${p.placeId ? `place ${p.placeId}` : p.file ? baseName(p.file) : p.title ? `"${p.title}"` : 'no place or title'}${p.placeFrom === 'log' ? ' (from its log)' : ''}`).join('; ');
}

// ------------------------------------------------------------ one process list per machine

/**
 * @typedef {object} ProcessListCache
 * @property {(machine: string, host: PlaceHost) => PlaceHost} wrap
 *   the same host, whose listStudioProcesses shares one listing per machine (listStudioProcesses({fresh: true}) lists
 *   anew), and whose launch, stopStudio and stopProcesses forget the machine's list once they return
 * @property {(machine: string) => void} forget  drops a machine's list (a listing still running is not shared after)
 */

/**
 * One short-lived Studio process list per machine, shared by every host made for it (the launch feature's and the
 * sign-in watch's resolvers make their own), so calls landing close together spawn one tasklist/ps
 * (STUDIO_PROCESS_LIST_CACHE_MS). A failed listing is never kept. Each caller gets its own array (the processes in
 * it are shared and never changed). Their ages are as listed, up to ttlMs old.
 * @param {{ttlMs?: number, now?: () => number}} [o]
 * @returns {ProcessListCache}
 */
export function createProcessListCache({ ttlMs = STUDIO_PROCESS_LIST_CACHE_MS, now = Date.now } = {}) {
  /** @type {Map<string, {list: PlaceProcess[]|null, at: number, loading: Promise<PlaceProcess[]>|null, generation: number}>} */
  const machines = new Map();
  const entryOf = (/** @type {string} */ machine) => {
    let e = machines.get(machine);
    if (!e) { e = { list: null, at: 0, loading: null, generation: 0 }; machines.set(machine, e); }
    return e;
  };
  /** @param {string} machine */
  const forget = (machine) => {
    const e = entryOf(machine);
    Object.assign(e, { list: null, at: 0, loading: null, generation: e.generation + 1 });
  };
  /** @param {string} machine @param {PlaceHost} host @param {boolean} fresh @returns {Promise<PlaceProcess[]>} */
  const list = (machine, host, fresh) => {
    const e = entryOf(machine);
    if (!fresh && e.list && now() - e.at < ttlMs) return Promise.resolve([...e.list]);
    if (!fresh && e.loading) return e.loading.then((procs) => [...procs]);
    const generation = e.generation;
    /** @type {Promise<PlaceProcess[]>} */
    const loading = Promise.resolve().then(() => host.listStudioProcesses()).then((procs) => {
      const got = Array.isArray(procs) ? procs : [];
      if (e.generation === generation) Object.assign(e, { list: got, at: now() });
      return got;
    }).finally(() => { if (e.loading === loading) e.loading = null; });
    e.loading = loading;
    return loading.then((procs) => [...procs]);
  };
  return {
    forget,
    wrap(machine, host) {
      // A Proxy, not a copy (as observe.js guardHost): hosts may be class instances with private fields (the fake),
      // so every method runs with the host itself as `this`.
      return /** @type {PlaceHost} */ (new Proxy(host, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target);
          if (typeof value !== 'function') return value;
          if (prop === 'listStudioProcesses') return (/** @type {{fresh?: boolean}} */ o = {}) => list(machine, target, o?.fresh === true);
          if (prop === 'launch' || prop === 'stopStudio' || prop === 'stopProcesses') {
            return async (/** @type {*[]} */ ...args) => { try { return await value.apply(target, args); } finally { forget(machine); } };
          }
          return value.bind(target);
        },
      }));
    },
  };
}

/**
 * A machine's Studio processes through a hostFor (the launch feature's), for
 * the studios feature's deps.listStudioProcesses: null when the machine
 * can't be reached, so the studios feature names windows without it.
 * @param {() => ((machine: string) => Reach|NoReach)|null|undefined} hostFor  read at call time
 * @returns {(machine: string) => Promise<PlaceProcess[]>|null}
 */
export function studioProcessLister(hostFor) {
  return (machine) => {
    const reach = hostFor()?.(machine);
    return reach && 'host' in reach ? reach.host.listStudioProcesses() : null;
  };
}

/**
 * withLogPlaces through a hostFor, for the studios feature's deps.withLogPlaces (the window panel's process line).
 * @param {() => ((machine: string) => Reach|NoReach)|null|undefined} hostFor  read at call time
 * @returns {(machine: string, procs: PlaceProcess[]) => Promise<{procs: PlaceProcess[], logProblem: string|null}>}
 */
export function studioLogPlaceReader(hostFor) {
  return async (machine, procs) => {
    const reach = hostFor()?.(machine);
    return reach && 'host' in reach ? withLogPlaces(reach.host, procs) : { procs, logProblem: null };
  };
}

// ------------------------------------------------------------ choosing a machine's host

/**
 * Builds hostFor(machine): the machine's PlaceHost and label, or the
 * Decision that says why it can't be reached. Whether agents may open
 * places there is the machine's tool switches, which the router checks
 * (TOOLS_MACHINE_ARGUMENT); the gateway's own relaunches never go through it.
 * @param {{router: {backends: Map<string, *>, enabled: () => *[]}, rules: Registry, make?: (machine: string, backend: *) => PlaceHost|null} & HostDeps} o
 *   make: tests' and the integrator's way to supply hosts (the fake, or realPlaceHosts); null or absent = the real adapter with o.run
 *   (no run: the NotYetPorted stubs)
 * @returns {(machine: string) => Reach|NoReach}
 */
export function placeHostResolver({ router, rules, make, ...hostDeps }) {
  /** @type {Map<string, PlaceHost>} */
  const made = new Map();
  return (machine) => {
    const backend = router.backends.get(machine);
    if (!backend || !backend.enabled) {
      const names = router.enabled().map((b) => `'${b.id}'`).join(', ') || 'none';
      return { problem: { rule: 'machines.enabled', machine, summary: `Machine '${machine}' is not enabled`, agentText: `Machine '${machine}' is not enabled in the gateway. Machines: ${names}.`, detail: { machine, known: Boolean(backend) } } };
    }
    const label = backend.label;
    let host = made.get(machine) ?? make?.(machine, backend) ?? null;
    if (!host) {
      const remote = Boolean(backend.remote);
      const os = osOf(backend.machine, rules, remote);
      if (!os) {
        return { problem: { rule: 'machines.os', machine, summary: `Can't tell which OS '${machine}' runs`, agentText: `the gateway cannot tell which OS machine '${machine}' runs; set its operating system in Settings.`, detail: { machine } } };
      }
      host = createPlaceHost({ machine: backend.machine, os, remote, ...hostDeps });
    }
    made.set(machine, host);
    return { host, label };
  };
}
