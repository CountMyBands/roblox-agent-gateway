// @ts-check
// Fakes for the Rojo feature's tests: Rojo processes that start, serve, crash
// and get killed on command (no process is ever started, no port opened), and
// Studio machines whose Rojo Multiplex plugin answers rojo_connect's script
// (no Studio is ever touched), the device link's tunnels (FakeAppTunnels: no
// app is reached) and the Tailscale/LAN relays (FakeRelays: no socket opened).
// Used by test/rojo-*.test.mjs.
import { readFileSync } from 'node:fs';
import { SYNC_ONCE_OLD_PLUGIN } from './luau.js';
import { servedScripts } from './served.js';

/**
 * @typedef {import('./adapters.js').RojoProcesses} RojoProcesses
 * @typedef {{pid: number, command: string, args: string[], cwd: string, port: number, alive: boolean, rojo: boolean, serving: boolean}} FakeProc
 * @typedef {{name: string, className: string, source?: string, keeps?: boolean, children?: FakeInstance[]}} FakeInstance  keeps: Rojo leaves what it does not know there alone
 */

export class FakeRojoProcesses {
  /** @param {{serveOnSpawn?: boolean, firstPid?: number}} [o] serveOnSpawn: a started server answers at once (default true) */
  constructor({ serveOnSpawn = true, firstPid = 4000 } = {}) { // not-a-rule: fake pids
    this.serveOnSpawn = serveOnSpawn;
    this.nextPid = firstPid;
    /** @type {Map<number, FakeProc>} */
    this.procs = new Map();
    /** @type {Map<number, {projectName?: string, serverVersion?: string}>} servers answering on a port without a process the fake started (external) */
    this.external = new Map();
    /** @type {FakeProc[]} every spawn, in order */
    this.spawned = [];
    /** @type {number[]} */
    this.killed = [];
    /** What each server serves (instances), as a tree. @type {FakeInstance} */
    this.tree = { name: 'DataModel', className: 'DataModel', children: [] };
    /** What the server on one port serves instead. @type {Map<number, FakeInstance>} */
    this.trees = new Map();
    /** Ports something else listens on. @type {Set<number>} */
    this.takenPorts = new Set();
    /** @type {Error|null} the next spawn fails with this */
    this.failNext = null;
  }

  /** @returns {RojoProcesses} */
  adapter() {
    return {
      spawn: (o) => this.spawn(o),
      alive: (pid) => Boolean(pid && this.procs.get(pid)?.alive),
      isRojo: async (pid) => Boolean(pid && this.procs.get(pid)?.alive && this.procs.get(pid)?.rojo),
      kill: async (pid) => { this.killed.push(pid); const p = this.procs.get(pid); if (p) { p.alive = false; p.serving = false; } },
      probe: async (port) => this.probe(port),
      scripts: (port, hashed) => servedScripts(port, hashed, async (_port, take) => {
        let n = 0;
        /** @param {FakeInstance} i @returns {string} */
        const give = (i) => {
          const id = `i${n++}`;
          take(id, { Name: i.name, ClassName: i.className, Properties: i.source === undefined ? {} : { Source: { String: i.source } }, ...(i.keeps ? { Metadata: { ignoreUnknownInstances: true } } : {}), Children: (i.children ?? []).map(give) });
          return id;
        };
        return give(this.trees.get(port) ?? this.tree);
      }),
      portFree: async (port) => !this.takenPorts.has(port),
    };
  }

  /** @param {{command: string, args: string[], cwd: string, logPath: string}} o */
  spawn({ command, args, cwd }) {
    /** @type {((e: Error) => void)[]} */
    const handlers = [];
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      queueMicrotask(() => handlers.forEach((fn) => fn(e)));
      return { pid: null, onError: (/** @type {(e: Error) => void} */ fn) => { handlers.push(fn); } };
    }
    const pid = this.nextPid++;
    const port = Number(args[args.indexOf('--port') + 1]);
    const proc = { pid, command, args, cwd, port, alive: true, rojo: true, serving: this.serveOnSpawn };
    this.procs.set(pid, proc);
    this.spawned.push(proc);
    return { pid, onError: (/** @type {(e: Error) => void} */ fn) => { handlers.push(fn); } };
  }

  /** @param {number} port */
  async probe(port) {
    const ext = this.external.get(port);
    if (ext) return { ...ext };
    const p = [...this.procs.values()].find((x) => x.alive && x.serving && x.port === port);
    return p ? { projectName: `served ${port}`, serverVersion: '7.7.0', protocolVersion: 5, expectedPlaceIds: this.placesOf(p) } : null; // not-a-rule: fake Rojo protocol
  }

  /** The served project file's servePlaceIds, as Rojo answers them. @param {FakeProc} p @returns {number[]|null} */
  placesOf(p) {
    try { return JSON.parse(readFileSync(p.args[1], 'utf8')).servePlaceIds ?? null; } catch { return null; }
  }

  /** A process left running from before (adopt tests). @param {{port: number, rojo?: boolean, serving?: boolean}} o */
  leftRunning({ port, rojo = true, serving = true }) {
    const pid = this.nextPid++;
    this.procs.set(pid, { pid, command: 'rojo', args: ['serve', '--port', String(port)], cwd: '', port, alive: true, rojo, serving });
    return pid;
  }

  /** @param {number} pid */
  crash(pid) { const p = this.procs.get(pid); if (p) { p.alive = false; p.serving = false; } }

  /** @param {number} pid */
  serve(pid) { const p = this.procs.get(pid); if (p) p.serving = true; }

  /** The newest live process on a port. @param {number} port */
  onPort(port) { return [...this.procs.values()].reverse().find((p) => p.alive && p.port === port) ?? null; }
}

/**
 * The device link's tunnels (machines/linkTunnel.js is the real one), for every machine paired by code: tunnel()
 * records each, and says it is up once started (autoUp), or when the test says so (up). drop() is the link going
 * away: the tunnel is down and Rojo's retry is told, as linkTunnel's own retry does. carries: whether the apps carry
 * tunnels at all (an older app does not); call and describe answer rojo.forwards (the encrypted LAN) as a connected app,
 * and offers() says the app offers only that and the tunnels (it hosts no Rojo projects: deviceHost.js's tests do).
 */
export class FakeAppTunnels {
  /** @param {{autoUp?: boolean, carries?: boolean | ((machine: string) => boolean)}} [o] */
  constructor({ autoUp = true, carries = true } = {}) {
    this.autoUp = autoUp;
    this.carries = carries;
    /** @type {{machine: string, direction: 'R'|'L', port: number, remotePort: number, retryMinMs: number, onRetry: (o: {delayMs: number, error: string|null}) => void, started: boolean, stopped: boolean, up: boolean, error: string|null, attempts: number}[]} */
    this.made = [];
    /** @type {{machine: string, method: string, params: *}[]} */
    this.calls = [];
    this.connectedAt = '2026-12-09T10:00:00.000Z';
    /** @param {string} machine */
    this.canTunnel = (machine) => (typeof this.carries === 'function' ? this.carries(machine) : this.carries);
    /** What the app offers, as deviceLink's offers(machine, method). @param {string} machine @param {string} method */
    this.offers = (machine, method) => {
      const ok = method === 'rojo.forwards' || (method.startsWith('tunnel.') && this.canTunnel(machine));
      return { ok, connected: true, problem: ok ? '' : `the app does not offer ${method}` };
    };
    /** @param {string} machine @param {string} method @param {*} [params] */
    this.call = async (machine, method, params) => {
      this.calls.push({ machine, method, params });
      return { forwards: (params?.forwards ?? []).map((/** @type {*} */ f) => ({ ...f, listening: f.port })) };
    };
    this.describe = () => ({ connected: true, connectedAt: this.connectedAt });
    /** @param {string} machine @param {*} o */
    this.tunnel = (machine, o) => {
      const t = { machine, direction: o.direction, port: o.port, remotePort: o.remotePort, retryMinMs: o.retryMinMs, onRetry: o.onRetry ?? (() => {}), started: false, stopped: false, up: false, error: /** @type {string|null} */ (null), attempts: 0 };
      this.made.push(t);
      return {
        start: () => { t.started = true; t.attempts++; if (this.autoUp) t.up = true; },
        stop: () => { t.stopped = true; t.up = false; },
        state: () => (t.stopped ? 'stopped' : t.up ? 'up' : t.started ? 'starting' : 'down'),
        error: () => t.error,
        attempts: () => t.attempts,
        summary: () => ({ state: t.stopped ? 'stopped' : t.up ? 'up' : 'starting', port: t.port, remotePort: t.remotePort, direction: t.direction, via: 'app' }),
      };
    };
  }

  /** The app says the tunnel listens (or connects). @param {FakeAppTunnels['made'][number]} t */
  up(t) { if (!t.stopped) { t.up = true; t.error = null; } }

  /** The link drops: the tunnel is down and Rojo's retry is told. @param {FakeAppTunnels['made'][number]} t @param {string} [why] */
  drop(t, why = "the app's link closed") {
    if (t.stopped) return;
    t.up = false;
    t.error = why;
    t.onRetry({ delayMs: t.retryMinMs, error: why });
  }

  /** The tunnels started and not stopped, as '<direction> <port there>-><port here>' (sorted). */
  live() { return this.made.filter((t) => t.started && !t.stopped).map((t) => `${t.direction} ${t.remotePort}->${t.port}`).sort(); }
}

/**
 * The Tailscale/LAN relays (relay.js) without a socket: each records where it
 * would listen and what it checks (o.check), and says it listens (or fails,
 * while fail is set). live() lists the open ones.
 */
export class FakeRelays {
  /** The first fake "free port" a relay asked for port 0 gets (then one up per relay made). */
  static FREE_PORT_BASE = 41000; // not-a-rule: fake port numbers in tests

  constructor() {
    /** @type {{o: import('./relay.js').RelayOptions, state: 'starting'|'listening'|'failed'|'closed'}[]} */
    this.made = [];
    /** @type {string|null} while set, every start fails with this (the port taken on that address, say) */
    this.fail = null;
    /** @param {import('./relay.js').RelayOptions} o @returns {import('./relay.js').Relay} */
    this.relay = (o) => {
      /** @type {{o: import('./relay.js').RelayOptions, state: 'starting'|'listening'|'failed'|'closed'}} */
      const entry = { o, state: 'starting' };
      this.made.push(entry);
      /** @type {string|null} */
      let error = null;
      // Port 0 (a tunnel's secret check): a free port, as the OS would pick.
      const port = o.port || FakeRelays.FREE_PORT_BASE + this.made.length;
      return {
        start: async () => { error = this.fail; entry.state = error ? 'failed' : 'listening'; return error ? { error } : {}; },
        close: async () => { entry.state = 'closed'; },
        state: () => entry.state,
        error: () => error,
        address: () => ({ address: o.address, port }),
      };
    };
  }

  /** The open relays on a network address (Tailscale, LAN), as 'address:port'; the tunnels' loopback secret checks are guards(). */
  live() { return this.made.filter((r) => r.state === 'listening' && r.o.port).map((r) => `${r.o.address}:${r.o.port}`); }

  /** The open secret checks in front of tunnels (listening on a free loopback port), with the project port they reach. */
  guards() { return this.made.filter((r) => r.state === 'listening' && !r.o.port); }
}

/**
 * Studio machines for a real Router, each window running a fake gateway
 * plugin (its automation folder) that answers rojo_connect's script.
 * plugin: per window, 'missing' (no automation folder), 'old' (automation
 * version 1) or 'ok' (default).
 */
export class FakePluginStudios {
  constructor() {
    /**
     * fullId → window (mode: Edit unless set). syncOnce: false for a plugin older than SyncOnce;
     * changes: what its SyncOnce answers it changed; synced: the projects SyncOnce synced into it.
     * @type {Map<string, {connected: string|null, plugin: 'ok'|'missing'|'old', fail?: string, name: string|null, placeId: number|null, testCopy: boolean, unpublished?: boolean, connectError?: string, mode?: 'Edit'|'Play', hold?: Promise<void>, syncOnce?: boolean, changes?: Record<string, *>, synced?: string[]}>}
     */
    this.windows = new Map();
    /** @type {{fullId: string, action: string, project: string, accept: string|null, host: string|null, port: number|null, code: string}[]} */
    this.scripts = [];
    /** Machines whose link is down (the studios feature's linkUp answers false for them). @type {Set<string>} */
    this.down = new Set();
  }

  /** The studios feature's linkUp(machine) (HEALTH_MAP_WINDOWS_NEED_LINK). @param {string} machine */
  linkUp(machine) {
    return !this.down.has(machine);
  }

  /**
   * @param {string} fullId @param {{plugin?: 'ok'|'missing'|'old', connected?: string|null, name?: string|null, placeId?: number|null, testCopy?: boolean, unpublished?: boolean}} [o]
   *   unpublished: its place answered PlaceId 0 (a local file)
   */
  add(fullId, { plugin = 'ok', connected = null, name = null, placeId = null, testCopy = false, unpublished = false } = {}) {
    this.windows.set(fullId, { connected, plugin, name, placeId, testCopy, unpublished });
    return this;
  }

  /** The studios feature's studioState(): the window's mode (Edit unless a test sets mode), or null for no window. @param {string} fullId */
  async studioState(fullId) {
    const w = this.windows.get(fullId);
    return w ? { mode: w.mode ?? 'Edit', available: [] } : null;
  }

  /** What the studios feature's snapshot() gives (the fields the Rojo feature reads). */
  snapshot() {
    return [...this.windows].map(([fullId, w]) => ({
      target_studio_id: fullId, machine: fullId.slice(0, fullId.indexOf(':')), name: w.name, place: w.placeId ? { placeId: w.placeId } : null, testCopy: w.testCopy,
      ...(w.unpublished ? { unpublished: true } : {}),
    }));
  }

  /**
   * A backend-like machine for new Router({backends}).
   * @param {string} id @param {{remote?: boolean, enabled?: boolean, device?: boolean, os?: 'windows'|'mac'}} [o]
   *   remote (or device): another machine, paired by code and reached through its app; os: what it said when it was paired
   */
  backend(id, { remote = false, enabled = true, device = false, os } = {}) {
    const paired = remote || device;
    const transport = paired ? { kind: 'device', command: '', args: [] } : { kind: 'local', command: 'StudioMCP', args: [] };
    return {
      id, label: `${id} label`, enabled, state: 'connected', remote: paired, generation: 1,
      machine: { id, transport, ...(os ? { os } : paired ? { os: 'mac' } : {}) },
      tools: [{ name: 'execute_luau', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' }, code: { type: 'string' }, datamodel_type: { type: 'string' } } } }],
      summary() { return { name: id }; },
      /** @param {string} name @param {Record<string, *>} args */
      call: async (name, args) => this.#call(`${id}:${args.studio_id}`, name, args),
      answersPing: async () => true,
      restartIfSilent: async () => 'answers',
    };
  }

  /**
   * A window's connect waits for w.hold (a promise) when set, then answers w.connectError (a Studio error) when set,
   * as a slow connect that ends with a transient error does.
   * @param {string} fullId @param {string} name @param {Record<string, *>} args
   */
  async #call(fullId, name, args) {
    const text = (/** @type {string} */ t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
    if (name !== 'execute_luau') return text(`no tool ${name}`, true);
    const w = this.windows.get(fullId);
    if (!w) return text(`No Studio with id ${fullId}`, true);
    const code = String(args.code);
    const action = /local action = "(\w+)"/.exec(code)?.[1] ?? '?';
    const project = /(?:Connect|SyncOnce):Invoke\(("(?:\\.|[^"\\])*")/.exec(code)?.[1];
    const accept = /accept = (\w+)/.exec(code)?.[1] ?? null;
    const host = /host = ("(?:\\.|[^"\\])*")/.exec(code)?.[1];
    const port = /port = (\d+)/.exec(code)?.[1];
    this.scripts.push({ fullId, action, project: project ? JSON.parse(project) : '', accept, host: host ? JSON.parse(host) : null, port: port ? Number(port) : null, code });
    if (w.fail) return text(w.fail, true);
    if (w.plugin === 'missing') return text(`ROJO_ERROR: ${JSON.parse(/"ROJO_ERROR: " \.\. ("(?:\\.|[^"\\])*")/.exec(code)?.[1] ?? '""')}`);
    const version = w.plugin === 'old' ? 1 : 2; // not-a-rule: fake plugin automation version
    if (action === 'connect') {
      if (w.hold) await w.hold;
      if (w.connectError) return text(w.connectError, true);
      if (w.plugin === 'old') return text(`ROJO_ERROR: ${JSON.parse(/error\(("(?:\\.|[^"\\])*"), 0\)/.exec(code)?.[1] ?? '""')}`);
      w.connected = project ? JSON.parse(project) : null;
      return text(JSON.stringify({ connected: true, projectId: w.connected, pluginVersion: version }));
    }
    if (action === 'syncOnce') {
      if (w.plugin === 'old' || w.syncOnce === false) return text(`ROJO_ERROR: ${SYNC_ONCE_OLD_PLUGIN}`);
      if (w.hold) await w.hold;
      if (w.connectError) return text(`ROJO_ERROR: ${w.connectError}`);
      const name = project ? JSON.parse(project) : '';
      (w.synced ??= []).push(name);
      return text(JSON.stringify({ projectName: name, added: 0, updated: 0, removed: 0, unapplied: 0, ...w.changes, pluginVersion: version }));
    }
    if (action === 'disconnect') {
      const was = { connected: Boolean(w.connected), projectId: w.connected };
      w.connected = null;
      return text(JSON.stringify({ disconnected: was.connected, was, status: { connected: false }, pluginVersion: version }));
    }
    return text(JSON.stringify({ connected: Boolean(w.connected), projectId: w.connected, pluginVersion: version }));
  }
}

/**
 * A Rojo feature on a real Router with fake machines, fake processes and
 * fake plugin Studios, a fake clock and a temp data folder. Nothing real is
 * started or touched; the plugin API is off unless managerPort is given (0).
 * @param {{
 *   machines?: {id: string, remote?: boolean, enabled?: boolean, device?: boolean, os?: 'windows'|'mac'}[], values?: *, mode?: 'observe'|'full',
 *   serveOnSpawn?: boolean, managerPort?: number|null, gatewayWindows?: string[], dataDir?: string,
 *   procs?: FakeRojoProcesses, studios?: FakePluginStudios, tunnels?: FakeAppTunnels, addresses?: {tailscale: string|null, lan: string|null}, deps?: Record<string, *>,
 * }} [o]  addresses: this PC's tailnet and LAN addresses (default none); tunnels: the device link (default a FakeAppTunnels;
 *   deps.devices replaces it)
 */
export async function createRojoWorld(o = {}) {
  const [{ createRegistry }, { Activity }, { Router }, { createFeature }, { MemorySecretStore }, fs, os, path] = await Promise.all([
    import('../../rules/catalog/index.js'), import('../../core/activity.js'), import('../../core/router.js'), import('./index.js'), import('../../secrets/memory.js'),
    import('node:fs'), import('node:os'), import('node:path'),
  ]);
  const machines = o.machines ?? [{ id: 'win' }, { id: 'agent', remote: true }]; // not-personal: the test world's ids
  const rules = createRegistry();
  rules.useValues(o.values ?? {});
  const activity = new Activity(rules);
  const studios = o.studios ?? new FakePluginStudios();
  const procs = o.procs ?? new FakeRojoProcesses({ serveOnSpawn: o.serveOnSpawn ?? true });
  const tunnels = o.tunnels ?? new FakeAppTunnels();
  const addresses = o.addresses ?? { tailscale: null, lan: null };
  const relays = new FakeRelays();
  const router = new Router({ rules, activity, backends: /** @type {*} */ (machines.map((m) => studios.backend(m.id, m))), mode: o.mode ?? 'full' });
  const dataDir = o.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-rojo-'));
  let t = Date.parse('2026-12-04T10:00:00Z');
  const clock = { now: () => t, advance: (/** @type {number} */ ms) => { t += ms; } };
  const gatewayWindows = new Set(o.gatewayWindows ?? []);
  // The fake keychain: the machines' plugin secrets (hashed) go here.
  const secrets = new MemorySecretStore({ now: clock.now });
  const feature = createFeature({
    rules, activity, router, dataDir, now: clock.now,
    deps: {
      processes: procs.adapter(), rojoCommand: 'rojo-fake', managerPort: o.managerPort === undefined ? null : o.managerPort,
      // The checked-in built plugin (read only).
      pluginsDir: path.join(dataDir, 'plugins'), studios, secrets,
      isGatewayWindow: (/** @type {string} */ id) => gatewayWindows.has(id) || Boolean(studios.windows.get(id)?.testCopy),
      testCopyOf: (/** @type {string} */ id) => (studios.windows.get(id)?.testCopy ? { kind: 'test', project: null } : null),
      sleep: async (/** @type {number} */ ms) => { t += ms; },
      devices: tunnels, addresses: () => addresses, relay: relays.relay,
      // No install on every connected machine by itself unless a test asks (pluginUpdates.js): the plugin tests count installs and secrets.
      installMissing: false,
      ...o.deps,
    },
  });
  router.use({ tools: /** @type {*} */ (feature.tools) });
  const reposDir = path.join(dataDir, 'repos');
  return {
    rules, activity, router, studios, procs, tunnels, relays, dataDir, clock, feature, gatewayWindows, secrets,
    /** @param {string} name @param {Record<string, *>} [args] */
    call: async (name, args = {}) => {
      const r = await router.call(name, { intent: 'test', ...args });
      const text = r.content.map((/** @type {*} */ c) => c.text).join('\n');
      return { ...r, text, value: /** @type {*} */ (r).structuredContent ?? null };
    },
    decisions: () => activity.list().filter((e) => e.kind === 'decision'),
    /**
     * Writes a project file in a repo folder and returns its path.
     * @param {string} folder @param {{name?: string, servePlaceIds?: number[], tree?: *, file?: string, raw?: string}} [p]
     */
    project(folder, p = {}) {
      const dir = path.join(reposDir, folder);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, p.file ?? 'default.project.json');
      fs.writeFileSync(file, p.raw ?? JSON.stringify({ name: p.name ?? folder, ...(p.servePlaceIds ? { servePlaceIds: p.servePlaceIds } : {}), tree: p.tree ?? { $className: 'DataModel' } }));
      return file;
    },
  };
}
