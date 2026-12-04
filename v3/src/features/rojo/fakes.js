// @ts-check
// Fakes for the Rojo feature's tests: Rojo processes that start, serve, crash
// and get killed on command (no process is ever started, no port opened), and
// Studio machines whose Rojo Multiplex plugin answers rojo_connect's script
// (no Studio is ever touched), and ssh for the SSH tunnels (FakeSsh: no ssh is
// ever run). Used by test/rojo-*.test.mjs.
import { EventEmitter } from 'node:events';

/**
 * @typedef {import('./adapters.js').RojoProcesses} RojoProcesses
 * @typedef {{pid: number, command: string, args: string[], cwd: string, port: number, alive: boolean, rojo: boolean, serving: boolean}} FakeProc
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
    return p ? { projectName: `served ${port}`, serverVersion: '7.7.0', protocolVersion: 5, expectedPlaceIds: null } : null; // not-a-rule: fake Rojo protocol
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
 * ssh for the Rojo SSH tunnels (tunnel.js's spawn): records every start and
 * says the forward is up right away (autoUp), or when the test says so.
 */
export class FakeSsh {
  /** @param {{autoUp?: boolean}} [o] */
  constructor({ autoUp = true } = {}) {
    this.autoUp = autoUp;
    /** @type {{command: string, args: string[], proc: *, killed: boolean, exited: boolean}[]} */
    this.runs = [];
    /** @type {(command: string, args: string[]) => *} */
    this.spawn = (command, args) => {
      const proc = /** @type {*} */ (new EventEmitter());
      proc.stderr = new EventEmitter();
      proc.stderr.setEncoding = () => {};
      const run = { command, args, proc, killed: false, exited: false };
      proc.kill = () => { run.killed = true; if (!run.exited) { run.exited = true; proc.emit('exit', null); } };
      this.runs.push(run);
      if (this.autoUp) queueMicrotask(() => this.up(run));
      return proc;
    };
  }

  /** ssh says the forward is up. @param {FakeSsh['runs'][number]} run */
  up(run) { if (!run.exited) run.proc.stderr.emit('data', `debug1: remote forward success for: listen ${this.forward(run)}\n`); }

  /** The connection drops. @param {FakeSsh['runs'][number]} run @param {string} [why] */
  drop(run, why = 'Connection reset by peer') {
    if (run.exited) return;
    run.proc.stderr.emit('data', `${why}\n`);
    run.exited = true;
    run.proc.emit('exit', 255); // not-a-rule: ssh's exit code for a lost connection
  }

  /** The -R value of a run ('127.0.0.1:34900:127.0.0.1:34900'). @param {FakeSsh['runs'][number]} run */
  forward(run) { return run.args[run.args.indexOf('-R') + 1]; }

  /** The forwards of every ssh still running. */
  live() { return this.runs.filter((r) => !r.exited).map((r) => this.forward(r)); }
}

/**
 * Studio machines for a real Router, each window running a fake Rojo
 * Multiplex plugin that answers rojo_connect's script.
 * plugin: per window, 'missing' (no automation folder), 'old' (automation
 * version 1) or 'ok' (default).
 */
export class FakePluginStudios {
  constructor() {
    /** @type {Map<string, {connected: string|null, plugin: 'ok'|'missing'|'old', fail?: string, name: string|null, placeId: number|null, testCopy: boolean}>} fullId → window */
    this.windows = new Map();
    /** @type {{fullId: string, action: string, project: string, accept: string|null, code: string}[]} */
    this.scripts = [];
  }

  /** @param {string} fullId @param {{plugin?: 'ok'|'missing'|'old', connected?: string|null, name?: string|null, placeId?: number|null, testCopy?: boolean}} [o] */
  add(fullId, { plugin = 'ok', connected = null, name = null, placeId = null, testCopy = false } = {}) {
    this.windows.set(fullId, { connected, plugin, name, placeId, testCopy });
    return this;
  }

  /** What the studios feature's snapshot() gives (the fields the Rojo feature reads). */
  snapshot() {
    return [...this.windows].map(([fullId, w]) => ({
      target_studio_id: fullId, machine: fullId.slice(0, fullId.indexOf(':')), name: w.name, place: w.placeId ? { placeId: w.placeId } : null, testCopy: w.testCopy,
    }));
  }

  /**
   * A backend-like machine for new Router({backends}).
   * @param {string} id @param {{remote?: boolean, enabled?: boolean}} [o]
   */
  backend(id, { remote = false, enabled = true } = {}) {
    return {
      id, label: `${id} label`, enabled, state: 'connected', remote, generation: 1,
      machine: { id, transport: { kind: remote ? 'ssh' : 'local', command: remote ? 'ssh' : 'StudioMCP', args: remote ? ['-T', `me@${id}`, '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'] : [] } },
      tools: [{ name: 'execute_luau', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' }, code: { type: 'string' }, datamodel_type: { type: 'string' } } } }],
      summary() { return { name: id }; },
      /** @param {string} name @param {Record<string, *>} args */
      call: async (name, args) => this.#call(`${id}:${args.studio_id}`, name, args),
      answersPing: async () => true,
    };
  }

  /** @param {string} fullId @param {string} name @param {Record<string, *>} args */
  #call(fullId, name, args) {
    const text = (/** @type {string} */ t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
    if (name !== 'execute_luau') return text(`no tool ${name}`, true);
    const w = this.windows.get(fullId);
    if (!w) return text(`No Studio with id ${fullId}`, true);
    const code = String(args.code);
    const action = /local action = "(\w+)"/.exec(code)?.[1] ?? '?';
    const project = /Connect:Invoke\(("(?:\\.|[^"\\])*")/.exec(code)?.[1];
    const accept = /accept = (\w+)/.exec(code)?.[1] ?? null;
    this.scripts.push({ fullId, action, project: project ? JSON.parse(project) : '', accept, code });
    if (w.fail) return text(w.fail, true);
    if (w.plugin === 'missing') return text(`ROJO_ERROR: ${JSON.parse(/"ROJO_ERROR: " \.\. ("(?:\\.|[^"\\])*")/.exec(code)?.[1] ?? '""')}`);
    const version = w.plugin === 'old' ? 1 : 2; // not-a-rule: fake plugin automation version
    if (action === 'connect') {
      if (w.plugin === 'old') return text(`ROJO_ERROR: ${JSON.parse(/error\(("(?:\\.|[^"\\])*"), 0\)/.exec(code)?.[1] ?? '""')}`);
      w.connected = project ? JSON.parse(project) : null;
      return text(JSON.stringify({ connected: true, projectId: w.connected, pluginVersion: version }));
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
 *   machines?: {id: string, remote?: boolean, enabled?: boolean}[], values?: *, mode?: 'observe'|'full',
 *   serveOnSpawn?: boolean, managerPort?: number|null, gatewayWindows?: string[], dataDir?: string,
 *   procs?: FakeRojoProcesses, studios?: FakePluginStudios, ssh?: FakeSsh, addresses?: {tailscale: string|null, lan: string|null}, deps?: Record<string, *>,
 * }} [o]  addresses: this PC's tailnet and LAN addresses (default none)
 */
export async function createRojoWorld(o = {}) {
  const [{ createRegistry }, { Activity }, { Router }, { createFeature }, fs, os, path] = await Promise.all([
    import('../../rules/catalog/index.js'), import('../../core/activity.js'), import('../../core/router.js'), import('./index.js'),
    import('node:fs'), import('node:os'), import('node:path'),
  ]);
  const machines = o.machines ?? [{ id: 'win' }, { id: 'agent', remote: true }];
  const rules = createRegistry();
  rules.useValues(o.values ?? {});
  const activity = new Activity(rules);
  const studios = o.studios ?? new FakePluginStudios();
  const procs = o.procs ?? new FakeRojoProcesses({ serveOnSpawn: o.serveOnSpawn ?? true });
  const ssh = o.ssh ?? new FakeSsh();
  const addresses = o.addresses ?? { tailscale: null, lan: null };
  const router = new Router({ rules, activity, backends: /** @type {*} */ (machines.map((m) => studios.backend(m.id, m))), mode: o.mode ?? 'full' });
  const dataDir = o.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-rojo-'));
  let t = Date.parse('2026-12-04T10:00:00Z');
  const clock = { now: () => t, advance: (/** @type {number} */ ms) => { t += ms; } };
  const gatewayWindows = new Set(o.gatewayWindows ?? []);
  const feature = createFeature({
    rules, activity, router, dataDir, now: clock.now,
    deps: {
      processes: procs.adapter(), rojoCommand: 'rojo-fake', managerPort: o.managerPort === undefined ? null : o.managerPort,
      pluginFile: null, pluginsDir: path.join(dataDir, 'plugins'), studios,
      isGatewayWindow: (/** @type {string} */ id) => gatewayWindows.has(id) || Boolean(studios.windows.get(id)?.testCopy),
      sleep: async (/** @type {number} */ ms) => { t += ms; },
      spawn: ssh.spawn, addresses: () => addresses,
      ...o.deps,
    },
  });
  router.use({ tools: /** @type {*} */ (feature.tools) });
  const reposDir = path.join(dataDir, 'repos');
  return {
    rules, activity, router, studios, procs, ssh, dataDir, clock, feature, gatewayWindows,
    /** @param {string} name @param {Record<string, *>} [args] */
    call: async (name, args = {}) => {
      const r = await router.call(name, { intent: 'test', ...args });
      const text = r.content.map((/** @type {*} */ c) => c.text).join('\n');
      return { ...r, text, value: /** @type {*} */ (r).structuredContent ?? null };
    },
    decisions: () => activity.list().filter((e) => e.kind === 'decision'),
    /**
     * Writes a project file in a repo folder and returns its path.
     * @param {string} folder @param {{name?: string, servePlaceIds?: number[], file?: string, raw?: string}} [p]
     */
    project(folder, p = {}) {
      const dir = path.join(reposDir, folder);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, p.file ?? 'default.project.json');
      fs.writeFileSync(file, p.raw ?? JSON.stringify({ name: p.name ?? folder, ...(p.servePlaceIds ? { servePlaceIds: p.servePlaceIds } : {}), tree: { $className: 'DataModel' } }));
      return file;
    },
  };
}
