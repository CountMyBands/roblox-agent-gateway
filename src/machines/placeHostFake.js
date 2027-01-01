// @ts-check
// In-memory stand-ins for tests: a place host (Studio processes, files and
// sign-in log lines on one pretend machine), the Studio windows Studio MCP
// lists, and a virtual clock. Nothing here starts a process, touches a file
// on disk or waits in real time.
import fs from 'node:fs';
import { baseName, isTestCopyFile, sameFile } from './placeHost.js';

/**
 * @typedef {import('./placeHost.js').PlaceHost} PlaceHost
 * @typedef {import('./placeHost.js').PlaceProcess} PlaceProcess
 * @typedef {import('./placeHost.js').PlaceSpec} PlaceSpec
 */

/**
 * Virtual time. sleep(ms) parks the caller until the clock reaches its wake
 * time; the clock moves on by itself, to the earliest sleeper, whenever
 * everything else has settled (one macrotask with nothing new to run). So a
 * launch gap or a connect timeout of minutes passes at once, in order.
 */
export class FakeClock {
  /** @param {number} [start] ms since the epoch */
  constructor(start = Date.parse('2026-12-04T12:00:00Z')) {
    this.t = start;
    /** @type {{at: number, seq: number, resolve: () => void}[]} */
    this.sleepers = [];
    this.seq = 0;
    this.pumping = false;
    this.now = this.now.bind(this);
    this.sleep = this.sleep.bind(this);
  }

  now() { return this.t; }

  /** @param {number} ms */
  advance(ms) { this.t += ms; }

  /** @param {number} ms @param {AbortSignal} [signal] @returns {Promise<void>} */
  sleep(ms, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const entry = { at: this.t + Math.max(0, ms), seq: this.seq++, resolve: () => resolve() };
      this.sleepers.push(entry);
      signal?.addEventListener('abort', () => {
        const i = this.sleepers.indexOf(entry);
        if (i >= 0) this.sleepers.splice(i, 1);
        resolve();
      }, { once: true });
      this.#pump();
    });
  }

  #pump() {
    if (this.pumping) return;
    this.pumping = true;
    const step = () => setImmediate(() => {
      if (!this.sleepers.length) { this.pumping = false; return; }
      this.sleepers.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = /** @type {typeof this.sleepers[number]} */ (this.sleepers.shift());
      if (next.at > this.t) this.t = next.at;
      next.resolve();
      step();
    });
    step();
  }
}

/** A Studio window as Studio MCP lists it. */
/** @typedef {{id: string, name: string, placeId?: number|null, mode?: string, editors?: number, undo?: string|null, undoKnown?: boolean, saveStatus?: string, answers?: boolean}} FakeWindow */

/**
 * The Studio windows each machine's Studio MCP lists, with what the
 * launch feature asks them (mode, undo history, save). Matches the
 * StudioAccess interface in src/features/launch/studios.js.
 */
export class FakeStudios {
  constructor() {
    /** @type {Map<string, FakeWindow[]>} machine → listed windows */
    this.windows = new Map();
    /** @type {Set<string>} machines whose list fails */
    this.failing = new Set();
    /** @type {string[]} target ids saved, in order */
    this.saved = [];
    /** @type {string[]} every call, as 'listOn win', 'mode win:a', ... */
    this.calls = [];
    /** @type {((fullId: string, spec: {placeId?: number, universeId?: number|null, file?: string}) => Promise<{supported: false}|{supported: true, ok: boolean, error?: string}>)|null} */
    this.onOpenInStartPage = null;
  }

  /** @param {string} machine @param {FakeWindow} w */
  add(machine, w) {
    const list = this.windows.get(machine) ?? [];
    list.push({ mode: 'Edit', editors: 0, undo: null, undoKnown: true, answers: true, ...w });
    this.windows.set(machine, list);
    return w;
  }

  /** @param {string} fullId */
  remove(fullId) {
    const [machine, id] = split(fullId);
    this.windows.set(machine, (this.windows.get(machine) ?? []).filter((w) => w.id !== id));
  }

  /** @param {string} fullId */
  get(fullId) {
    const [machine, id] = split(fullId);
    return (this.windows.get(machine) ?? []).find((w) => w.id === id) ?? null;
  }

  /** @param {string} machine */
  async listOn(machine) {
    this.calls.push(`listOn ${machine}`);
    if (this.failing.has(machine)) throw new Error(`could not list the Studios on '${machine}'`);
    return (this.windows.get(machine) ?? []).map((w) => ({ target_studio_id: `${machine}:${w.id}`, name: w.name, ...(w.noPlace ? { noPlace: true } : {}), ...(w.file ? { file: w.file } : {}) }));
  }

  /** @param {string} fullId */
  async placeIdOf(fullId) {
    return this.get(fullId)?.placeId ?? null;
  }

  /** @param {string} fullId */
  identityOf(fullId) {
    const w = this.get(fullId);
    const file = w && /\.rbxlx?$/i.test(w.name) ? baseName(w.name) : null;
    // listedWithoutPlaceId: listed by its place's name alone, as a Studio in another session's desktop is; only placeIdOf (the place it reported) knows it.
    return { placeId: w?.listedWithoutPlaceId ? null : w?.placeId ?? null, file, names: w && !file ? [w.name.replace(/\s*\(placeId:\s*\d+\)\s*$/i, '')] : [] };
  }

  /** @param {string} fullId */
  async mode(fullId) {
    this.calls.push(`mode ${fullId}`);
    const w = this.get(fullId);
    if (!w || !w.answers) return null;
    return { mode: w.mode ?? 'Edit', available: w.mode === 'Play' ? ['Client', 'Server'] : ['Edit'] };
  }

  /** @param {string} fullId */
  async editState(fullId) {
    this.calls.push(`editState ${fullId}`);
    const w = this.get(fullId);
    if (!w || !w.answers) return { error: `'${fullId}' did not answer` };
    // A window on Studio's Start Page (noPlace) answers as Studio does there.
    if (w.noPlace) return { error: `execute_luau on '${fullId}' failed: Place is not open` };
    return { report: { undoKnown: w.undoKnown !== false, edited: w.undo != null && w.undo !== '', lastChange: w.undo || null, editors: w.editors ?? 0 } };
  }

  /** @param {string} fullId */
  async save(fullId) {
    this.calls.push(`save ${fullId}`);
    this.saved.push(fullId);
    const w = this.get(fullId);
    const status = w?.saveStatus ?? 'Saved';
    return { status, ...(status === 'Failed' ? { error: 'save failed' } : {}) };
  }

  /**
   * Studio's native open_place on a Start Page window; unsupported unless a test sets onOpenInStartPage.
   * @param {string} fullId @param {{placeId?: number, universeId?: number|null, file?: string}} spec
   */
  async openInStartPage(fullId, spec) {
    if (!this.onOpenInStartPage) return { supported: false };
    this.calls.push(`openInStartPage ${fullId}`);
    return this.onOpenInStartPage(fullId, spec);
  }

  /** Every machine's windows, as the router lists them. @param {string[]} machines */
  async listAll(machines) {
    /** @type {{target_studio_id: string, name: string}[]} */
    const studios = [];
    /** @type {string[]} */
    const problems = [];
    const listed = new Set();
    for (const m of machines) {
      try { studios.push(...await this.listOn(m)); listed.add(m); } catch (e) { problems.push(`${m}: ${e instanceof Error ? e.message : e}`); }
    }
    return { studios, problems, listedMachines: listed };
  }
}

/** @param {string} fullId @returns {[string, string]} */
function split(fullId) {
  const i = fullId.indexOf(':');
  return [fullId.slice(0, i), fullId.slice(i + 1)];
}

/**
 * @typedef {object} LaunchPlan  what a launch on the fake machine does
 * @property {'process'|'none'|'fail'} [kind]  process: a Studio process appears (default); none: nothing appears; fail: launch throws
 * @property {number|null} [connectAfterMs]    the window is listed this long after launch (null: never)
 * @property {number|null} [exitAfterMs]       the process ends this long after launch (null: never)
 * @property {boolean} [loginDialog]           Studio shows its login dialog (logged in the sign-in lines)
 * @property {string} [windowId]               the listed window's id (default: a counter)
 * @property {boolean} [reportPid]             launch answers the new pid (Windows WMI); default true
 * @property {boolean} [untitled]              the window is listed by its id alone, as Studio MCP lists a Studio that joined mid-load
 */

/**
 * One pretend machine's OS side. Studio processes, place files and sign-in
 * log lines are plain fields tests can set and inspect.
 * @implements {PlaceHost}
 */
export class FakePlaceHost {
  /**
   * @param {{machine: string, os?: 'windows'|'mac', remote?: boolean, clock: FakeClock, studios?: FakeStudios, plan?: LaunchPlan, disk?: boolean}} o
   *   disk: also see (and delete) real files, as the hub's host sees the copies it builds in the data folder
   */
  constructor({ machine, os = 'windows', remote = false, clock, studios, plan = {}, disk = false }) {
    this.disk = disk;
    this.machine = machine;
    /** @type {'windows'|'mac'} */
    this.os = os;
    this.remote = remote;
    this.clock = clock;
    this.studios = studios ?? null;
    /** @type {LaunchPlan} default for every launch; tests change it between calls */
    this.plan = { kind: 'process', connectAfterMs: 0, exitAfterMs: null, loginDialog: false, reportPid: true, ...plan };
    /** @type {Map<number, PlaceProcess & {startedAt: number}>} */
    this.processes = new Map();
    /** @type {Map<string, Buffer>} path → bytes */
    this.files = new Map();
    /** @type {Map<string, number>} listed window id → the pid of the launch that made it */
    this.windowPids = new Map();
    /** @type {{log: string, place?: string, lines: string[]}[]} newest first */
    this.logs = [];
    /** @type {{spec: PlaceSpec, background: boolean, at: number}[]} */
    this.launches = [];
    /** @type {{pid: number, file: string|null}[]} */
    this.stops = [];
    /** @type {Record<string, Error>} method name → error it throws */
    this.failures = {};
    /** @type {{userId: string, settings: Record<string, string|null>, log?: string}|null} the signed-in account, each account's AssistantSettings text and the log that names it (null: none) */
    this.account = null;
    /** @type {{userId: string, text: string}[]} */
    this.settingsWrites = [];
    /** @type {string|null} when Studio here last renewed its sign-in token (tokenRenewedAt; null: none lately) */
    this.tokenRenewed = null;
    /** @type {import('./placeHost.js').LogPlace[]} per pid, the place its own Studio log last opened (studioLogPlaces) */
    this.logPlaces = [];
    this.nextPid = 1000;
    this.nextWindow = 1;
    /** @type {Map<number, number>} pid → the pid of the Studio that started it */
    this.parents = new Map();
  }

  /** @param {string} name */
  #maybeFail(name) {
    if (this.failures[name]) throw this.failures[name];
  }

  /**
   * A Studio process that was already running (the user's own, say); parent: the Studio that started it (a
   * multi-client test's server or client). @param {Partial<PlaceProcess>} p @param {number} [ageSeconds] @param {number} [parent]
   */
  addProcess(p, ageSeconds = 0, parent) {
    const pid = p.pid ?? this.nextPid++;
    this.processes.set(pid, { pid, age: null, title: null, placeId: null, file: null, commandLine: '', ...p, startedAt: this.clock.now() - ageSeconds * 1000 });
    if (parent != null) this.parents.set(pid, parent);
    return pid;
  }

  /** A multi-client test started by the Studio pid: a server and its clients. @param {number} pid @param {number} [clients] @returns {number[]} server, then clients */
  addPlayTest(pid, clients = 2) {
    const server = this.addProcess({ commandLine: `RobloxStudio -task StartServer -editpid ${pid} -numTestServerPlayersUponStartup ${clients}` }, 0, pid);
    const players = Array.from({ length: clients }, (_, i) => this.addProcess({ commandLine: `RobloxStudio -rbxTransportToken x -instanceId StudioPlayer_${i}` }, 0, server));
    return [server, ...players];
  }

  /** @param {number} pid */
  async playChildren(pid) {
    this.#maybeFail('playChildren');
    /** @type {number[]} */
    const out = [];
    const walk = (/** @type {number} */ parent) => {
      for (const [child, of] of this.parents) if (of === parent && this.processes.has(child)) { walk(child); out.push(child); }
    };
    walk(pid);
    return out;
  }

  /** @param {number[]} pids */
  async stopProcesses(pids) {
    this.#maybeFail('stopProcesses');
    for (const pid of pids) { this.stops.push({ pid, file: null }); this.processes.delete(pid); }
  }

  /** Writes a sign-in line in a new newest log. @param {'dialog'|'success'} kind @param {number} [at] */
  logSignIn(kind, at = this.clock.now()) {
    const time = new Date(at).toISOString();
    const text = kind === 'dialog' ? '[FLog::StudioKeyEvents] show login dialog [start]' : '[FLog::StudioKeyEvents] login [end][success]';
    this.logs.unshift({ log: `0.700_${this.logs.length + 1}_Studio_ABC_last.log`, lines: [`${time},0.1,1,6 ${text}`] });
  }

  async listStudioProcesses() {
    this.#maybeFail('listStudioProcesses');
    const now = this.clock.now();
    return [...this.processes.values()].map(({ startedAt, ...p }) => ({ ...p, age: Math.floor((now - startedAt) / 1000) }));
  }

  async studioLogPlaces() {
    this.#maybeFail('studioLogPlaces');
    return this.logPlaces.filter((l) => this.processes.has(l.pid)).map((l) => ({ ...l }));
  }

  /** @param {string} file */
  async fileExists(file) {
    this.#maybeFail('fileExists');
    return [...this.files.keys()].some((f) => sameFile(f, file)) || (this.disk && fs.existsSync(file));
  }

  /** @param {PlaceSpec} spec @param {{background: boolean}} o */
  async launch(spec, { background }) {
    this.#maybeFail('launch');
    const plan = { ...this.plan };
    this.launches.push({ spec: { ...spec }, background, at: this.clock.now() });
    if (plan.kind === 'fail') throw new Error('Roblox Studio is not installed for this user');
    if (plan.loginDialog) this.logSignIn('dialog');
    if (plan.kind === 'none') return { pid: null };
    const pid = this.addProcess({ placeId: spec.placeId ?? null, universeId: spec.universeId ?? null, file: spec.file ?? null, ...(spec.startPage ? { title: 'Roblox Studio' } : {}) });
    const windowId = plan.windowId ?? `w${this.nextWindow++}`;
    if (plan.connectAfterMs != null && !plan.loginDialog && this.studios) {
      const studios = this.studios;
      const name = spec.startPage ? 'Studio Start Page' : plan.untitled ? windowId : spec.file ? baseName(spec.file) : `Place ${spec.placeId} (placeId: ${spec.placeId})`;
      this.windowPids.set(windowId, pid);
      void this.clock.sleep(plan.connectAfterMs).then(() => {
        if (this.processes.has(pid)) studios.add(this.machine, { id: windowId, name, placeId: spec.placeId ?? null, ...(spec.startPage ? { noPlace: true } : {}) });
      });
    }
    if (plan.exitAfterMs != null) void this.clock.sleep(plan.exitAfterMs).then(() => { this.processes.delete(pid); });
    return { pid: plan.reportPid === false ? null : pid };
  }

  /** @param {number} pid @param {{file?: string|null}} [o] */
  async stopStudio(pid, { file = null } = {}) {
    this.#maybeFail('stopStudio');
    // As on a Mac or Windows PC (STUDIO_CLOSE_ENDS_PLAY_CHILDREN): its test server and clients end first.
    await this.stopProcesses(await this.playChildren(pid));
    this.stops.push({ pid, file });
    const proc = this.processes.get(pid);
    this.processes.delete(pid);
    // Its window drops out of the Studio list with it.
    if (this.studios && proc) {
      // A process that shows nothing (a Studio in another session's desktop) is known by its own log (logPlaces).
      const logged = (this.logPlaces ?? []).find((l) => l.pid === pid);
      const placeId = proc.placeId || logged?.placeId;
      const file = proc.file || logged?.file;
      for (const w of [...(this.studios.windows.get(this.machine) ?? [])]) {
        if (this.windowPids.get(w.id) === pid || (file && sameFile(w.name, baseName(file))) || (placeId && w.placeId === placeId)) this.studios.remove(`${this.machine}:${w.id}`);
      }
    }
    if (file && isTestCopyFile(file)) {
      for (const f of [...this.files.keys()]) if (sameFile(f, file) || sameFile(f, `${file}.lock`)) this.files.delete(f);
      if (this.disk) for (const f of [file, `${file}.lock`]) fs.rmSync(f, { force: true });
    }
  }

  /** The machine's test-copy folder. */
  get placesDir() {
    return this.os === 'windows' ? 'C:\\Users\\tester\\AppData\\Local\\RAG\\places' : '/Users/tester/.rag/places';
  }

  /** What writePlace kept (keepAs), by its sha256. @type {Map<string, Buffer>} */
  kept = new Map();

  /** @param {string} name @param {string} sha256 */
  async reusePlace(name, sha256) {
    const bytes = this.kept.get(sha256);
    return bytes ? this.writePlace(name, bytes) : null;
  }

  /** @param {string} name @param {Buffer|{file: string}} place @param {{keepAs?: string|null}} [o] */
  async writePlace(name, place, { keepAs = null } = {}) {
    this.#maybeFail('writePlace');
    if (!/^[A-Za-z0-9._-]+\.rbxlx?$/.test(name)) throw new Error(`not a place file name: ${name}`); // not-a-rule: regex character class
    const p = `${this.placesDir}${this.os === 'windows' ? '\\' : '/'}${name}`;
    const bytes = Buffer.isBuffer(place) ? Buffer.from(place) : await fs.promises.readFile(place.file);
    this.files.set(p, bytes);
    if (keepAs) this.kept.set(keepAs, bytes);
    return { path: p };
  }

  async readStudioAccount() {
    this.#maybeFail('readStudioAccount');
    if (!this.account) return null;
    // By default the log that names the account began now, as a Studio open there writes it (its time in the name).
    const { userId, settings, log = `0.700_${new Date(this.clock.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}_Studio_FAKE_last.log` } = this.account;
    return { userId, log, settings: settings[userId] ?? null };
  }

  /** @param {string} userId @param {string} text */
  async writeAssistantSettings(userId, text) {
    this.#maybeFail('writeAssistantSettings');
    this.settingsWrites.push({ userId, text });
    if (this.account) this.account.settings[userId] = text;
  }

  async tokenRenewedAt() {
    this.#maybeFail('tokenRenewedAt');
    return this.tokenRenewed;
  }

  async scanSignIn() {
    this.#maybeFail('scanSignIn');
    return this.logs.map((l) => [`LOG ${l.log}`, ...(l.place ? [`PLACE ${l.place}`] : []), ...l.lines].join('\n')).join('\n');
  }
}

/**
 * A whole pretend setup for feature tests: the rules, the activity feed, a
 * router over pretend machines (no processes), a virtual clock, the listed
 * Studio windows, one FakePlaceHost per machine and a scratch data folder.
 * @param {{machines?: {id: string, os?: 'windows'|'mac', remote?: boolean, state?: string, enabled?: boolean, tools?: {name: string}[]}[], values?: import('../rules/registry.js').Values, plan?: LaunchPlan}} [o]
 */
export async function createFakeWorld({ machines = [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }], values = {}, plan = {} } = {}) { // not-personal: the test world's ids
  const [{ createRegistry }, { Activity }, { Router }, os, path] = await Promise.all([
    import('../rules/catalog/index.js'), import('../core/activity.js'), import('../core/router.js'), import('node:os'), import('node:path'),
  ]);
  const rules = createRegistry();
  rules.useValues(values);
  const activity = new Activity(rules);
  const clock = new FakeClock();
  const studios = new FakeStudios();
  const backends = machines.map((m) => ({
    id: m.id, label: `${m.id} label`, enabled: m.enabled !== false, state: m.state ?? 'connected', remote: Boolean(m.remote), tools: m.tools ?? [{ name: 'execute_luau' }],
    machine: { id: m.id, transport: { kind: m.remote ? 'device' : 'local', command: m.remote ? '' : 'StudioMCP', args: [] } },
    summary() { return { name: m.id }; },
  }));
  const router = new Router({ rules, activity, backends: /** @type {*} */ (backends) });
  /** @type {Map<string, FakePlaceHost>} */
  const hosts = new Map(machines.map((m) => [m.id, new FakePlaceHost({ machine: m.id, os: m.os ?? 'windows', remote: Boolean(m.remote), clock, studios, plan, disk: !m.remote })]));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-world-'));
  return {
    rules, activity, router, clock, studios, hosts, dataDir, backends,
    /** For deps.placeHost. @param {string} machine */
    placeHost: (machine) => hosts.get(machine) ?? null,
    /** Activity decisions, newest last. */
    decisions: () => activity.list().filter((e) => e.kind === 'decision'),
  };
}
