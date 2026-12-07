// @ts-check
// Fakes for the Rojo feature's tests: Rojo processes that start, serve, crash
// and get killed on command (no process is ever started, no port opened), and
// Studio machines whose Rojo Multiplex plugin answers rojo_connect's script
// (no Studio is ever touched), ssh for the SSH tunnels (FakeSsh: no ssh is
// ever run), the Tailscale/LAN relays (FakeRelays: no socket opened), and a
// Mac that hosts Rojo projects over SSH (FakeRemoteHost: its files and
// processes are in memory). Used by test/rojo-*.test.mjs.
import { EventEmitter } from 'node:events';
import { STUDIO_HOST_RESULT_MARK } from '../../constants/launches.js';
import { ROJO_PICKER_CLONE_FOLDER, ROJO_PICKER_PROJECT_FOLDERS, ROJO_PICKER_SCAN_DEPTH, ROJO_PICKER_SCAN_MAX, ROJO_PICKER_SKIP_FOLDERS } from '../../constants/rojo.js';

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

  /** ssh says the forward is up (a local forward says it listens). @param {FakeSsh['runs'][number]} run */
  up(run) {
    if (run.exited) return;
    if (run.args.includes('-L')) run.proc.stderr.emit('data', `debug1: Local forwarding listening on 127.0.0.1 port ${this.forward(run).split(':')[1]}.\n`);
    else run.proc.stderr.emit('data', `debug1: remote forward success for: listen ${this.forward(run)}\n`);
  }

  /** The connection drops. @param {FakeSsh['runs'][number]} run @param {string} [why] */
  drop(run, why = 'Connection reset by peer') {
    if (run.exited) return;
    run.proc.stderr.emit('data', `${why}\n`);
    run.exited = true;
    run.proc.emit('exit', 255); // not-a-rule: ssh's exit code for a lost connection
  }

  /** The -R (or -L) value of a run ('127.0.0.1:34900:127.0.0.1:34900'). @param {FakeSsh['runs'][number]} run */
  forward(run) { const at = run.args.includes('-L') ? run.args.indexOf('-L') : run.args.indexOf('-R'); return run.args[at + 1]; }

  /** The forwards of every ssh still running, with their direction ('R 127.0.0.1:...', 'L 127.0.0.1:...'). */
  liveWithDirection() { return this.runs.filter((r) => !r.exited).map((r) => `${r.args.includes('-L') ? 'L' : 'R'} ${this.forward(r)}`); }

  /** The forwards of every ssh still running. */
  live() { return this.runs.filter((r) => !r.exited).map((r) => this.forward(r)); }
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
      // Port 0 (an SSH tunnel's secret check): a free port, as the OS would pick.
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

  /** The open relays on a network address (Tailscale, LAN), as 'address:port'; the SSH tunnels' loopback secret checks are guards(). */
  live() { return this.made.filter((r) => r.state === 'listening' && r.o.port).map((r) => `${r.o.address}:${r.o.port}`); }

  /** The open secret checks in front of SSH tunnels (listening on a free loopback port), with the project port they reach. */
  guards() { return this.made.filter((r) => r.state === 'listening' && !r.o.port); }
}

/**
 * A Mac reached over SSH that hosts Rojo projects: a process runner (the
 * `run` place hosts and the Rojo feature get) that answers remote.js's sh
 * commands from memory. Its project files are `files`; its Rojo servers are a
 * FakeRojoProcesses of its own (`procs`). reachable = false answers like ssh
 * to a machine that is off.
 */
export class FakeRemoteHost {
  /** @param {{machine?: string}} [o] */
  constructor({ machine = 'agent' } = {}) {
    this.machine = machine;
    this.reachable = true;
    /** @type {string|null} the servers' log's last line (default: Rojo's "listening" line) */
    this.lastLine = null;
    /** @type {Map<string, string>} path → text */
    this.files = new Map();
    /** The home folder there (the picker's ls refuses outside it). */
    this.home = '/Users/tester';
    /** @type {Set<string>} empty folders there, beside the ones files imply */
    this.folders = new Set();
    /** @type {Map<string, Record<string, string>>} git link → the files a clone gets */
    this.repos = new Map();
    this.procs = new FakeRojoProcesses({ firstPid: 7000 }); // not-a-rule: fake pids
    /** @type {{op: string, script: string, input: Buffer|null}[]} */
    this.calls = [];
    const p = this.procs.adapter();
    const mark = (/** @type {*} */ value) => ({ code: 0, stdout: `${STUDIO_HOST_RESULT_MARK}${JSON.stringify(value)}\n`, stderr: '' });
    /** @type {import('../../machines/hosts/common.js').Run} */
    this.run = async (command, args, o = {}) => {
      const script = String(args.at(-1) ?? '');
      const op = /^: rojo-(\w+)/.exec(script)?.[1] ?? (script.includes('cat >') ? 'install' : 'other');
      this.calls.push({ op, script, input: o.input ?? null });
      if (!this.reachable) return { code: 255, stdout: '', stderr: `ssh: connect to host ${machine} port 22: Connection refused` }; // not-a-rule: ssh's exit code for a lost connection
      const num = (/** @type {string} */ name) => Number(new RegExp(`${name}=(\\d+)`).exec(script)?.[1] ?? 0);
      const quoted = (/** @type {RegExp} */ re) => { const m = re.exec(script); return m ? m[1].replace(/'\\''/g, "'") : null; };
      if (op === 'read') {
        const file = quoted(/f='((?:[^']|'\\'')*)'/);
        const text = file ? this.files.get(file) : undefined;
        return mark(text === undefined ? { missing: true } : { b64: Buffer.from(text).toString('base64') });
      }
      if (op === 'start') {
        const file = quoted(/serve '((?:[^']|'\\'')*)'/);
        if (!file || !this.files.has(file)) return mark({ error: 'the project file is gone' });
        const port = num('port');
        const child = this.procs.spawn({ command: 'rojo', args: ['serve', file, '--address', '127.0.0.1', '--port', String(port)], cwd: quoted(/cd '((?:[^']|'\\'')*)'/) ?? '', logPath: '' });
        return mark({ pid: child.pid });
      }
      if (op === 'check') {
        const pid = num('pid');
        const proc = pid ? this.procs.procs.get(pid) : null;
        const info = await this.procs.probe(num('port'));
        const comm = proc?.alive ? (proc.rojo ? '/Users/tester/.rokit/bin/rojo' : 'node') : '';
        const body = info ? Buffer.from(JSON.stringify(info)).toString('base64') : '';
        const line = proc?.alive ? (this.lastLine ?? `Rojo server listening on port ${num('port')}`).slice(0, 300) : ''; // not-a-rule: the script's cut -c1-300
        // As sh fills the script's printf: the values go in raw, so the script's own escaping is all there is.
        const l = /l=\$\([^)]*\| base64/.test(script) ? (line ? Buffer.from(`${line}\n`).toString('base64') : '') : line.replace(/["\\]/g, '');
        return { code: 0, stdout: `${STUDIO_HOST_RESULT_MARK}{"comm":"${comm}","body":"${body}","last":"${l}"}\n`, stderr: '' };
      }
      if (op === 'isrojo') {
        const proc = this.procs.procs.get(num('pid'));
        return mark({ comm: proc?.alive ? (proc.rojo ? 'rojo' : 'node') : '' });
      }
      if (op === 'kill') { await p.kill(num('pid')); return mark({ ok: true }); }
      if (op === 'install') return { code: 0, stdout: `${STUDIO_HOST_RESULT_MARK}true\n`, stderr: '' };
      // The picker (picker.js): find, ls and clone, answered from the files in memory.
      const b64 = (/** @type {string} */ text) => Buffer.from(text).toString('base64');
      if (op === 'find') {
        const roots = ROJO_PICKER_PROJECT_FOLDERS.mac.map((f) => `${this.home}/${f.slice(2)}`);
        const found = roots.flatMap((root) => this.projectsBelow(root, ROJO_PICKER_SCAN_DEPTH + 1)).slice(0, ROJO_PICKER_SCAN_MAX);
        const withNames = found.map((f) => {
          let name = '';
          try { const j = JSON.parse(this.files.get(f) ?? '{}'); if (typeof j?.name === 'string') name = j.name.trim(); } catch { /* ignore */ }
          return `${f}\t${name}`;
        });
        return mark({ home: b64(this.home), b64: b64(withNames.join('\n')) });
      }
      if (op === 'ls') {
        const dir = quoted(/d='((?:[^']|'\\'')*)'/) ?? '';
        const home = b64(this.home);
        if (!/any=1/.test(script) && dir !== this.home && !dir.startsWith(`${this.home}/`)) return mark({ outside: true, home });
        const children = this.childrenOf(dir);
        if (!children) return mark({ missing: true, home });
        return mark({ home, b64: b64(children.join('\n')) });
      }
      if (op === 'clone') {
        const name = quoted(/name='((?:[^']|'\\'')*)'/) ?? '';
        const url = quoted(/-- '((?:[^']|'\\'')*)'/) ?? '';
        const dir = `${this.home}/${ROJO_PICKER_CLONE_FOLDER.mac.slice(2)}/${name}`;
        if (this.childrenOf(dir)) return mark({ exists: true, dir: b64(dir) });
        const repo = this.repos.get(url);
        if (!repo) return mark({ error: b64(`fatal: repository '${url}' not found`) });
        for (const [rel, text] of Object.entries(repo)) this.files.set(`${dir}/${rel}`, text);
        return mark({ dir: b64(dir), b64: b64(this.projectsBelow(dir, ROJO_PICKER_SCAN_DEPTH).join('\n')) });
      }
      return { code: 1, stdout: '', stderr: `the fake host has no answer for: ${script.slice(0, 80)}` }; // not-a-rule: message width
    };
  }

  /** A project file there; returns its path. @param {string} file @param {{name?: string, servePlaceIds?: number[]}} [p] */
  project(file, p = {}) {
    this.files.set(file, JSON.stringify({ name: p.name ?? 'project', ...(p.servePlaceIds ? { servePlaceIds: p.servePlaceIds } : {}), tree: { $className: 'DataModel' } }));
    return file;
  }

  /** The live Rojo servers there, as their ports. */
  serving() { return [...this.procs.procs.values()].filter((x) => x.alive).map((x) => x.port); }

  /** A repo a clone of `url` gets: relative path → text. @param {string} url @param {Record<string, string>} files */
  repo(url, files) { this.repos.set(url, files); return this; }

  /**
   * Project files below a folder, at most `levels` folders down (as the picker's find), skipping hidden and package folders.
   * @param {string} root @param {number} levels
   */
  projectsBelow(root, levels) {
    return [...this.files.keys()].filter((f) => {
      if (!f.startsWith(`${root}/`) || !/\.project\.jsonc?$/.test(f)) return false;
      const parts = f.slice(root.length + 1).split('/');
      return parts.length <= levels && parts.slice(0, -1).every((d) => !d.startsWith('.') && !ROJO_PICKER_SKIP_FOLDERS.includes(d));
    }).sort();
  }

  /** A folder's entries as the picker's ls answers them (d/<folder>, f/<project file>), or null when there is no such folder. @param {string} dir */
  childrenOf(dir) {
    const below = [...this.files.keys(), ...this.folders].filter((f) => f.startsWith(`${dir}/`));
    if (!below.length && !this.folders.has(dir)) return null;
    /** @type {Set<string>} */
    const out = new Set();
    for (const f of below) {
      const parts = f.slice(dir.length + 1).split('/');
      if (parts.length > 1 || this.folders.has(f)) out.add(`d/${parts[0]}`);
      else if (/\.project\.jsonc?$/.test(parts[0])) out.add(`f/${parts[0]}`);
    }
    return [...out].sort();
  }
}

/**
 * Studio machines for a real Router, each window running a fake gateway
 * plugin (its automation folder) that answers rojo_connect's script.
 * plugin: per window, 'missing' (no automation folder), 'old' (automation
 * version 1) or 'ok' (default).
 */
export class FakePluginStudios {
  constructor() {
    /** @type {Map<string, {connected: string|null, plugin: 'ok'|'missing'|'old', fail?: string, name: string|null, placeId: number|null, testCopy: boolean, mode?: 'Edit'|'Play'}>} fullId → window (mode: Edit unless set) */
    this.windows = new Map();
    /** @type {{fullId: string, action: string, project: string, accept: string|null, host: string|null, port: number|null, code: string}[]} */
    this.scripts = [];
  }

  /** @param {string} fullId @param {{plugin?: 'ok'|'missing'|'old', connected?: string|null, name?: string|null, placeId?: number|null, testCopy?: boolean}} [o] */
  add(fullId, { plugin = 'ok', connected = null, name = null, placeId = null, testCopy = false } = {}) {
    this.windows.set(fullId, { connected, plugin, name, placeId, testCopy });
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
    }));
  }

  /**
   * A backend-like machine for new Router({backends}).
   * @param {string} id @param {{remote?: boolean, enabled?: boolean, device?: boolean}} [o]  device: paired by code (reached through its app, not SSH)
   */
  backend(id, { remote = false, enabled = true, device = false } = {}) {
    const transport = device ? { kind: 'device', command: '', args: [] }
      : { kind: remote ? 'ssh' : 'local', command: remote ? 'ssh' : 'StudioMCP', args: remote ? ['-T', `me@${id}`, '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'] : [] };
    return {
      id, label: `${id} label`, enabled, state: 'connected', remote: remote || device, generation: 1,
      machine: { id, transport },
      tools: [{ name: 'execute_luau', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' }, code: { type: 'string' }, datamodel_type: { type: 'string' } } } }],
      summary() { return { name: id }; },
      /** @param {string} name @param {Record<string, *>} args */
      call: async (name, args) => this.#call(`${id}:${args.studio_id}`, name, args),
      answersPing: async () => true,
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
    const project = /Connect:Invoke\(("(?:\\.|[^"\\])*")/.exec(code)?.[1];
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
 *   machines?: {id: string, remote?: boolean, enabled?: boolean, device?: boolean}[], values?: *, mode?: 'observe'|'full',
 *   serveOnSpawn?: boolean, managerPort?: number|null, gatewayWindows?: string[], dataDir?: string,
 *   procs?: FakeRojoProcesses, studios?: FakePluginStudios, ssh?: FakeSsh, addresses?: {tailscale: string|null, lan: string|null}, deps?: Record<string, *>,
 *   remote?: FakeRemoteHost,
 * }} [o]  addresses: this PC's tailnet and LAN addresses (default none); remote: a Mac hosting projects (its run is the feature's process runner)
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
  const ssh = o.ssh ?? new FakeSsh();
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
      // The checked-in built plugin (read only); legacyPluginFile: no Rojo Multiplex.
      legacyPluginFile: null, pluginsDir: path.join(dataDir, 'plugins'), studios, secrets,
      isGatewayWindow: (/** @type {string} */ id) => gatewayWindows.has(id) || Boolean(studios.windows.get(id)?.testCopy),
      sleep: async (/** @type {number} */ ms) => { t += ms; },
      spawn: ssh.spawn, addresses: () => addresses, relay: relays.relay,
      // No install on every connected machine by itself unless a test asks (pluginUpdates.js): the plugin tests count installs and secrets.
      installMissing: false,
      ...(o.remote ? { run: o.remote.run } : {}),
      ...o.deps,
    },
  });
  router.use({ tools: /** @type {*} */ (feature.tools) });
  const reposDir = path.join(dataDir, 'repos');
  return {
    rules, activity, router, studios, procs, ssh, relays, dataDir, clock, feature, gatewayWindows, secrets, remote: o.remote ?? null,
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
