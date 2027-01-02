// @ts-check
// The Rojo feature: rojo_projects, rojo_project and rojo_connect, the Rojo
// plugin API on ROJO_MANAGER_PORT, the project picker the dashboard needs, and
// the Devices map's Rojo data. See README.md for the wiring.
//
//   projects.js  one `rojo serve` per project: ports, adopt, restart, logs
//   sync.js      who syncs what (exclusive leases), the Studio side, the picker, the map
//   links.js     how a project reaches a Studio on another machine (the app's tunnel, Tailscale, LAN)
//   tunnel.js    one tunnel through a machine's app, retried on its own
//   relay.js     the Tailscale/LAN relay in front of the loopback Rojo (the lease holder's secret only; the LAN over TLS)
//   manager.js   the plugin API (HTTP, loopback only)
//   pluginApi.js the gateway's own plugin's side of it (plugin/: the vendored plugin, model.js)
//   pluginSecrets.js each machine's plugin secret (kept hashed in the secret store)
//   remote.js    what a remote host's Rojo processes look like, and the path checks there
//   deviceHost.js `rojo serve` on a machine paired by code, through its app's rojo.* methods (devices/rojoHost.js)
//   pluginUpdates.js an out-of-date plugin reinstalled on its machine, its window restarted or told to
// The leases are kept in ROJO_LEASES_FILE across restarts (ROJO_LEASES_KEEP_ACROSS_RESTARTS).
//   adapters.js  processes, probes, the Rojo program and plugin files (fakes.js in tests)
// v2: lib/rojo-projects.js, lib/rojo-tools.js; server.js:2789-2829, 3024, 3296-3324.
import fs from 'node:fs';
import path from 'node:path';
import { RuleRefusal } from '../../rules/decision.js';
import { maySync, placeRefusal } from '../../core/rojoAccess.js';
import { osOf } from '../../machines/placeHost.js';
import { RojoLeases } from '../../core/rojoLease.js';
import { fill, quoted, errorText } from '../../core/text.js';
import { stripPlaceIdSuffix } from '../studios/identity.js';
import { createProjects } from './projects.js';
import { createExports } from './exports.js';
import { createSync } from './sync.js';
import { createManager } from './manager.js';
import { createLinks } from './links.js';
import { hostPaths } from './remote.js';
import { ROJO_HOST_METHODS, ROJO_PICKER_METHODS, appTooOld, createDeviceRojoProcesses } from './deviceHost.js';
import { osFromReport } from '../../machines/pairing.js';
import { createPicker, hubHome, hubOs } from './picker.js';
import { createPluginApi } from './pluginApi.js';
import { createPluginSecrets } from './pluginSecrets.js';
import { PLUGIN_BUILD, buildId, pluginModel, swapModel } from './plugin/model.js';
import { createPluginUpdates } from './pluginUpdates.js';
import { hubAddresses, pluginsFolder, realProcesses, resolveRojoCommand } from './adapters.js';
import { installOverDeviceLink, writePluginFiles } from './install.js';
import {
  ROJO_CONNECT_AUTO_ACCEPT_INITIAL_SYNC, ROJO_CONNECT_CARRY_ON_RESTART, ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS, ROJO_CONNECT_CARRY_RETRY_MS, ROJO_CONNECT_EXCLUSIVE, ROJO_CONNECT_KEEP_USER_STUDIO, ROJO_CONNECT_ONE_PER_STUDIO,
  ROJO_CONNECT_START_WAIT_SECONDS, ROJO_CONNECT_TAKEOVER, ROJO_CONNECT_TIMEOUT_MAX_SECONDS, ROJO_CONNECT_TIMEOUT_MIN_SECONDS, ROJO_CONNECT_TIMEOUT_SECONDS, ROJO_FIRST_SYNC_SECONDS,
  ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_SWAP, ROJO_LEASES_FILE, ROJO_LEASES_KEEP_ACROSS_RESTARTS, ROJO_LEASES_SCHEMA_VERSION, ROJO_MANAGER_PORT,
  ROJO_PLUGIN_NOT_LOADED, ROJO_PLUGIN_NOT_LOADED_TEXT, ROJO_PLUGIN_OLD_WINDOW_SEEN_MS, ROJO_PLUGIN_OLD_WINDOW_SEEN_MS_TEXT, ROJO_PROJECT_ASK_BEFORE_STOPPING_OTHERS_TEXT,
  ROJO_PLUGIN_MISSING_TEXT, ROJO_SYNC_TEST_COPIES_ONLY_TEXT, ROJO_SYNC_PREFER_HUB_WINDOW, ROJO_SYNC_PREFER_HUB_WINDOW_NONE_TEXT, ROJO_SYNC_PREFER_HUB_WINDOW_TEXT, ROJO_START_WAIT_MAX_SECONDS, ROJO_LOG_SYNC_LINES, ROJO_LOG_SYNC_READ_BYTES,
} from '../../constants/rojo.js';
import { DATA_LOGS_ROJO_SYNC_FILE } from '../../constants/data.js';
import { gitBranch, readLocal, revealOnThisPc, syncLogLines } from './details.js';
import { writeFileAtomic } from '../../core/files.js';
import { sleep as realSleep } from '../../core/sleep.js';

/**
 * @typedef {import('./adapters.js').RojoProcesses} RojoProcesses
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 *
 * @typedef {object} RojoDeps  all optional; tests pass fakes for processes, rojoCommand, managerPort, pluginFile and pluginsDir
 * @property {RojoProcesses} [processes]        default: the real ones (adapters.js)
 * @property {string} [rojoCommand]             default: resolveRojoCommand (RAG_ROJO, the bundled Rojo, rojo on PATH)
 * @property {number|null} [managerPort]        the plugin API's port; default ROJO_MANAGER_PORT; 0 = any free port (bin/dev.mjs --beside); null = no plugin API
 * @property {string|null} [pluginFile]         the gateway's built plugin (plugin/build/, ROJO_GATEWAY_PLUGIN_FILE_NAME); default the checked-in build; null: none
 * @property {import('../../secrets/index.js').SecretStore} [secrets]  where the machines' plugin secrets are kept (hashed); default one in memory (this run only)
 * @property {string} [pluginsDir]              this PC's Studio plugins folder; default ROJO_PLUGIN_INSTALL_FOLDER (Windows) or ROJO_PLUGIN_INSTALL_FOLDER_MAC
 * @property {import('../../machines/hosts/common.js').Run} [run]  the process runner, for the picker's clones on the hub (tests: a fake); unset: none
 * @property {{call: (machine: string, method: string, params?: *, o?: {timeoutMs?: number}) => Promise<*>, describe?: (machine: string) => {connected: boolean, connectedAt?: string, os?: string|null},
 *   offers?: (machine: string, method: string) => {ok: boolean, connected?: boolean}}} [devices]  the device link (machines/deviceLink.js), for
 *   installing the plugin on a machine paired by code through its app, its encrypted LAN sync (rojo.forwards), and
 *   Rojo projects hosted there and its picker (rojo.*, deviceHost.js: only what its app offers); unset: not there
 * @property {import('../../tls/hubCert.js').HubCertSource} [hubCert]  the hub's certificate the LAN relay serves (tls/hubCert.js); unset: no LAN sync (never unencrypted)
 * @property {() => import('./adapters.js').HubAddresses} [addresses]  this PC's tailnet and LAN addresses; default from its network interfaces
 * @property {(o: import('./relay.js').RelayOptions) => import('./relay.js').Relay} [relay]  makes the Tailscale/LAN relays; default relay.js (tests: fakes, or one on loopback)
 * @property {NodeJS.ProcessEnv} [env]
 * @property {RojoLeases} [leases]              share the gateway's leases (so the studios feature's rojoProjectsOf sees them)
 * @property {import('./sync.js').SyncDeps['studios']} [studios]  the studios feature's state (studios.studios)
 * @property {(fullId: string) => boolean} [isGatewayWindow]       the gateway opened this window (test copy or open_place launch)
 * @property {(fullId: string) => {kind: string, project?: string|null}|null} [testCopyOf]  the window's test-copy record (testCopies
 *   copies.testCopyOf: kind 'test' for open_test_copy and run_playtest copies), for a copy's sync; unset: no window is one
 * @property {(fullId: string) => Promise<{ok: boolean, message?: string, error?: string}>} [restartUserWindow]
 *   the dashboard's Save then Restart for one window (launch/userActions.js), for the plugin banner's Restart button
 * @property {boolean} [installMissing]        install the plugin on every connected machine with no copy of this build (default true; createRojoWorld turns it off unless a test asks)
 * @property {(ms: number) => Promise<void>} [sleep]
 * @property {string} [pickerHome]              the hub's home folder for the "Host a Rojo project here" picker (picker.js); default os.homedir(). Tests and the demo pass a temp folder
 * @property {'windows'|'mac'} [pickerOs]       the hub's OS for the picker's folders; default this PC's
 * @property {(args: {machine: string, place_id: number, wait_seconds: number}) => Promise<*>} [openPlace]
 *   Projects' Open in Studio: the launch feature's open_place launcher, as the user (launcher.open with byUser); unset: not offered
 * @property {(machine: string, placeId: number) => boolean} [isOpening]  a launch of that place on that machine is in flight (launcher.isOpening)
 * @property {(folder: string) => Promise<void>} [reveal]  Projects' Open folder on the hub; default Explorer or Finder (details.js). The demo passes a no-op
 */

/** v2's reply: the value as JSON text and structuredContent; an error when it has one. @param {Record<string, *>} value @param {boolean} [isError] @returns {ToolResult} */
const reply = (value, isError = Boolean(value.error)) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError });

/** @param {*} value @param {number} fallback @param {number} min @param {number} max */
const clamp = (value, fallback, min, max) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/**
 * @param {{rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: *, machines?: *, dataDir: string, now?: () => number, deps?: RojoDeps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router, dataDir, deps = {} } = ctx;
  const now = ctx.now ?? Date.now;
  const managerPort = deps.managerPort === undefined ? ROJO_MANAGER_PORT : deps.managerPort;
  const leases = deps.leases ?? new RojoLeases({ rules });
  const sleep = deps.sleep ?? realSleep;

  /** One remote host's processes per app link (and its OS), made on first use. @type {Map<string, {key: string, procs: import('./remote.js').RemoteProcesses}>} */
  const remoteHosts = new Map();

  /**
   * Why a machine paired by code can't do these through its app, or null when it can: the gateway has no device link,
   * or its app (connected now) does not offer them. An app that is away now is not refused: its calls fail with why,
   * and a server it runs keeps its pid until the app is back.
   * @param {string} machine @param {readonly string[]} methods
   */
  function appLacks(machine, methods) {
    const devices = deps.devices;
    if (!devices?.call) return `The gateway has no device link, so it cannot reach '${machine}' to run Rojo there.`;
    if (typeof devices.offers !== 'function') return appTooOld(machine);
    const offers = devices.offers;
    return methods.some((m) => { const o = offers(machine, m); return !o.ok && o.connected !== false; }) ? appTooOld(machine) : null;
  }

  /** A machine paired by code's OS: machines.os, else what it said when paired, else what its app says now. @param {*} backend */
  const deviceOs = (backend) => osOf(backend.machine, rules, true) ?? osFromReport(deps.devices?.describe?.(backend.id)?.os);

  /**
   * A machine's Rojo processes over its app's device link (deviceHost.js), or why it has none: unknown, the hub
   * itself, not paired with its app, or an app too old to host projects.
   * @param {string} machine @returns {import('./remote.js').RemoteProcesses|{error: string}}
   */
  function remoteFor(machine) {
    const backend = router.backends?.get(machine);
    if (!backend) return { error: `Unknown machine '${machine}'.` };
    if (backend.remote && backend.machine?.transport?.kind === 'device') {
      // A machine paired by code: its app runs Rojo there, a Windows PC or a Mac.
      const lacks = appLacks(machine, ROJO_HOST_METHODS);
      if (lacks) return { error: lacks };
      const os = deviceOs(backend);
      const key = JSON.stringify(['device', os]);
      const cached = remoteHosts.get(machine);
      if (cached?.key === key) return cached.procs;
      const devices = /** @type {NonNullable<RojoDeps['devices']>} */ (deps.devices);
      const procs = createDeviceRojoProcesses({ machine: backend.machine, os, call: (method, params, o) => devices.call(machine, method, params, o) });
      remoteHosts.set(machine, { key, procs });
      return procs;
    }
    if (!backend.remote) return { error: `'${machine}' is the hub, so its projects run here.` };
    return { error: `'${machine}' is not paired with its app, so the gateway can't run Rojo there.` };
  }

  const projects = createProjects({
    rules, activity, router, dataDir, now, processes: deps.processes ?? realProcesses,
    rojoCommand: deps.rojoCommand ?? (() => resolveRojoCommand({ dataDir, env: deps.env })),
    sleep, managerPort: managerPort ?? ROJO_MANAGER_PORT, remote: remoteFor,
    // Every polling pass frees leases whose windows have been gone too long, and keeps the tunnels in line (a machine allowed to sync since);
    // windows still on an older plugin are restarted when due (pluginUpdates.js).
    onTick: () => { sync.sweep(); noteSyncs(); void links.reconcile(leases.list()); void updates.tick(); },
  });
  // A test run's frozen code, served to its own copies only (run_playtest).
  const exports = createExports({ projects, processes: deps.processes ?? realProcesses, dataDir, activity, now, sleep });
  const links = createLinks({
    rules, activity, router, projects, now, sleep, managerPort,
    addresses: deps.addresses ?? (() => hubAddresses()),
    // The Tailscale/LAN relays let in only the plugin secret of the machine holding the lease.
    machineOf: (secret) => pluginSecrets.machineOf(secret),
    holderOf: (id) => leases.holderOf(id)?.machine ?? null,
    // ...and the machines whose test copies are syncing it once now (TEST_COPIES_ROJO_SYNC).
    guestsOf: (id) => leases.guestsOf(id).map((g) => g.machine),
    ...(deps.relay ? { relay: deps.relay } : {}),
    // Encrypted LAN sync: the relay serves the hub's certificate; a machine paired by code carries it through its app.
    devices: deps.devices ?? null, hubCert: deps.hubCert ?? null,
  });

  // ------------------------------------------------------------ the leases on disk (ROJO_LEASES_FILE)

  const leasesFile = path.join(dataDir, ROJO_LEASES_FILE);
  let leasesUnreadable = false;
  let lastSaved = '';
  /** Writes the leases when they changed (whole file, renamed into place). */
  function saveLeases() {
    if (!ROJO_LEASES_KEEP_ACROSS_RESTARTS || leasesUnreadable) return;
    const value = { schemaVersion: ROJO_LEASES_SCHEMA_VERSION, leases: leases.save() };
    const text = `${JSON.stringify(value, null, 2)}\n`;
    if (text === lastSaved) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      writeFileAtomic(leasesFile, text);
      lastSaved = text;
    } catch (e) {
      activity.event({ type: 'rojo', message: `could not save the Rojo leases to ${leasesFile}: ${e instanceof Error ? e.message : e}` });
    }
  }

  /**
   * Puts back the leases from before the restart. A missing file starts
   * empty quietly (a first start); one that can't be read, or is from a newer
   * gateway, starts empty with a Decision. Never throws.
   */
  function loadLeases() {
    if (!ROJO_LEASES_KEEP_ACROSS_RESTARTS) return;
    /** @param {string} why */
    const empty = (why) => {
      leasesUnreadable = true;
      activity.decide({
        constant: 'rojo.ROJO_LEASES_KEEP_ACROSS_RESTARTS', action: 'skip',
        summary: `Started with no Rojo leases: ${why}. The file will not be overwritten. Check it and restart the gateway.`, detail: { file: leasesFile, why },
      });
    };
    /** @type {*} */
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(leasesFile, 'utf8'));
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') { activity.event({ type: 'rojo', message: 'no saved Rojo leases: starting with none' }); return; }
      empty(`${ROJO_LEASES_FILE} could not be read (${e instanceof Error ? e.message : e})`);
      return;
    }
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.leases)) { empty(`${ROJO_LEASES_FILE} holds no lease list`); return; }
    if (!Number.isInteger(raw.schemaVersion) || raw.schemaVersion > ROJO_LEASES_SCHEMA_VERSION) {
      empty(`${ROJO_LEASES_FILE} is format ${raw.schemaVersion ?? 'unknown'}, not ${ROJO_LEASES_SCHEMA_VERSION}`);
      return;
    }
    const { restored, skipped } = leases.restore(raw.leases, { now: now(), isListed: (id) => sync.isListed(id) });
    if (restored.length || skipped) {
      activity.decide({
        constant: 'rojo.ROJO_LEASES_KEEP_ACROSS_RESTARTS', action: 'other',
        summary: `Kept ${restored.length} Rojo lease${restored.length === 1 ? '' : 's'} from before the restart${skipped ? ` (${skipped} unreadable or clashing left out)` : ''}`,
        detail: { leases: restored.map((l) => `${l.project} → ${l.studioId}${l.link === 'thisPC' ? '' : ` (${l.link})`}`).join(', ') || 'none', skipped },
      });
    }
    lastSaved = '';
    saveLeases();
  }

  /** The projects a window held at the last look (noteSyncs). @type {Set<string>} */
  let heldBefore = new Set();
  /**
   * Projects' lastSyncedAt (the user: sort the Projects page "by recently synced too"):
   * a project whose sync started or stopped since the last look is marked now
   * and the projects file saved. Run on every lease change and every polling
   * pass, so a lease freed by any path counts. A project synced right now
   * reads now (syncedAt).
   */
  function noteSyncs() {
    const held = new Set(leases.list().filter((e) => e.holder).map((e) => e.project));
    const moved = [...held].filter((id) => !heldBefore.has(id)).concat([...heldBefore].filter((id) => !held.has(id)));
    heldBefore = held;
    if (moved.length) projects.markSynced(moved, now());
  }
  /** A project's lastSyncedAt for the dashboard: now while a window holds its sync. @param {{id: string, lastSyncedAt: string|null}} p */
  const syncedAt = (p) => (leases.holderOf(p.id) ? new Date(now()).toISOString() : p.lastSyncedAt);

  /** A lease changed: save it, note the sync time, then bring the tunnels and serve addresses in line. */
  function leasesChanged() {
    saveLeases();
    noteSyncs();
    void links.reconcile(leases.list());
  }

  const sync = createSync({ rules, activity, router, projects, leases, now, deps: { studios: deps.studios, isGatewayWindow: deps.isGatewayWindow, links, onChange: leasesChanged } });
  // The plugin file an install writes: the gateway's own build.
  const pluginFileToInstall = () => (deps.pluginFile === undefined ? PLUGIN_BUILD : deps.pluginFile);
  /** The id of the build an install writes now (read again when the file changes, as after `npm run build:plugin`). @type {{key: string, id: string|null}|null} */
  let buildCache = null;
  const currentBuild = () => {
    const file = pluginFileToInstall();
    if (!file) return null;
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    const key = `${file}|${st.mtimeMs}|${st.size}`;
    if (buildCache?.key !== key) buildCache = { key, id: buildId(fs.readFileSync(file, 'utf8')) };
    return buildCache.id;
  };
  const updates = createPluginUpdates({
    activity, router, dataDir, now, currentBuild,
    install: (machine) => installPlugin({ machine }),
    isListed: (id) => sync.isListed(id),
    windows: () => sync.snapshot(),
    installMissing: deps.installMissing !== false,
  });
  const plugin = createPluginApi({ activity, router, projects, leases, sync, links, updates, restartWindow: deps.restartUserWindow ?? null, now });
  // The windows that run the plugin: an old secret lives while one of them may still use it (pluginSecrets.js).
  const pluginWindows = (/** @type {string} */ machine) => sync.snapshot()
    .filter((r) => r.machine === machine && r.owner !== 'playSession' && r.owner !== 'startPage' && r.noPlaceOpen !== true)
    .map((r) => r.target_studio_id);
  const pluginSecrets = createPluginSecrets({ secrets: deps.secrets ?? null, activity, machines: () => [...(router.backends?.keys?.() ?? [])], windows: pluginWindows, renamed: (n) => router.resolveMachine?.(n, { any: true })?.id ?? null });

  // ------------------------------------------------------------ the project functions (plugin API, dashboard)

  /** @param {string} id */
  const byId = (id) => {
    const found = projects.find(id);
    return found.project && found.project.id === id ? found.project : null;
  };
  const unknown = () => ({ error: 'Unknown project.', notFound: true });
  /** @param {import('../../rules/decision.js').Decision} d */
  const refused = (d) => ({ error: d.forAgent(), refused: true, reason: d.rule ?? d.constant });

  /**
   * The gateway's plugin for a machine: the built plugin with that machine's
   * settings written in: its id, a new secret of its own (kept hashed), and
   * the port it finds the plugin API on from there (this PC's own port;
   * another machine reaches it at ROJO_MANAGER_PORT through its app).
   * @param {string} built the built plugin's text @param {string} machine @param {boolean} remote
   */
  const gatewayPlugin = async (built, machine, remote) => pluginModel({
    port: remote ? ROJO_MANAGER_PORT : (manager?.port() ?? managerPort ?? ROJO_MANAGER_PORT) || ROJO_MANAGER_PORT,
    machine,
    secret: await pluginSecrets.issue(machine),
  }, built);

  /**
   * Installs the Studio plugin on a machine: the gateway's one plugin (Rojo
   * built in), written for that machine; no other file in the plugins folder
   * is touched. This PC (the default, or a machine that is not remote) by
   * writing the file; a machine paired by code through its app, over the
   * device link (install.js).
   * @param {{machine?: *}} [o] @returns {Promise<{installed: string, machine: string|null}|{error: string}>}
   */
  async function installPlugin({ machine } = {}) {
    const file = pluginFileToInstall();
    if (!file || !fs.existsSync(file)) {
      return { error: "The gateway's plugin is not built (npm run build:plugin)." };
    }
    const id = machine == null || machine === '' ? null : String(machine);
    const backend = id ? router.backends?.get(id) : null;
    if (id && !backend) return { error: `Unknown machine '${id}'.` };
    const name = ROJO_GATEWAY_PLUGIN_FILE_NAME;
    const what = "the gateway's Studio plugin";
    /** @param {string} where @param {boolean} remote @returns {Promise<Buffer>} */
    const bytesFor = async (where, remote) => Buffer.from(await gatewayPlugin(fs.readFileSync(file, 'utf8'), where, remote), 'utf8');
    if (!backend?.remote) {
      const where = id ?? router.hub?.() ?? '';
      const { installed: destination } = await writePluginFiles({ dir: deps.pluginsDir ?? pluginsFolder(deps.env), name, bytes: await bytesFor(where, false) });
      activity.event({ type: 'rojo', ...(id ? { machine: id } : {}), message: `installed ${what} at ${destination}` });
      if (where) updates.recordInstall(where);
      return { installed: destination, machine: where || null };
    }
    const remoteId = /** @type {string} */ (id);
    /** @param {*} e */
    const failed = (e) => ({ error: `Installing the Rojo plugin on '${id}' failed: ${e instanceof Error ? e.message : e}` });
    /** @type {import('./install.js').Installed} */
    let out;
    if (backend.machine?.transport?.kind === 'device') {
      // A machine paired by code: its app writes the file there.
      if (!deps.devices) return { error: `The gateway has no device link, so it cannot reach '${id}' to install the Rojo plugin.` };
      try {
        out = await installOverDeviceLink({ devices: deps.devices, machine: remoteId, name, bytes: await bytesFor(remoteId, true) });
      } catch (e) { return failed(e); }
    } else {
      return { error: `'${id}' is not paired with its app, so the gateway can't install the Rojo plugin there.` };
    }
    activity.event({ type: 'rojo', machine: remoteId, message: `installed ${what} on '${id}' at ${out.installed}` });
    updates.recordInstall(remoteId);
    return { installed: out.installed, machine: remoteId };
  }

  /**
   * The build a running plugin swaps in without a Studio restart (ROJO_GATEWAY_PLUGIN_SWAP, POST /api/plugin/code): the
   * same file an install writes for that machine, minus the secret (the plugin keeps its own).
   * @param {string|null} machine @returns {Promise<{model: string}|{error: string, notFound?: boolean}>}
   */
  async function pluginCode(machine) {
    const file = pluginFileToInstall();
    if (!ROJO_GATEWAY_PLUGIN_SWAP || !file || !fs.existsSync(file)) return { error: 'This gateway has no plugin build to swap in.', notFound: true };
    if (!machine) return { error: 'Which machine asks is unknown.', notFound: true };
    const remote = Boolean(router.backends?.get(machine)?.remote);
    const port = remote ? ROJO_MANAGER_PORT : (manager?.port() ?? managerPort ?? ROJO_MANAGER_PORT) || ROJO_MANAGER_PORT;
    return { model: swapModel({ port, machine }, fs.readFileSync(file, 'utf8')) };
  }

  /** A project on another machine: that machine's app must run Rojo there. @param {string} host @param {*} projectPath @param {boolean} start */
  async function addOn(host, projectPath, start) {
    const procs = remoteFor(host);
    if ('error' in procs) return { error: procs.error, ...(router.backends?.get(host) ? {} : { notFound: true }) };
    return projects.addRemote(host, projectPath, { start });
  }

  // The "Host a Rojo project here" picker (picker.js): the hub reads its own
  // disk; a machine paired by code has its app read its own (rojo.picker.*).
  const picker = createPicker({
    hub: () => router.hub?.() ?? null,
    host: (machine) => {
      if (machine && machine === router.hub?.()) return { kind: 'local', os: deps.pickerOs ?? hubOs(), home: deps.pickerHome ?? hubHome() };
      const backend = router.backends?.get(machine);
      if (backend?.remote && backend.machine?.transport?.kind === 'device') {
        const lacks = appLacks(machine, [...ROJO_HOST_METHODS, ...ROJO_PICKER_METHODS]);
        if (lacks) return { error: lacks };
        const os = deviceOs(backend);
        if (!os) return { error: `The OS of '${machine}' is unknown: set the machine's OS in Settings.` };
        const devices = /** @type {NonNullable<RojoDeps['devices']>} */ (deps.devices);
        return { kind: 'device', os, call: (method, params, o) => devices.call(machine, method, params, o) };
      }
      const procs = remoteFor(machine);
      return { error: 'error' in procs ? procs.error : `'${machine}' can't be reached through its app.`, ...(backend ? {} : { notFound: true }) };
    },
    projects: () => projects.list(),
    folders: (machine) => /** @type {string[]} */ (rules.get('rojo.picker.folders', { machine }) ?? []),
    activity, run: deps.run, dataDir, now,
  });

  // ------------------------------------------------------------ a project's places (Projects' Open in Studio)

  /** The last name seen for each place, from its windows: a place that is closed keeps its name. @type {Map<number, string>} */
  const placeNames = new Map();

  /**
   * A project's places (its servePlaceIds), each with its name and the
   * Studios that have it open, hub first. Test copies, play sessions and start
   * pages don't count as open.
   * @param {{name: string, placeIds?: number[]|null}} pub a project as projects.publicProject gives it
   */
  function placesOf(pub) {
    const ids = (pub.placeIds ?? []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
    if (!ids.length) return [];
    const hub = router.hub?.() ?? null;
    // Only machines whose link is up (HEALTH_MAP_WINDOWS_NEED_LINK): a window remembered from before a drop opens nothing.
    const rows = sync.reachable().filter((s) => !s.testCopy && s.owner !== 'playSession' && s.owner !== 'startPage' && s.noPlaceOpen !== true);
    return ids.map((placeId) => {
      const windows = rows.filter((s) => sync.windowPlaceId(s) === placeId).map((s) => ({
        target_studio_id: s.target_studio_id, machine: s.machine, machineLabel: router.backends?.get(s.machine)?.label ?? s.machine, name: sync.windowName(s),
      })).sort((a, b) => Number(b.machine === hub) - Number(a.machine === hub) || a.target_studio_id.localeCompare(b.target_studio_id));
      const seen = windows.find((w) => w.name)?.name;
      if (seen) placeNames.set(placeId, seen);
      return {
        placeId,
        name: placeNames.get(placeId) ?? (ids.length === 1 ? pub.name : `Place ${placeId}`),
        open: windows.length > 0,
        openOnHub: windows.some((w) => w.machine === hub),
        starting: Boolean(hub && deps.isOpening?.(hub, placeId)),
        windows,
      };
    });
  }

  /**
   * Projects' Open: opens one of a project's places in Studio on the machine the
   * user picked (the hub when none), through open_place's launcher (its launch
   * gap, sign-in check and never-open-twice), as the user: the window is their
   * own Studio, so agent-only rails (studio.launch.placesAgentsCantOpen) never
   * hold it. A place already open there is answered with that window instead.
   * @param {string} id @param {{placeId?: *, machine?: *}} body
   */
  async function openPlace(id, body = {}) {
    const project = byId(id);
    if (!project) return unknown();
    const pub = projects.publicProject(project);
    const places = placesOf(pub);
    // No placeId: the project's only place.
    const placeId = body.placeId == null || body.placeId === '' ? (places.length === 1 ? places[0].placeId : NaN) : Number(body.placeId);
    if (!Number.isSafeInteger(placeId) || placeId <= 0) return { error: places.length ? "Give placeId: one of the project's places." : `${pub.name} has no places (servePlaceIds) to open.` };
    const place = places.find((p) => p.placeId === placeId);
    if (!place) return { error: `Place ${placeId} is not one of ${pub.name}'s places.` };
    const hub = router.hub?.() ?? null;
    const asked = body.machine == null || body.machine === '' ? null : String(body.machine);
    if (asked && !router.backends?.has?.(asked)) return { error: `No machine '${asked}'.` };
    const machine = asked ?? hub;
    if (!machine) return { error: 'The gateway has no hub machine to open it on.' };
    const base = { placeId, name: place.name, machine };
    const there = place.windows.find((w) => w.machine === machine);
    if (there) return { ok: true, outcome: 'already_open', alreadyOpen: true, ...base, target_studio_id: there.target_studio_id };
    if (!deps.openPlace) return { error: 'Opening places is not available here.' };
    // wait_seconds 0: answer once the launch is decided; the dashboard sees it connect in the project list.
    const out = await deps.openPlace({ machine, place_id: placeId, wait_seconds: 0 });
    if (out?.status === 'connected') return { ok: true, outcome: 'already_open', alreadyOpen: true, ...base, target_studio_id: out.target_studio_id };
    if (out?.status === 'starting') {
      activity.event({ type: 'open-place', by: 'you', machine, message: `opened ${place.name} (place ${placeId}) of ${pub.name} from the dashboard` });
      return { ok: true, outcome: 'starting', alreadyOpen: false, ...base, message: out.message ?? '' };
    }
    const outcome = out?.status === 'refused' ? 'refused' : out?.status === 'open_without_mcp' ? 'open_without_mcp' : 'failed';
    return {
      ok: false, outcome, ...base, error: out?.message ?? `Could not open place ${placeId}.`,
      ...(outcome === 'refused' ? { refused: true, reason: out?.reason ?? 'launches.STUDIO_LAUNCH_VALIDATE_ARGS' } : {}),
    };
  }

  /** Windows whose plugin the plugin API refused lately (an old plugin): fullId → when (ROJO_PLUGIN_OLD_WINDOW_SEEN_MS). @type {Map<string, number>} */
  const oldPlugins = new Map();
  /** Windows a connect found with no gateway plugin running, on a machine it is installed on (ROJO_PLUGIN_NOT_LOADED): fullId → when. @type {Map<string, number>} */
  const notLoaded = new Map();
  /**
   * A connect's error, said plainly (ROJO_PLUGIN_NOT_LOADED): no plugin running in a window on a machine the gateway
   * installed it on means the window needs a restart, not an install. Marks the window for Devices and the next Move here.
   * @param {string} fullId @param {string} error @returns {{error: string, reason?: string, technical?: string}}
   */
  function explainConnect(fullId, error) {
    const machine = fullId.slice(0, Math.max(0, fullId.indexOf(':')));
    if (!ROJO_PLUGIN_NOT_LOADED || !error.includes(ROJO_PLUGIN_MISSING_TEXT) || !updates.installedOn(machine)) return { error };
    const rows = sync.snapshot();
    const listed = new Set(rows.map((r) => r.target_studio_id));
    for (const id of notLoaded.keys()) if (!listed.has(id)) notLoaded.delete(id);
    if (!notLoaded.has(fullId)) {
      const row = rows.find((r) => r.target_studio_id === fullId);
      activity.event({ type: 'rojo', machine, studio: fullId, message: `${(row && sync.windowName(row)) || fullId}: the gateway's plugin isn't running in this window (it is installed on this machine); restart the window to load it` });
    }
    notLoaded.set(fullId, now());
    return { error: ROJO_PLUGIN_NOT_LOADED_TEXT, reason: 'pluginRestart', technical: error };
  }
  const api = {
    list: () => projects.list(),
    /** Every project, each with its places (placesOf): the dashboard's list (the plugin API keeps list(), with no other machines' windows). */
    listWithPlaces: () => projects.list().map((p) => ({ ...p, lastSyncedAt: syncedAt(p), places: placesOf(p) })),
    openPlace,
    summary: () => ({ ...projects.summary(), machines: sync.syncMachines() }),
    /**
     * Adds a project on this PC (answered at once), or (machine: another
     * machine) one whose folder is there, answered once that machine has
     * been asked: its server then runs there, through its app.
     * @param {{projectPath?: *, start?: boolean, machine?: *}} o
     */
    add({ projectPath, start = false, machine }) {
      const host = machine == null || machine === '' ? null : String(machine);
      /** @param {*} out */
      const answer = (out) => {
        // The picker's Recent list remembers every project added, removed or not since.
        if (out.project) picker.remember(out.project.machine ?? host ?? router.hub?.() ?? '', out.project);
        return out.refusal ? refused(out.refusal) : out;
      };
      if (host && host !== router.hub?.()) return addOn(host, projectPath, start).then(answer);
      return answer(projects.add(projectPath, { start }));
    },
    /** The picker on a machine: its recent and found projects. @param {string} machine */
    pickerDetect: (machine) => picker.detect(String(machine ?? '')),
    /** The picker's autocomplete: one folder on a machine. @param {string} machine @param {*} dir */
    pickerList: (machine, dir) => picker.list(String(machine ?? ''), dir),
    /**
     * Clones a git link on a machine (picker.js clone), then adds its project
     * file there and starts it, as an add with start does. Several project
     * files: the answer lists them for the window to pick one. None: the
     * answer says where the clone is.
     * @param {string} machine @param {*} url
     */
    async cloneAndHost(machine, url) {
      const out = await picker.clone(String(machine ?? ''), url);
      if ('error' in out) return out;
      if (out.projects.length !== 1) return { cloned: out.dir, projects: out.projects };
      const added = await api.add({ projectPath: out.projects[0], start: true, machine });
      return { cloned: out.dir, projects: out.projects, ...added };
    },
    /** The machine a project's server runs on when it is not this PC, else null. @param {string} id */
    remoteHost(id) {
      const project = byId(id);
      return project && projects.isRemote(project) ? project.host : null;
    },
    /** Whether a project's server runs or is wanted (removing it stops a server). @param {string} id */
    serving(id) {
      const project = byId(id);
      return Boolean(project && (project.pid || project.desiredRunning || project.state !== 'stopped'));
    },
    /** The gateway's mode (GATEWAY_MODE): the plugin API refuses starting servers while it only watches. */
    mode: () => /** @type {string} */ (router.mode ?? 'full'),
    /** Whether the hub gave this machine 'Can manage Rojo projects', for its Studio plugin. @param {string} machine */
    mayManage: (machine) => rules.get('devices.canManageRojo', { machine }) === true,
    /** The hub's machine id: the plugin API serves other machines' plugins only the panel's routes. */
    hub: () => /** @type {string|null} */ (router.hub?.() ?? null),
    /** The machine whose window holds a project's lease, or null. @param {string} id */
    holderMachine: (id) => leases.holderOf(id)?.machine ?? null,
    /** The gateway's own plugin (pluginApi.js). */
    plugin,
    /** The machines' plugin secrets: the plugin API checks every request's (manager.js). */
    pluginSecrets,
    /** @param {string} id @param {'start'|'stop'|'restart'} action */
    async act(id, action) {
      const project = byId(id);
      if (!project) return unknown();
      const d = action === 'stop' ? await projects.stop(project) : action === 'start' ? projects.setRunning(project, true) : await projects.restart(project);
      if (d) return 'error' in d ? d : refused(d);
      return { project: projects.publicProject(project) };
    },
    /** @param {string} id */
    async remove(id) {
      const project = byId(id);
      if (!project) return unknown();
      if (!(await projects.remove(project))) return { error: project.detail ?? `Could not stop ${project.name}'s server.` };
      return { removed: project.id };
    },
    /** @param {string} id */
    logs(id) {
      const project = byId(id);
      if (!project) return unknown();
      // Its server's own log, and its lines in the Rojo sync log (the Projects drawer's Log window).
      const syncFile = dataDir ? path.join(dataDir, 'logs', DATA_LOGS_ROJO_SYNC_FILE) : null;
      const sync = syncLogLines(syncFile, project, { limit: ROJO_LOG_SYNC_LINES, bytes: ROJO_LOG_SYNC_READ_BYTES });
      return { project: projects.publicProject(project), lines: projects.logLines(project), logPath: project.logPath, sync, syncLogPath: syncFile };
    },
    /**
     * The Projects drawer's grey line: the git branch its folder is on (read from .git/HEAD there), its last sync and
     * port (the dashboard shows the port only when something is wrong).
     * @param {string} id
     */
    async info(id) {
      const project = byId(id);
      if (!project) return unknown();
      let branch = null;
      try {
        if (projects.isRemote(project)) {
          const procs = remoteFor(/** @type {string} */ (project.host));
          if (!('error' in procs)) branch = await gitBranch(project.folderPath, (f) => procs.read(f).catch(() => null), hostPaths(project.folderPath));
        } else {
          branch = await gitBranch(project.folderPath, readLocal, path);
        }
      } catch { branch = null; }
      return { id: project.id, branch, lastSyncedAt: syncedAt(project), port: project.port ?? null };
    },
    /**
     * Opens a project's folder in the file browser of the machine that hosts it: Explorer or Finder on the hub, or
     * through the app on a machine paired by code.
     * @param {string} id
     */
    async reveal(id) {
      const project = byId(id);
      if (!project) return unknown();
      const where = project.host ?? router.hub?.() ?? null;
      try {
        if (projects.isRemote(project)) {
          const procs = remoteFor(/** @type {string} */ (project.host));
          if ('error' in procs) return { error: procs.error };
          await procs.reveal(project.folderPath);
        } else {
          await (deps.reveal ?? ((/** @type {string} */ f) => revealOnThisPc(hubOs(), f)))(project.folderPath);
        }
      } catch (e) {
        return { error: `Could not open ${project.name}'s folder${where ? ` on '${where}'` : ''}: ${e instanceof Error ? e.message : e}` };
      }
      activity.event({ type: 'rojo', ...(where ? { machine: where } : {}), message: `opened ${project.name}'s folder (${project.folderPath})` });
      return { opened: project.folderPath, machine: where };
    },
    /** @param {string} id */
    clearLogs(id) {
      const project = byId(id);
      if (!project) return unknown();
      projects.clearLog(project);
      return { ok: true, lines: [] };
    },
    installPlugin,
    pluginCode,
    /** The picker: the windows a project could sync into. @param {string} id */
    windows(id) {
      if (!byId(id)) return unknown();
      return sync.candidates(id);
    },
    /** The picker's choice. @param {string} id @param {{action?: *, target_studio_id?: *}} body */
    async pick(id, body = {}) {
      if (!byId(id)) return unknown();
      // ROJO_PLUGIN_OLD_WINDOW_SEEN_MS: a window on an old plugin never syncs until it restarts.
      const old = typeof body.target_studio_id === 'string' && body.action !== 'disconnect' ? api.pluginProblem(body.target_studio_id) : null;
      // ROJO_PLUGIN_NOT_LOADED: reason 'pluginRestart', so the panel offers Restart for that window.
      if (old) return { ok: false, error: old.text, reason: old.reason === 'pluginNotLoaded' ? 'pluginRestart' : old.reason, refused: true };
      const out = await sync.pick(id, { action: body.action, target_studio_id: body.target_studio_id, timeoutSeconds: ROJO_CONNECT_TIMEOUT_SECONDS });
      if (out.ok) return out;
      const said = body.action === 'move' && typeof out.error === 'string' ? explainConnect(String(body.target_studio_id), out.error) : null;
      return { ...out, ...(said ?? {}), ...(out.reason || said?.reason ? { refused: true } : {}) };
    },
    /** The Devices map's rojo list. */
    map: () => sync.map().map((e) => ({ ...e, lastSyncedAt: e.state === 'removed' ? null : syncedAt({ id: e.project, lastSyncedAt: e.lastSyncedAt ?? null }) })),
    /** This window still runs an older plugin than the one on its machine: Devices shows ROJO_GATEWAY_PLUGIN_RESTART_TEXT. @param {string} fullId */
    pluginRestart: (fullId) => updates.restartNeeded(fullId),
    /**
     * The plugin API refused a request for no valid machine secret (ROJO_PLUGIN_OLD_WINDOW_SEEN_MS): the window it
     * names (its studioId, else the one listed window on its placeId) runs an old plugin. Answers that window, or null.
     * @param {{studioId?: *, placeId?: *}} body @returns {string|null}
     */
    pluginRefused(body) {
      const rows = sync.snapshot().filter((r) => r.owner !== 'playSession' && r.owner !== 'startPage' && r.noPlaceOpen !== true);
      const stamped = typeof body?.studioId === 'string' ? body.studioId : '';
      let id = stamped && rows.some((r) => r.target_studio_id === stamped) ? stamped : null;
      const placeId = Number(body?.placeId) || 0;
      if (!id && placeId > 0) {
        const same = rows.filter((r) => sync.windowPlaceId(r) === placeId);
        if (same.length === 1) id = same[0].target_studio_id;
      }
      if (id) oldPlugins.set(id, now());
      return id;
    },
    /** A request from this window passed the secret check: its plugin is current, and running. @param {*} studioId */
    pluginAccepted: (studioId) => { if (typeof studioId === 'string') { oldPlugins.delete(studioId); notLoaded.delete(studioId); } },
    /**
     * Devices' per-window problem: {reason: 'pluginNotLoaded', text} after a connect found no plugin running there
     * (ROJO_PLUGIN_NOT_LOADED), {reason: 'oldPlugin', text} while its plugin was refused lately, else null.
     * @param {string} fullId
     */
    pluginProblem(fullId) {
      const missedAt = notLoaded.get(fullId);
      // Its plugin reported since (sync.lastReportAt): it runs again.
      if (missedAt !== undefined && (sync.lastReportAt(fullId) ?? -1) > missedAt) notLoaded.delete(fullId);
      else if (missedAt !== undefined) return { reason: 'pluginNotLoaded', text: ROJO_PLUGIN_NOT_LOADED_TEXT };
      const at = oldPlugins.get(fullId);
      if (!at || now() - at > ROJO_PLUGIN_OLD_WINDOW_SEEN_MS) return null;
      return { reason: 'oldPlugin', text: ROJO_PLUGIN_OLD_WINDOW_SEEN_MS_TEXT };
    },
  };

  const manager = managerPort === null ? null : createManager({ api, activity, port: managerPort });

  // ------------------------------------------------------------ the tools

  const PROJECT_ARG = { type: 'string', description: 'Id, name, folder/name label or .project.json path, as rojo_projects lists it.' };
  /** Machines whose Studios may sync, quoted for descriptions. */
  const machineList = () => sync.syncMachines().map(quoted).join(' or ') || 'the hub PC';
  /** v2's "(remote machines have no Rojo)", when it is still true. */
  const othersNote = () => {
    const hub = router.hub();
    const others = router.enabled().filter((/** @type {*} */ b) => !maySync(rules, b.id, hub));
    if (!others.length) return '';
    return others.every((/** @type {*} */ b) => b.remote) ? ' (remote machines have no Rojo)' : ' (other machines have no Rojo)';
  };
  const exampleMachine = () => sync.syncMachines()[0] || router.hub() || 'machine';

  /** @param {*} raw */
  const target = (raw) => {
    const t = router.target(raw, 'rojo_connect'); // refuses a bad id or a machine that is off
    return { fullId: t.fullId, machine: t.machine };
  };

  /** @param {Record<string, *>} args */
  async function toolProject(args, { files } = {}) {
    const action = String(args.action || '');
    // The PC the caller runs on: its project goes first when several PCs have one of that name, and a path is there.
    const near = files?.device ?? null;
    const wait = () => clamp(args.wait_seconds, ROJO_CONNECT_START_WAIT_SECONDS, 0, ROJO_START_WAIT_MAX_SECONDS) * 1000;
    if (action === 'add') {
      if (!args.project_path) return reply({ error: 'add needs project_path: the absolute path of a .project.json on the PC you run on.' });
      // On another PC it is as writing there: that PC would serve the folder from then on.
      const at = files?.where(args.project_path, { write: true }) ?? { machine: null, path: args.project_path };
      const out = at.machine ? await addOn(at.machine, at.path, args.start === true) : projects.add(at.path, { start: args.start === true });
      if ('refusal' in out && out.refusal) throw new RuleRefusal(out.refusal);
      if (!('project' in out) || !out.project) return reply({ error: out.error });
      const project = /** @type {import('./projects.js').Project} */ (projects.find(out.project.id).project);
      if (args.start === true) await projects.waitRunning(project, wait());
      return reply({ ok: true, action, existing: Boolean(out.existing), project: projects.publicProject(project) });
    }
    const found = projects.find(args.project, near);
    if (found.error) return reply({ error: found.error });
    const project = found.project;
    if (action === 'remove') {
      if (!(await projects.remove(project))) return reply({ error: project.detail ?? `Could not stop ${project.name}'s server.` });
      return reply({ ok: true, action, removed: project.id, name: project.name });
    }
    if (action === 'stop') {
      const failed = await projects.stop(project);
      if (failed) return reply(failed);
      return reply({ ok: true, action, project: projects.publicProject(project) });
    }
    if (action === 'start' || action === 'restart') {
      const d = action === 'start' ? projects.setRunning(project, true) : await projects.restart(project);
      if (d && 'error' in d) return reply(d);
      if (d) throw new RuleRefusal(d);
      const running = await projects.waitRunning(project, wait());
      /** @type {Record<string, *>} */
      const value = { ok: running, action, project: projects.publicProject(project) };
      if (!running) value.error = `${project.name} is ${project.state}${project.detail ? `: ${project.detail}` : ''}. Recent log: ${projects.errorLog(project).join(' | ')}`;
      return reply(value, !running);
    }
    return reply({ error: `Unknown action '${action}'. Use add, remove, start, stop or restart.` });
  }

  /**
   * The Restart button reopened a window's place (ROJO_CONNECT_CARRY_ON_RESTART): each project the closed window
   * synced is connected into the reopened one, unless another window took it meanwhile. A Decision each. Studio lists
   * a window before it runs its plugins, so while the gateway plugin isn't there yet the connect is tried again
   * (ROJO_CONNECT_CARRY_RETRY_MS apart, up to ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS).
   * @param {string} fromId @param {string} toId @param {{project: string, by: string}[]} held
   */
  async function carrySyncs(fromId, toId, held) {
    if (!ROJO_CONNECT_CARRY_ON_RESTART) return [];
    /** @type {{fullId: string, machine: string}} */
    let t;
    try { t = target(toId); } catch (e) {
      activity.event({ type: 'rojo', studio: toId, message: `Could not carry the Rojo syncs of ${fromId} to the reopened ${toId}: ${e instanceof Error ? e.message : e}` });
      return [];
    }
    const out = [];
    const until = now() + ROJO_CONNECT_CARRY_PLUGIN_WAIT_MS;
    for (const { project: id, by } of held) {
      const project = byId(id);
      if (!project) continue;
      /** @type {string|null} */
      let error = null;
      let taken = false;
      for (;;) {
        const holder = leases.holderOf(id);
        if (holder && holder.studioId !== fromId) { taken = true; break; } // taken since (or already here): theirs now
        if (holder) leases.release(id, fromId);
        try {
          const r = await sync.connect({ target: t, project, by, picked: by === 'user', timeoutSeconds: ROJO_FIRST_SYNC_SECONDS });
          error = r.error ?? null;
        } catch (e) {
          error = e instanceof RuleRefusal ? e.decision.summary : errorText(e);
        }
        // The reopened window's plugin is still starting: try again shortly, while there is time.
        if (!error || !error.includes(ROJO_PLUGIN_MISSING_TEXT) || now() + ROJO_CONNECT_CARRY_RETRY_MS > until) break;
        await sleep(ROJO_CONNECT_CARRY_RETRY_MS);
      }
      if (taken) continue;
      activity.decide({
        constant: 'rojo.ROJO_CONNECT_CARRY_ON_RESTART', action: error ? 'skip' : 'other', machine: t.machine, studio: toId,
        summary: error
          ? `Could not carry the Rojo sync of '${project.name}' from ${fromId} to the reopened ${toId}: ${error}. Connect it again with rojo_connect.`
          : `Carried the Rojo sync of '${project.name}' from ${fromId} to the reopened ${toId} after a restart`,
        detail: { project: id, from: fromId, to: toId, ...(error ? { error } : {}) },
      });
      out.push({ project: id, ok: !error, ...(error ? { error } : {}) });
    }
    return out;
  }

  /** @param {Record<string, *>} args @param {{forward?: import('./sync.js').Forward}} [callCtx] */
  async function toolConnect(args, callCtx = {}) {
    const action = args.action || 'connect';
    if (!['connect', 'disconnect', 'status'].includes(action)) return reply({ error: `Unknown action '${action}'. Use connect, disconnect or status.` });
    const named = typeof args.target_studio_id === 'string' && args.target_studio_id.trim() !== '';
    if (!named && action !== 'connect') return reply({ error: `${action} needs target_studio_id: the Studio to ${action === 'disconnect' ? 'disconnect' : 'ask'}.` });
    const timeoutSeconds = clamp(args.timeout_seconds, action === 'connect' ? ROJO_FIRST_SYNC_SECONDS : ROJO_CONNECT_TIMEOUT_SECONDS, ROJO_CONNECT_TIMEOUT_MIN_SECONDS, ROJO_CONNECT_TIMEOUT_MAX_SECONDS);
    const forward = callCtx.forward;
    if (action === 'connect') {
      const found = projects.find(args.project, callCtx.files?.device ?? null);
      if (found.error) return reply({ error: found.error });
      const project = found.project;
      const pub0 = projects.publicProject(project);
      /** @type {{fullId: string, machine: string}} */
      let t;
      if (named) t = target(args.target_studio_id);
      else {
        // ROJO_SYNC_PREFER_HUB_WINDOW: no window named. A project that already syncs stays where it is; else a Studio
        // of the game on the first machine in rojo.syncOrder that has one; none open: open it on the first machine.
        const holder = leases.holderOf(project.id);
        if (holder) return reply({ ok: true, action, target_studio_id: holder.studioId, project: pub0, note: `Already syncing into ${holder.label ?? holder.studioId}; left there.` });
        const picked = sync.preferredWindow(project);
        if (!picked) {
          const first = sync.syncOrder()[0] ?? router.hub() ?? 'the hub';
          const place = (pub0.placeIds ?? []).length ? `place_id ${pub0.placeIds[0]}` : "the game's place";
          return reply({ error: fill(ROJO_SYNC_PREFER_HUB_WINDOW_NONE_TEXT, { project: project.name, first, place }), project: pub0 });
        }
        t = target(picked.fullId);
        activity.decide({
          constant: 'rojo.ROJO_SYNC_PREFER_HUB_WINDOW', action: 'other', machine: t.machine, studio: t.fullId,
          summary: `Picked ${t.fullId} for the Rojo sync of '${project.name}' (sync order: ${sync.syncOrder().map(quoted).join(', ')})`,
          detail: { project: project.id, picked: t.fullId },
        });
      }
      const out = await sync.connect({ target: t, project, takeover: args.takeover === true, by: 'agent', timeoutSeconds, forward });
      const pub = projects.publicProject(project);
      const said = out.error ? explainConnect(t.fullId, out.error) : null;
      if (said) return reply({ error: said.reason ? `${t.fullId}: ${said.error}` : said.error, target_studio_id: t.fullId, project: pub, ...(out.previous ? { previous: out.previous } : {}) });
      const takenOver = out.lease.detail?.outcome === 'takenOver';
      return reply({ ok: true, action, target_studio_id: t.fullId, ...out.report, project: pub, ...(takenOver ? { notice: out.lease.forAgent(), previous: out.previous } : {}) });
    }
    const t = target(args.target_studio_id);
    // disconnect and status: the window's machine must be one that syncs.
    const hub = router.hub();
    if (!maySync(rules, t.machine, hub)) {
      throw new RuleRefusal(activity.decide({
        rule: 'rojo.maySync', action: 'refuse', machine: t.machine, studio: t.fullId,
        summary: `Refused rojo_connect ${action} on ${t.fullId}: Studios on '${t.machine}' may not sync`,
        detail: { machine: t.machine, syncMachines: sync.syncMachines().map(quoted).join(' or ') || 'none' },
      }));
    }
    if (action === 'disconnect') {
      const out = await sync.disconnect({ target: t, timeoutSeconds, forward });
      if (out.error) return reply({ error: out.error, target_studio_id: t.fullId });
      return reply({ ok: true, action, target_studio_id: t.fullId, ...out.report, released: out.released });
    }
    const out = await sync.status({ target: t, timeoutSeconds, forward });
    if (out.error) return reply({ error: out.error, target_studio_id: t.fullId });
    return reply({ ok: true, action, target_studio_id: t.fullId, ...out.report, syncing: sync.projectsOf(t.fullId) });
  }

  /** rojo.syncOrder for agents: "'win', then 'agent', 'den'". @param {string[]} ids */
  const orderWords = (ids) => [ids.slice(0, 1), ids.slice(1)].filter((g) => g.length).map((g) => g.map(quoted).join(', ')).join(', then ');

  const connectRules = () => [
    ROJO_CONNECT_AUTO_ACCEPT_INITIAL_SYNC ? "Starts the server if needed and accepts the initial sync itself, replacing the project's managed folders." : 'Starts the server if needed; the initial sync waits for a click in Studio.',
    "'disconnect' ends the session, 'status' reports it.",
    ROJO_CONNECT_ONE_PER_STUDIO ? 'One project per Studio: disconnect before connecting another.' : '',
    ROJO_CONNECT_EXCLUSIVE ? 'A project syncs to one Studio at a time: connecting another window is refused, naming the one that has it.' : '',
    ROJO_CONNECT_EXCLUSIVE && ROJO_CONNECT_TAKEOVER === 'onRequest' ? `takeover: true moves it here from a window the gateway opened${ROJO_CONNECT_KEEP_USER_STUDIO ? ", never from the user's own Studio" : ''}.` : '',
    ROJO_SYNC_PREFER_HUB_WINDOW && sync.syncOrder().length ? fill(ROJO_SYNC_PREFER_HUB_WINDOW_TEXT, { order: orderWords(sync.syncOrder()) }) : '',
  ].filter(Boolean).join(' ');

  const tools = [
    {
      name: 'rojo_projects',
      get description() { return `List the Rojo projects served for Studios on machine ${machineList()}${othersNote()}: id, name, label, path, port, state and any error, its server's pid and version, logPath (its server's log on the hub), and syncDown (a sync that dropped: its window, since, retrying, tries, needed, waitingPlay; else null); syncLogPath is the Rojo sync log on the hub. Sync one with rojo_connect.`; },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      readOnly: true,
      // logPath, syncDown and syncLogPath: what the dashboard no longer shows (the user 2026-12-15: "remove technical stuff").
      async handler() {
        const syncLogPath = dataDir ? path.join(dataDir, 'logs', DATA_LOGS_ROJO_SYNC_FILE) : null;
        const list = projects.list().map((p) => ({ ...p, logPath: byId(p.id)?.logPath ?? null, syncDown: sync.downOf(p.id) }));
        return reply({ ...projects.summary(), machines: sync.syncMachines(), syncLogPath, projects: list });
      },
    },
    {
      name: 'rojo_project',
      get description() { return `Add, remove, start, stop or restart a Rojo project served on the PC its files are on; started projects stay running until stopped. remove leaves its files untouched. ${ROJO_PROJECT_ASK_BEFORE_STOPPING_OTHERS_TEXT}`; },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'remove', 'start', 'stop', 'restart'] },
          project: PROJECT_ARG,
          project_path: { type: 'string', description: 'For add: absolute .project.json(c) path, on the PC you run on.' },
          start: { type: 'boolean', description: 'For add: start it too.' },
          wait_seconds: { type: 'number', description: `For start, restart or add with start: seconds to wait for the server to answer, 0-${ROJO_START_WAIT_MAX_SECONDS}. Default ${ROJO_CONNECT_START_WAIT_SECONDS}.` },
        },
        required: ['action'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {{files?: import('../../core/callerFiles.js').CallFiles}} [callCtx] */
      async handler(args, callCtx) { return toolProject(args ?? {}, callCtx); },
    },
    {
      name: 'rojo_connect',
      get description() { return `Live-sync a Rojo project into an open Studio on machine ${machineList()}${othersNote()}. ${connectRules()}`; },
      get inputSchema() {
        return {
          type: 'object',
          properties: {
            target_studio_id: { type: 'string', description: `A Studio on ${machineList()} (e.g. '${exampleMachine()}:<id>'). For connect, leave it out to let the gateway pick (needed for disconnect and status).` },
            project: PROJECT_ARG,
            action: { type: 'string', enum: ['connect', 'disconnect', 'status'], description: 'Default connect.' },
            timeout_seconds: { type: 'number', description: `For connect: seconds to wait, ${ROJO_CONNECT_TIMEOUT_MIN_SECONDS}-${ROJO_CONNECT_TIMEOUT_MAX_SECONDS}. Default ${ROJO_FIRST_SYNC_SECONDS}: it answers as soon as it is connected.` },
            takeover: { type: 'boolean', description: `For connect: move the project here from the window syncing it${ROJO_CONNECT_KEEP_USER_STUDIO ? " (only a window the gateway opened, never the user's own Studio)" : ''}. Default false.` },
          },
          required: [],
          additionalProperties: false,
        };
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {*} [callCtx] */
      async handler(args, callCtx) { return toolConnect(args ?? {}, callCtx); },
    },
  ];

  /**
   * The rules changed (Settings): every lease the rules would now refuse goes,
   * each a Decision naming the rule: Studios on its machine may no longer sync
   * (rojo.maySync), its host may no longer host (rojo.mayHost), or its link is
   * no longer allowed (rojo.links.allowed). The plugin in that window is told
   * to disconnect at its next report; the tunnels and relays go with the lease.
   * A link that merely can't reach now (no tailnet address, say) is not a rule
   * change and keeps its lease. @returns {string[]} the projects freed
   */
  function revalidateLeases() {
    const allowed = /** @type {string[]} */ (rules.get('rojo.links.allowed'));
    /** @type {string[]} */
    const freed = [];
    for (const { project: id, holder } of leases.list()) {
      if (!holder) continue;
      const project = projects.find(id).project;
      if (!project || project.id !== id) continue;
      const target = { fullId: holder.studioId, machine: holder.machine };
      // A lease by the user on a machine that syncs only what the user picks came from the dashboard's picker (nothing else may take one there).
      const no = sync.accessRefusal(project, target, { picked: holder.by === 'user' });
      const link = holder.link ?? 'thisPC';
      /** @type {import('../../rules/decision.js').DecisionInit|null} */
      const why = no?.rule ? no : link !== 'thisPC' && !allowed.includes(link)
        ? { rule: 'rojo.links.allowed', action: 'refuse', machine: holder.machine, summary: `its link '${link}' is no longer allowed`, detail: { link, links: allowed.join(', ') || 'none' } }
        : null;
      if (!why || !leases.release(id, holder.studioId)) continue;
      freed.push(id);
      activity.decide({
        ...why, action: 'refuse', machine: holder.machine, studio: holder.studioId,
        summary: `Stopped the Rojo sync of '${project.name}' in ${stripPlaceIdSuffix(holder.label) ?? holder.studioId} on '${holder.machine}' after a settings change: ${no?.rule ? no.summary : why.summary}`,
        detail: { ...(why.detail ?? {}), project: id, link },
      });
    }
    if (freed.length) leasesChanged();
    return freed;
  }

  /** @param {{quit?: boolean}} [o] */
  async function shutdown({ quit = false } = {}) {
    saveLeases();
    links.stop();
    await exports.stop();
    await projects.shutdown({ quit });
    await manager?.close();
  }

  /** The machine a project's files are on, or null for the hub. @param {string} id */
  const hostedOn = (id) => {
    const p = projects.find(id).project;
    return p && projects.isRemote(p) ? p.host : null;
  };

  return {
    name: 'rojo',
    tools,
    /** For open_test_copy and run_playtest (deps.projects): find a project by id, name, label or path; list() for run_playtest's 'all'. */
    projects: {
      /**
       * host: the machine the project's files are on, null for the hub; placeIds: the places it serves (servePlaceIds), or
       * null when none are known. A project on another machine has its folderPath and projectPath there, never on the hub's disk.
       * @returns {{id: string, name: string, host: string|null, folderPath: string, placeIds: number[]|null}[]}
       */
      list: () => projects.list().map((/** @type {*} */ p) => ({ id: p.id, name: p.name, host: hostedOn(p.id), folderPath: p.folderPath, placeIds: p.placeIds })),
      /** @param {*} query @param {string|null} [near] the PC its caller runs on (null: the hub) */
      find(query, near) {
        const found = projects.find(query, near);
        if (found.error) return { error: found.error };
        const p = projects.publicProject(found.project);
        return { project: { id: p.id, name: p.name, projectPath: p.projectPath, host: hostedOn(p.id), placeIds: p.placeIds } };
      },
    },
    servers: projects,
    /** Serving a test run's frozen code (exports.js), for run_playtest: copySync takes its id like a project's. */
    exports,
    /**
     * TEST_COPIES_ROJO_SYNC and sync_test_copy: a test copy's sync of a project (sync.copySync), by project id. Only a
     * gateway test copy (deps.testCopyOf kind 'test') of that project, of one of the project's own places (placeRefusal):
     * anything else is refused ({ok: false, refused: true}) before the window is asked anything. A project whose Rojo
     * server is not running is skipped ({ok: false, skipped: true}): nothing is started for a copy.
     * @param {string} projectId @param {string} targetStudioId @param {number} placeId the copy's source place @param {number} timeoutSeconds
     * @returns {Promise<import('./sync.js').CopySyncResult|{ok: false, skipped: true, error: string}>}
     */
    async copySync(projectId, targetStudioId, placeId, timeoutSeconds) {
      const found = projects.find(projectId);
      const p = 'project' in found ? found.project : null;
      if (!p || p.id !== projectId) return { ok: false, error: found.error ?? `no Rojo project '${projectId}'` };
      const copy = deps.testCopyOf?.(targetStudioId) ?? null;
      if (copy?.kind !== 'test') return { ok: false, refused: true, error: fill(ROJO_SYNC_TEST_COPIES_ONLY_TEXT, { window: targetStudioId }) };
      if (copy.project && copy.project !== p.name) return { ok: false, refused: true, error: `${targetStudioId} is a test copy of ${copy.project}, not ${p.name}` };
      const wrongPlace = placeRefusal({ name: p.name, placeIds: projects.publicProject(p).placeIds }, placeId);
      if (wrongPlace) return { ok: false, refused: true, error: wrongPlace };
      const state = projects.publicProject(p).state;
      // Nothing on disk for Rojo to bring: the saved place is all the code there is.
      if (state !== 'running' && !projects.mapsFiles(p)) return { ok: false, skipped: true, nothing: true, error: `${p.name}'s project file maps no files` };
      if (state !== 'running') return { ok: false, skipped: true, error: `${p.name}'s Rojo server is ${state ?? 'not running'}` };
      const machine = targetStudioId.slice(0, Math.max(0, targetStudioId.indexOf(':')));
      return sync.copySync({ target: { fullId: targetStudioId, machine }, project: p, placeId, timeoutSeconds });
    },
    /** Each machine's plugin secret: machineOf(secret) names the machine a request comes from (ROJO_PLUGIN_SECRET_HEADER), for the plugin API and a relay in front of `rojo serve`. */
    pluginSecrets,
    leases,
    sync,
    links,
    api,
    manager,
    /** Keeping every machine's plugin current (pluginUpdates.js). */
    updates,
    /** Frees leases whose windows have been gone too long (also every polling pass). */
    sweepLeases: () => sync.sweep(),
    revalidateLeases,
    /** A Studio left its machine's list (studios.onGone): its projects are freed after the grace period, each a Decision. */
    onStudioGone: (/** @type {string} */ fullId) => sync.onStudioGone(fullId),
    /** The Studios feature's rojoProjectsOf hook. */
    rojoProjectsOf: (/** @type {string} */ fullId) => sync.projectsOf(fullId),
    /** The syncs a window holds and who started each (the Restart button reads them before it closes the window). @param {string} fullId */
    syncsHeld: (fullId) => leases.save().filter((l) => l.studioId === fullId).map((l) => ({ project: l.project, by: l.by })),
    carrySyncs,
    async start() {
      links.start();
      await projects.start();
      await exports.start();
      loadLeases();
      noteSyncs();
      // The tunnels and serve addresses the kept leases need (tunnels end with the gateway).
      await links.reconcile(leases.list());
      await manager?.listen();
    },
    /** A gateway restart: servers keep running for the next gateway to adopt. */
    async stop() { await shutdown({ quit: false }); },
    /** The app quitting: quit: true also stops every server (ROJO_STOP_ON_QUIT). */
    shutdown,
  };
}
