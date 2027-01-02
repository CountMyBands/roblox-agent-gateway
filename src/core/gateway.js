// @ts-check
// Puts the pieces together: the rules (with the user's values from the data
// folder), the activity feed, one Backend per machine, the router, the
// feature modules (the gateway's own tools), the dashboard API and the MCP
// endpoint.
//
// Features are created in dependency order: secrets → studios → playtests →
// signIn → launch → rojo → testCopies → uploads → transfer → images →
// scripted → status. Each gets {rules, activity, router, machines, dataDir,
// now?, deps}; what one feature needs from another is passed in deps or
// filled in afterwards with setHooks (hooks are read at call time, so the
// order of wiring is free).
//
// Each machine's OS side (list Studio processes, launch, end, write places,
// read sign-in logs and captures) goes through a place host. The real ones
// (src/machines/hosts/) start processes only through deps.run, which only a
// real entry point passes (bin/dev.mjs: createProcessRunner()); tests pass
// fakes (deps.placeHost) or nothing, and nothing then reaches a machine.
//
// Quitting: close() stops the features but leaves the Rojo servers running,
// so the next gateway (an update or restart) adopts them. When the app
// really quits, its quit path calls features.rojo.shutdown({quit: true})
// first, which stops every server (ROJO_STOP_ON_QUIT), and then close().
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../rules/catalog/index.js';
import { RuleStore } from '../rules/store.js';
import { Activity } from './activity.js';
import { createCallHistory } from './history.js';
import { createActivityLog, isDeviceEntry, isRojoEntry } from './activityLog.js';
import { createPipelineLog } from './pipelineLog.js';
import { DATA_DEVICE_ROUTES_FILE, DATA_LOGS_DEVICES_FILE, DATA_LOGS_DEVICES_MAX_BYTES, DATA_LOGS_ROJO_SYNC_FILE, DATA_LOGS_ROJO_SYNC_MAX_BYTES } from '../constants/data.js';
import { Backend } from '../machines/backend.js';
import { createStudioMcpResolver } from '../machines/studioMcpPath.js';
import { createEndLeftovers } from '../machines/leftoverStudioMcp.js';
import { createLinkLog } from '../machines/linkLog.js';
import { createLinkSnapshot } from '../machines/linkSnapshot.js';
import { Router, machineBasics } from './router.js';
import { startServer } from './server.js';
import { stopStep } from './stopStep.js';
import { apiRouter } from './api.js';
import { signInShown } from './tray.js';
import { createAuth, loadAdminToken } from './auth.js';
import { createAgentAccess } from './agentAccess.js';
import { createPeople } from './people.js';
import { errorText } from './text.js';
import { createDeviceSwitches } from './deviceSwitches.js';
import { createCallerFiles } from './callerFiles.js';
import { createMachineRegistry, deviceTransport, migrateToAppLink, toAppLink } from '../machines/registry.js';
import { formerIdsOf } from '../machines/machineId.js';
import { createPairing } from '../machines/pairing.js';
import { createDeviceLink } from '../machines/deviceLink.js';
import { StaleLinks } from '../machines/staleLinks.js';
import { createAgentEndpoint, heldReply } from './agentEndpoint.js';
import { ownerOf } from './clients.js';
import { createToolListWatch } from './toolListChanged.js';
import { createRulesApplier } from './rulesApplied.js';
import { RojoLeases } from './rojoLease.js';
import { createSecretStore } from '../secrets/index.js';
import { createHubCert } from '../tls/hubCert.js';
import { undoStep } from '../features/launch/unsaved.js';
import { createFeature as createStudios } from '../features/studios/index.js';
import { createFeature as createPlaytests } from '../features/playtests/index.js';
import { createFeature as createSignIn } from '../features/signIn/index.js';
import { createFeature as createLaunch } from '../features/launch/index.js';
import { createFeature as createTestCopies } from '../features/testCopies/index.js';
import { playSessionsOf } from './testCopy.js';
import { createFeature as createUploads } from '../features/uploads/index.js';
import { createKeys } from '../features/keys/index.js';
import { createFeature as createTransfer } from '../features/transfer/index.js';
import { createDeviceHealth } from '../features/deviceHealth/index.js';
import { machineFacts } from '../features/devices/facts.js';
import { createFeature as createImages } from '../features/images/index.js';
import { createFeature as createRojo } from '../features/rojo/index.js';
import { createFeature as createScripted } from '../features/scripted/index.js';
import { createFeature as createBlender } from '../features/blender/index.js';
import { createFeature as createDeviceLoad } from '../features/deviceLoad/index.js';
import { createFeature as createStatus } from '../features/status/index.js';
import { createFeature as createSetup } from '../features/setup/index.js';
import { createFeature as createProblems } from '../features/problems/index.js';
import { createProblemStore } from '../features/problems/store.js';
import { createFeature as createDeviceTools } from '../features/devices/index.js';
import { createFeature as createSettingsTools } from '../features/settings/index.js';
import { createFeature as createAgentTools } from '../features/agentAccess/index.js';
import { createSettings } from './settings.js';
import { createProcessListCache, osOf, realPlaceHosts, studioLogPlaceReader, studioProcessLister } from '../machines/placeHost.js';
import { MACHINES_NAME_PATTERN } from '../constants/machines.js';
import { DEVICES_TAILNET_HOST_FILE } from '../constants/devices.js';
import { SECRETS_STORE } from '../constants/accounts.js';
import { UPLOADS_BATCH_MAX_ITEMS } from '../constants/uploads.js';
import { APP_UPDATE_NAMES_SYNCS_IN_PLAY, APP_UPDATE_SYNCS_IN_PLAY_EVERY_MS } from '../constants/app.js';

/**
 * @typedef {import('../machines/backend.js').Machine} Machine
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../secrets/index.js').SecretStore} SecretStore
 *
 * @typedef {object} GatewayDeps  injectable OS, network and Roblox adapters (tests pass fakes; all optional)
 * @property {SecretStore} [secrets]          default: SECRETS_STORE (the OS keychain, through deps.safeStorage)
 * @property {*} [safeStorage]                Electron's safeStorage, for the OS keychain
 * @property {(machine: string, backend: *) => import('../machines/placeHost.js').PlaceHost|null} [placeHost]  each machine's OS side (tests: FakePlaceHost); default: the real hosts when run is given
 * @property {import('../machines/hosts/common.js').Run} [run]  the process runner the real place hosts use (hosts/run.js createProcessRunner()).
 *   Only real entry points (bin/dev.mjs) pass it, never tests. Without it (and without placeHost) every place host method refuses (NotYetPorted) and nothing starts a process.
 * @property {typeof fetch} [fetch]           Roblox (universe lookups, place downloads, uploads)
 * @property {(ms: number, signal?: AbortSignal) => Promise<void>} [sleep]
 * @property {() => number} [now]
 * @property {{find: (project: string, near?: string|null) => {project: {id: string, name: string, projectPath: string}}|{error: string}, list?: () => {id: string}[]}} [projects]
 *   the projects open_test_copy and run_playtest find; default: the Rojo feature's (rojo.projects)
 * @property {Partial<Record<'studios'|'playtests'|'signIn'|'launch'|'rojo'|'testCopies'|'uploads'|'transfer'|'images'|'devices'|'scripted'|'status'|'agentAccess', Record<string, *>>>} [features]  per-feature deps, merged last
 * @property {{start?: (b: Backend) => void, randomCode?: () => string, now?: () => number}} [addMachines]
 *   Add a machine (machines/registry.js, pairing.js): start connects a new machine (default Backend.start; tests pass a no-op);
 *   randomCode, now: tests' known pairing code and clock
 * @property {{timing?: import('../machines/deviceLink.js').Timing, run?: import('../machines/hosts/common.js').Run, skipTailnet?: {constant: string, why: string}}} [devices]  the device link (machines/deviceLink.js): tests pass shorter heartbeats;
 *   run: the process runner for the Tailscale CLI (tests and the demo pass a fake; default deps.run);
 *   skipTailnet: never publish the device port on the tailnet, and why (a dev run beside a live gateway: besideOptions())
 */

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
export const VERSION = (() => { try { return String(JSON.parse(fs.readFileSync(PKG, 'utf8')).version); } catch { return 'dev'; } })();

/**
 * Reads a machines file: a JSON list of machines (or {machines: [...]}) in
 * the shape the v2 import produces: {id, label?, enabled?, os?, formerIds?, transport: {kind, command, args?, env?}}.
 * A machine paired by code has transport.kind 'device' and no command (machines/pairing.js). A machine still written
 * as reached over SSH is read as one reached through its app (MACHINES_APP_LINK_ONLY; createGateway rewrites the file).
 * @param {string} file @returns {Machine[]}
 */
export function loadMachines(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(data) ? data : data?.machines;
  if (!Array.isArray(list)) throw new Error(`${file}: expected a list of machines, or {"machines": [...]}`);
  return list.map((raw, i) => {
    const m = toAppLink(raw);
    const device = m?.transport?.kind === 'device';
    if (!m || typeof m.id !== 'string' || (!device && typeof m.transport?.command !== 'string')) throw new Error(`${file}: machine ${i + 1} needs an id and transport.command`);
    return {
      id: m.id, label: typeof m.label === 'string' ? m.label : '', enabled: m.enabled !== false,
      ...(m.os === 'windows' || m.os === 'mac' ? { os: m.os } : {}),
      // Ids it had before a rename (machines/rename.js): agents' calls naming one are refused with the new id (MACHINES_OLD_ID_REFUSED).
      ...(formerIdsOf(m).length ? { formerIds: formerIdsOf(m) } : {}),
      transport: device ? deviceTransport() : { kind: 'local', command: String(m.transport.command ?? ''), args: Array.isArray(m.transport.args) ? m.transport.args.map(String) : [], env: m.transport.env && typeof m.transport.env === 'object' ? m.transport.env : {} },
    };
  });
}

/**
 * @param {{machines: Machine[], machinesFile?: string|null, dataDir: string, port?: number, devicePort?: number|null, registry?: Registry, mode?: 'observe'|'full', deps?: GatewayDeps}} o
 *   port overrides the port rules (tests pass 0); mode overrides GATEWAY_MODE (tests pass 'full'); deps: see GatewayDeps
 *   machinesFile: where Add a machine writes new machines (the file `machines` came from); without it they last for this run
 *   devicePort: where machines paired by code connect (deviceLink.js resolveDevicePort(); tests 0); null (default) = no device port
 * @param {{desktop?: () => *, releases?: import('../../app/releases.js').Releases|null, onListening?: (port: number) => void}} [shell]  what the app shell (app/shell.js) adds:
 *   desktop: its own alert for GET /api/status and /api/tray (the doorway down); releases: the hub's release relay for devices (/api/updates);
 *   onListening: told once the gateway takes calls, before the rest of its start (APP_STARTUP_LIMIT_TO_LISTENING)
 */
export async function createGateway({ machines, machinesFile = null, dataDir, port, devicePort = null, registry, mode, deps = {} }, shell = {}) {
  const rules = registry ?? createRegistry();
  const store = new RuleStore(dataDir, rules);
  // Agent calls are saved in <data>/history.jsonl, so History survives a restart (DATA_HISTORY_LIMIT).
  // Rojo sync activity (every 'rojo' line and rojo.* Decision) is also kept in <data>/logs/rojo-sync.jsonl (DATA_LOGS_ROJO_SYNC_FILE).
  const rojoSyncLog = createActivityLog({ dataDir, file: DATA_LOGS_ROJO_SYNC_FILE, match: isRojoEntry, maxBytes: DATA_LOGS_ROJO_SYNC_MAX_BYTES });
  // Paired machines' links (every 'device'/'app-error' line and devices.* Decision): <data>/logs/devices.jsonl (DATA_LOGS_DEVICES_FILE).
  const deviceLog = createActivityLog({ dataDir, file: DATA_LOGS_DEVICES_FILE, match: isDeviceEntry, maxBytes: DATA_LOGS_DEVICES_MAX_BYTES });
  // Each machine's Studio MCP server, and a snapshot of the machine when one stops working: <data>/logs/studio-link.jsonl (DATA_LOGS_STUDIO_LINK_FILE).
  /** @type {((machine: string) => *[])|null} how busy a machine was lately: filled in below, once deviceLoad exists */
  let loadsRef = null;
  /** @type {import('../machines/deviceLink.js').DeviceLink|null} */
  let devicesRef = null;
  const linkLog = createLinkLog({
    dataDir, local: deps.run ? createLinkSnapshot({ run: deps.run }) : null,
    devices: () => devicesRef, loads: (machine) => loadsRef?.(machine) ?? [], ...(deps.now ? { now: deps.now } : {}),
  });
  // Problems with the gateway itself (Activity's Problems): what agents report, and every event marked serious.
  const problemStore = createProblemStore({ dataDir, ...(deps.now ? { now: deps.now } : {}) });
  const activity = new Activity(rules, { history: createCallHistory({ dataDir }), logs: [rojoSyncLog, deviceLog, linkLog, problemStore] });
  if (problemStore.error) activity.event({ type: 'problems', message: problemStore.error.message, serious: problemStore.error.serious });
  const cacheDir = path.join(dataDir, 'cache');
  // Test copies' and run_playtest's measured steps (hub saves, downloads, slot holders, Play starts): <data>/logs/playtest-pipeline.jsonl (DATA_LOGS_PLAYTEST_PIPELINE_FILE).
  const pipelineLog = createPipelineLog({ dataDir, ...(deps.now ? { now: deps.now } : {}) });

  // MACHINES_APP_LINK_ONLY: a machine still reached over SSH moves to its app's link, in the machines file (backed up
  // first) and here; one Decision names them.
  /** @type {{moved: string[], backup: string|null}} */
  let fromFile = { moved: [], backup: null };
  if (machinesFile) {
    try { fromFile = migrateToAppLink(machinesFile, { ...(deps.now ? { now: deps.now } : {}) }); } catch (e) {
      activity.event({ type: 'machine', message: `could not move the machines reached over SSH to their app's link in ${machinesFile} (${e instanceof Error ? e.message : e}); they are reached through their app for this run` });
    }
  }
  const movedHere = machines.filter((m) => /** @type {*} */ (m.transport)?.kind === 'ssh').map((m) => m.id);
  machines = machines.map(toAppLink);
  const moved = [...new Set([...fromFile.moved, ...movedHere])];
  if (moved.length) {
    activity.decide({
      constant: 'machines.MACHINES_APP_LINK_ONLY', action: 'other',
      summary: `Moved ${moved.map((id) => `'${id}'`).join(', ')} from SSH to their app's link: each is reached through its gateway app now, and one whose app is not paired is down until it is paired from its Settings page${fromFile.backup ? ` (the machines file was backed up to ${fromFile.backup})` : ''}`,
      detail: { machines: moved.join(', '), backup: fromFile.backup },
    });
  }

  // The device link: a machine paired by code is reached through its app
  // (machines/deviceLink.js). Its token check and the code exchange are read
  // when an app connects, after everything below exists.
  /** @type {Router|null} */
  let routerRef = null;
  /** @type {ReturnType<typeof createAuth>|null} */
  let authRef = null;
  /** @type {ReturnType<typeof createPairing>|null} */
  let pairingRef = null;
  /** @type {import('./agentEndpoint.js').AgentEndpoint|null} */
  let endpointRef = null;
  /** When close() began ('12:05Z'), or null. The device link outlives the features then (stopAll), but starts nothing new. @type {string|null} */
  let stoppingSince = null;
  /** @type {import('express').Router|null} */
  let apiRef = null;
  /** @type {import('../tls/hubCert.js').HubCertSource|null} the hub's certificate (encrypted LAN sync), made once the secret store exists */
  let hubCertRef = null;
  /** @type {import('./callerFiles.js').CallerFiles|null} */
  let callerFilesRef = null;
  /** The dashboard's API on the device port while the hub stops. @param {*} _req @param {import('express').Response} res */
  const stoppingApi = (_req, res) => { res.status(503).json({ error: 'Roblox Agent Gateway is restarting; try again in a moment.' }); }; // not-a-rule: HTTP status
  // Publishing on the tailnet changes this PC's Tailscale settings, so a dev
  // run beside a live gateway never does (deps.devices.skipTailnet).
  const tailscaleRun = deps.devices?.run ?? deps.run ?? null;
  /** What is being tested on a machine, and a look at the runs in line: filled in below, once the features exist. @type {((machine: string) => string[])|null} */
  let testsOnRef = null;
  /** @type {(() => void)|null} */
  let machinesChangedRef = null;
  /** @type {import('./people.js').People|null} */
  let peopleRef = null;
  const devices = createDeviceLink({
    machines: () => routerRef?.backends ?? new Map(), activity, rules,
    seen: (machine, login) => { peopleRef?.seen(machine, login).catch((e) => activity.event({ type: 'auth', machine, message: `who uses it could not be kept (${errorText(e)})` })); },
    authorize: async (req) => (authRef ? authRef.callerOf(req) : null),
    pairing: () => pairingRef,
    // Agents on a paired device: run by the hub's own agent endpoint, as that device (DEVICES_AGENT_MCP_VIA_LINK).
    agents: async (machine, req, o = {}) => {
      if (!endpointRef) throw new Error('The hub is still starting.');
      // The hub is stopping: nothing runs, and that machine's app holds the call for the next gateway, as the doorway does here.
      if (stoppingSince && String(req?.method ?? '').toUpperCase() === 'POST') return heldReply(req.body, { tool: String(req.body?.params?.name ?? req.body?.method ?? 'the call'), since: stoppingSince });
      return endpointRef.handleLink(req, { owner: ownerOf({ device: machine }), ...o });
    },
    // The dashboard on the device port, for paired machines' tokens.
    dashboard: () => (stoppingSince ? /** @type {*} */ (stoppingApi) : apiRef),
    tailscale: { run: tailscaleRun, skip: deps.devices?.skipTailnet ?? null },
    // The Tailscale name published last, named while this start publishes again (DEVICES_TAILNET_LAST_HOST_WHILE_PUBLISHING).
    tailnetHost: {
      read: () => { try { const host = JSON.parse(fs.readFileSync(path.join(dataDir, DEVICES_TAILNET_HOST_FILE), 'utf8'))?.host; return typeof host === 'string' && host ? host : null; } catch { return null; } },
      write: (host) => fs.writeFileSync(path.join(dataDir, DEVICES_TAILNET_HOST_FILE), JSON.stringify({ host, at: new Date().toISOString() })),
    },
    hub: { name: 'agent-gateway', version: VERSION },
    // Each welcome carries the hub certificate's pin, so the app can check it against its pairing's (ROJO_LINKS_LAN_ENCRYPTED).
    hubPin: () => hubCertRef?.pin() ?? null,
    // An app that connects hears first what of its files other PCs may have.
    opened: (machine) => { callerFilesRef?.connected(machine); },
    // The device port serves TLS with the same certificate (DEVICES_LINK_TLS).
    hubTls: async () => (hubCertRef ? hubCertRef.ensure() : null),
    // A new devices.port applies at the next start; apps are told it now, only when the hub runs on the rule's port
    // (never a dev or test port), and the gateway port their agents' endpoints take (network.port).
    nextPort: devicePort !== null && devicePort === rules.get('devices.port') ? () => /** @type {number} */ (rules.get('devices.port')) : () => null,
    agentPort: () => /** @type {number} */ (rules.get('network.port')),
    ...(deps.devices?.timing ? { timing: deps.devices.timing } : {}),
    // Tests: the heartbeat check's clock, so a busy test machine never misses a beat that never went missing.
    ...(deps.devices?.now ? { now: deps.devices.now } : {}),
    // Tests and the demo: the LAN address the device port listens on (default: this PC's, from the OS).
    ...(deps.devices?.lanAt ? { lanAt: deps.devices.lanAt } : {}),
    // The routes each machine has reached the hub on, kept across restarts (Devices' route line).
    routesWorkedFile: path.join(dataDir, DATA_DEVICE_ROUTES_FILE),
    // A device's update waits for these, and the runs in line look at the machines again when one starts or stops waiting.
    testsOn: (machine) => testsOnRef?.(machine) ?? [],
    updateChanged: () => machinesChangedRef?.(),
  });

  devicesRef = devices;

  const pattern = new RegExp(MACHINES_NAME_PATTERN);
  const seen = new Set();
  /** @type {Backend[]} */
  const backends = [];
  for (const m of machines) {
    if (seen.has(m.id)) throw new Error(`machine '${m.id}' is listed twice`);
    seen.add(m.id);
    if (!pattern.test(m.id)) {
      activity.decide({ constant: 'machines.MACHINES_NAME_PATTERN', action: 'skip', summary: `Left out machine '${m.id}': its name breaks the allowed-name pattern`, detail: { machine: m.id } });
      continue;
    }
    // A local machine follows Studio updates; with a real runner the roblox-studio: registry key is read too (MACHINES_FOLLOW_STUDIO_UPDATES).
    backends.push(new Backend(m, { rules, activity, cacheDir, clientVersion: VERSION, deviceLink: devices, snapshot: linkLog.snapshot, ...(deps.run ? { studioMcp: createStudioMcpResolver({ run: deps.run }), endLeftovers: createEndLeftovers({ run: deps.run }) } : {}) }));
  }
  const router = new Router({ rules, activity, backends, ...(mode ? { mode } : {}) });
  routerRef = router;
  // TOOLS_LIST_CHANGED_NOTIFY: each session's last-fetched tool list; a settings change tells the sessions it changed.
  const toolList = createToolListWatch({ tools: () => router.tools(), dataDir });
  const unsubscribeToolList = rules.onValues?.(() => toolList.poke()) ?? (() => {});
  // A rule's hubDefault applies on the hub machine (src/rules/registry.js).
  rules.setHub?.(() => router.hub());
  const fd = deps.features ?? {};
  const ctx = { rules, activity, router, machines: router.backends, dataDir, ...(deps.now ? { now: deps.now } : {}) };
  /** @param {string} fullId */
  const machineOf = (fullId) => fullId.slice(0, Math.max(0, fullId.indexOf(':')));
  const shared = { ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) };
  // Each machine's OS side: the test's fakes, else the real hosts when a runner was passed in, else none (the resolver's NotYetPorted stubs).
  // A machine paired by code: its own app's place host, through the device link.
  const otherHosts = deps.placeHost ?? (deps.run ? realPlaceHosts({ rules, run: deps.run }) : undefined);
  // One short-lived Studio process list per machine, shared by every feature's host for it (STUDIO_PROCESS_LIST_CACHE_MS).
  // Tests that hand in their own hosts (deps.placeHost) change their processes directly, so theirs are left as given.
  const processLists = deps.placeHost ? null : createProcessListCache();
  /** @type {(machine: string, backend: *) => import('../machines/placeHost.js').PlaceHost|null} */
  const placeHost = (machine, backend) => {
    const host = backend?.machine?.transport?.kind === 'device' ? devices.placeHost(backend) : otherHosts?.(machine, backend) ?? null;
    return host && processLists ? processLists.wrap(machine, host) : host;
  };

  // 1. Where keys, cookies and tokens live.
  const secrets = deps.secrets ?? createSecretStore({ kind: SECRETS_STORE, dataDir, deps: { safeStorage: deps.safeStorage } });
  // Who may do what, and who uses which PC (people.js). Read before anything asks for a permission.
  const people = createPeople({ rules, secrets, activity, router, status: () => devices.tailscaleStatus(), ...(deps.now ? { now: deps.now } : {}) });
  peopleRef = people;
  await people.ready;
  // The hub's certificate for encrypted LAN sync (tls/hubCert.js): made on first need, its key in the secret store.
  const hubCert = createHubCert({ dataDir, secrets, activity, ...(deps.now ? { now: deps.now } : {}) });
  hubCertRef = hubCert;
  const leases = new RojoLeases({ rules });

  // 2. Studios: every open window, its health and place.
  /** @type {ReturnType<typeof createLaunch>|null} */
  let launch = null;
  const studios = createStudios({
    ...ctx,
    deps: {
      // Names untitled windows from the machine's Studio processes.
      listStudioProcesses: studioProcessLister(() => launch?.hostFor),
      withLogPlaces: studioLogPlaceReader(() => launch?.hostFor),
      ...fd.studios,
    },
  });
  const S = studios.studios;

  // 3. Playtests: the queue, start_stop_play, get_console_output.
  const playtests = createPlaytests({ ...ctx, deps: { studios: S, forward: (n, a) => router.forward(n, a), ...fd.playtests } });

  // 4. Sign-in watch, then 5. open_place / close_studio.
  const signIn = createSignIn({ ...ctx, deps: { placeHost, studios: S, ...(deps.fetch ? { fetch: deps.fetch } : {}), ...fd.signIn } });
  launch = createLaunch({
    ...ctx,
    deps: {
      ...shared, placeHost, signIn: signIn.watch,
      // TEST_COPIES_NOT_CONNECTING_AFTER: what that machine looks like, for the Studio link log.
      onCopiesNotConnecting: (machine) => { const b = router.backends.get(machine); if (b) void linkLog.snapshot(b, 'its test copies are not connecting', b.stderrLines.lines()); },
      placeOf: (fullId) => S.place(fullId)?.place?.placeId ?? null,
      // Restart's last resort: the place or file the window's own Studio process shows (command line, or its Studio
      // log for one opened from the Start Page), when Studio can't be asked (no execute_luau) or the name says nothing.
      // Also a launch's untitled window (STUDIO_LAUNCH_MATCH_UNTITLED_BY_PID), which the launcher may list before the
      // studios feature has: its machine's list is read first then.
      processOf: async (fullId) => {
        if (!S.isListed(fullId)) await S.refreshMachine(fullId.slice(0, fullId.indexOf(':'))).catch(() => false);
        return S.processOf(fullId);
      },
      processPlaceOf: async (fullId) => {
        const p = await S.processOf(fullId).catch(() => null);
        return p && 'pid' in p && (p.placeId || p.file) ? { placeId: p.placeId, file: p.file } : null;
      },
      // The window buttons' answers name the window as Devices does: its place's name.
      windowName: (fullId) => S.place(fullId)?.place?.name ?? null,
      // Publish: the window's place and universe, and the Keys tab's Publish key: that slot's key only, never a
      // fallback; a held one signs nothing (KEYS_HOLD_MODERATED). Its read of the latest version is a place download.
      placeInfo: (fullId) => S.place(fullId)?.place ?? null,
      publishKey: async () => {
        const accounts = uploads?.service.accounts;
        if (!accounts) return '';
        if (keysFeature) {
          const signer = await keysFeature.resolve('publish').catch(() => null);
          if (!signer) return '';
          if (signer.held) return { apiKey: '', why: signer.held };
          accounts.markKeyUsed(signer.keyId);
          return accounts.keyValue(signer.keyId);
        }
        const account = accounts.active();
        if (!account) return '';
        await accounts.markUsed(account, 'publish').catch(() => {});
        return accounts.keyFor(account, 'publish');
      },
      playtestHolder: (fullId) => playtests.playtests.holderOf(fullId),
      // The user's own window buttons work during a playtest: what each needs ended first (launch/userActions.js).
      fromRun: (fullId, work) => scripted.takeCopy(fullId, work),
      stopPlay: (fullId) => playtests.playtests.stopPlay(fullId),
      // The Restart button carries a window's Rojo syncs to the reopened window (ROJO_CONNECT_CARRY_ON_RESTART); the Rojo feature starts below.
      rojoSyncsOf: (fullId) => rojo.syncsHeld(fullId),
      carrySyncs: (fromId, toId, held) => rojo.carrySyncs(fromId, toId, held),
      // STUDIO_LAUNCH_START_PAGE_FAIL_MS: a launch whose Studio came up on its Start Page fails within a minute.
      startPageOf: (machine, since, pid) => S.startPageWindow(machine, since, pid),
      // STUDIO_LAUNCH_START_PAGE_HOLDS_NO_PLACE: a Studio process whose window answers "Place is not open" has no place.
      startPageWindowOf: (machine, pid) => S.startPageWindowOfProcess(machine, pid),
      // A test copy that did not connect: read the machine's Studio account and MCP switch now (it turns it on on a playtest machine).
      onLaunchSettled: (record) => {
        scripted.machineHealth.launchSettled(record);
        if (record.testCopy && (record.outcome === 'failed' || record.outcome === 'open_without_mcp') && !record.signedOut) void signIn.studioMcp.check(record.machine, { maxAgeMs: 0 });
      },
      mcpCause: (machine) => signIn.studioMcp.causeOf(machine),
      // Where open_place goes by itself (launch/freeMachine.js): who uses a machine, and how much room it has.
      machineNow: (machine) => {
        const load = deviceLoad.loadOf(machine);
        const updating = router.hooks.hostUpdating?.(machine);
        return {
          connected: router.backends.get(machine)?.state === 'connected',
          away: updating ? 'its app is about to update' : router.hooks.linkStale?.(machine) ? 'its Studio link restarts' : router.hooks.hostUnanswered?.(machine) ? 'not answering' : null,
          signedOut: Boolean(signIn.watch.problem(machine)), person: deviceLoad.personAt(machine), overloaded: Boolean(load?.overloaded),
          busyCard: load?.gpuPercent != null && load.gpuPercent >= Number(rules.get('health.inUse.gpuPercent', { machine })),
          freeBytes: deviceLoad.freeMemoryOf(machine), taken: copiesFeature?.copies.openCount(machine) ?? 0,
        };
      },
      // STUDIO_LAUNCH_RECORD_LIMIT: the launch of a window still open is never dropped.
      stillOpen: (fullId) => S.stillOpen(fullId),
      ...fd.launch,
    },
  });
  const L = launch;

  // 6. Rojo: the project servers, rojo_connect's exclusive leases (the same
  // RojoLeases the studios feature and the API read), the plugin API and the picker.
  /** @type {ReturnType<typeof createTestCopies>|null} */
  let copiesFeature = null;
  const rojo = createRojo({
    ...ctx,
    deps: {
      leases, studios: S,
      // Each machine's plugin secret is kept (hashed) in the secret store, so installed copies outlast a restart.
      secrets,
      // Agents may take a project over only from a window the gateway opened: a test copy or an open_place launch.
      isGatewayWindow: (/** @type {string} */ id) => Boolean(copiesFeature?.copies.testCopyOf(id)) || L.launcher.openedAs(id)?.launched === true,
      // A copy's sync (TEST_COPIES_ROJO_SYNC, sync_test_copy) goes only into the gateway's own test copies.
      testCopyOf: (/** @type {string} */ id) => copiesFeature?.copies.testCopyOf(id) ?? null,
      // The plugin banner's Restart: the person's own click in that window, so the dashboard's Save, then its Restart.
      restartUserWindow: async (/** @type {string} */ id) => {
        const saved = await L.userActions.run(id, 'save');
        return saved.ok ? L.userActions.run(id, 'restart') : saved;
      },
      // Projects' Open in Studio: open_place's launcher, as the user (their own Studio, never the gateway's), and their
      // own click, so the relaunch cooldown never holds it.
      openPlace: (/** @type {*} */ args) => L.launcher.open(args, { byUser: true, userClick: true }),
      isOpening: (/** @type {string} */ machine, /** @type {number} */ placeId) => L.launcher.isOpening(machine, placeId),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      // The process runner clones a repo on the hub for the project picker (only real entry points pass one).
      ...(deps.run ? { run: deps.run } : {}),
      // A machine paired by code gets the plugin, its Rojo projects and its tunnels through its app, over the device link.
      devices, hubCert,
      ...fd.rojo,
    },
  });
  const projects = deps.projects ?? rojo.projects;

  // 7. Test copies (open_test_copy, the sweeps, the list with purposes).
  /** @type {ReturnType<typeof createUploads>|null} */
  let uploads = null;
  /** @type {ReturnType<typeof createKeys>|null} the Keys tab (made below; read at call time) */
  let keysFeature = null;
  /** @type {import('./testCopy.js').PlaySession[]|null} */
  let sessionsNow = null;
  const testCopies = createTestCopies({
    ...ctx,
    deps: {
      ...shared, launch: L, signIn: signIn.watch, projects, pipelineLog,
      // The Place downloads slot's key and the active account's cookie (TEST_COPIES_DOWNLOAD_ACCOUNT); a held key (KEYS_HOLD_MODERATED)
      // is named, not used. Whenever those can't download (empty, held, refused), the download-only keys from Keys get a turn
      // (TEST_COPIES_DOWNLOAD_FALLBACK_KEYS), so an empty slot no longer stops every test copy.
      credentials: async () => {
        const accounts = uploads?.service.accounts;
        if (!accounts) return {};
        const account = accounts.active();
        const signer = keysFeature ? await keysFeature.resolve('place').catch(() => null) : null;
        if (signer && !signer.held) accounts.markKeyUsed(signer.keyId);
        else if (!keysFeature && account) await accounts.markUsed(account, 'place').catch(() => {});
        return {
          apiKey: signer ? (signer.held ? '' : await accounts.keyValue(signer.keyId)) : keysFeature ? '' : await accounts.keyFor(account, 'place'),
          cookie: await accounts.cookieFor(account),
          keyId: signer?.keyId ?? '', label: signer?.label ?? '', held: signer?.held ?? '', heldBy: signer?.heldBy ?? '',
          fallbacks: async () => (keysFeature ? keysFeature.downloadKeys(signer?.keyId ?? null) : []),
          noteError: (/** @type {string} */ keyId, /** @type {string} */ error) => (keysFeature ? keysFeature.noteError(keyId, error) : false),
        };
      },
      queueLength: (/** @type {string} */ machine) => Object.entries(playtests.playtests.summary())
        .filter(([fullId]) => machineOf(fullId) === machine).reduce((n, [, q]) => n + q.waiting.length, 0),
      isActive: (/** @type {string} */ fullId) => S.sessionOf(fullId).some((id) => S.inUse(id)),
      // Multi-client tests' own windows, whoever started them (TEST_COPIES_COUNT_PLAY_PROCESSES). Reading them keeps the
      // lists fresh (HEALTH_MAP_LIST_REFRESH_MS), so a test that ended gives its slots back within seconds.
      playSessions: () => {
        // One reading serves every count made in the same turn: run_playtest's line asks for each machine and each run in it.
        if (!sessionsNow) {
          S.refreshListsInBackground();
          sessionsNow = playSessionsOf(S.snapshot());
          setImmediate(() => { sessionsNow = null; });
        }
        return sessionsNow;
      },
      // The pre-copy hub save asks only idle or busy Studios (TEST_COPIES_SAVE_ONLY_STATUSES).
      studioStatus: (/** @type {string} */ fullId) => S.status(fullId),
      // TEST_COPIES_WARN_STALE_CODE: the project's Rojo sync, asked of the hub Studios saved before the copy.
      syncCheck: (/** @type {string} */ projectId, /** @type {string[]} */ windows) => rojo.sync.codeWarning(projectId, windows),
      // ROJO_SYNC_PREFER_HUB_WINDOW: a sync on another machine (the hub has the game closed) is saved before a copy too.
      syncHolder: (/** @type {string} */ projectId) => rojo.leases?.holderOf(projectId)?.studioId ?? null,
      // TEST_COPIES_ROJO_SYNC: the project's files synced once into each copy as it opens (a guest beside the holder).
      copySync: (/** @type {string} */ projectId, /** @type {string} */ target, /** @type {number} */ placeId, /** @type {number} */ timeoutSeconds) => rojo.copySync(projectId, target, placeId, timeoutSeconds),
      // open_test_copy harness: true: run_playtest's harness injection (scripted is made below; read at call time).
      injectHarness: (/** @type {string} */ projectId, /** @type {string} */ target, /** @type {string|null} */ from = null) => scripted.injectHarness(projectId, target, from),
      // open_test_copy and sync_test_copy ref: the project's code at a commit, frozen and served as a run's is.
      codeAt: (/** @type {string} */ projectId, /** @type {{ref: string, linkedRefs: Record<string, string>}} */ at) => scripted.codeAt(projectId, at),
      // The checkout of a project on a paired PC, as its app reads it there.
      gitThere: (/** @type {{host?: string|null, projectPath?: string}} */ project) => scripted.gitThere(project),
      unresponsive: () => S.stuckStudios(),
      ...fd.testCopies,
    },
  });
  copiesFeature = testCopies;

  // 8. Uploads, screening and accounts.
  uploads = createUploads({
    ...ctx,
    deps: {
      ...shared, secrets, safeStorage: deps.safeStorage, requirePlace: (/** @type {string} */ fullId) => S.requirePlace(fullId),
      // Images on Studio's sign-in: where a hub Studio fetches an approved image once (the hub's own loopback port).
      hubUrl: () => (listening ? `http://127.0.0.1:${listening}` : null),
      ...fd.uploads,
    },
  });
  const U = uploads;
  // The Keys tab: every secret in one place (the keys and cookie stay on the uploads account).
  const keys = createKeys({ uploads: U, secrets, dataDir: path.join(dataDir, 'uploads'), activity, rules, ...shared, ...(deps.now ? { now: deps.now } : {}), ...fd.keys });
  keysFeature = keys;

  // 9. copy_instance / paste_instance / insert_instance and their relay.
  const transfer = createTransfer({
    ...ctx,
    deps: {
      secrets,
      // The relay check's HttpEnabled flip is housekeeping: it moves the window's undo baseline with it.
      undo: {
        baseline: (fullId) => L.launcher.openedAs(fullId)?.undoBaseline ?? null,
        read: async (fullId) => /** @type {*} */ (undoStep(await L.studios.editState(fullId))),
        set: (fullId, step) => { L.launcher.setUndoBaseline(fullId, String(step)); },
      },
      isBusy: (fullId) => S.inUse(fullId),
      isBlocked: (fullId) => S.isQuarantined(fullId),
      isTestCopy: (fullId) => Boolean(testCopies.copies.testCopyOf(fullId)),
      // A machine paired by code whose app offers tunnels gets the relay forward over its device link.
      devices,
      ...fd.transfer,
    },
  });

  // 10. Saved images and recordings. With the real place hosts, a recording is
  // read from its machine's capture folder through that machine's host.
  /** @type {import('../features/images/recordings.js').HostFor|undefined} */
  const captureHost = deps.run && !deps.placeHost ? (machine) => {
    const reach = L.hostFor(machine);
    if ('problem' in reach) return { problem: reach.problem.summary };
    const read = reach.host.readCapture;
    return read ? { host: { readCapture: (relative) => read(relative) } } : { problem: `the place host for '${machine}' cannot read capture files` };
  } : undefined;
  const images = createImages({ ...ctx, deps: { ...(captureHost ? { captureHost } : {}), ...fd.images } });
  // list_devices and machine_screenshot: the machines' apps over the device link (v2's apps too).
  // facts: read at call time, so deviceHealth and scripted (made below) are there by then.
  const facts = (/** @type {string} */ m) => machineFacts({ health: () => deviceHealth, signIn: () => signIn, scripted: () => scripted, devices: () => devices, load: () => deviceLoad, blender: () => blender }, m);
  const deviceTools = createDeviceTools({ ...ctx, deps: { devices, secrets, hostFor: (m) => L.hostFor(m), openedAs: (id) => L.launcher.openedAs(id), studios: S, facts, ...fd.devices } });

  // 11. run_playtest: a game's scripted tests in fresh test copies.
  const scripted = createScripted({
    ...ctx,
    deps: {
      testCopies,
      playtests,
      pipelineLog,
      closeStudio: (args) => L.closer.close(args),
      projects,
      studios: {
        list: () => S.list(),
        // A copy's age at Play, the same opening time the Play warm-up reads (the pipeline log's E6 measure).
        windowAgeMs: (/** @type {string} */ id) => {
          const { at } = S.windowOpenedAt(id);
          return at ? Math.max(0, (deps.now ?? Date.now)() - at) : null;
        },
      },
      forward: (name, args, o) => router.forward(name, args, o),
      updatePending: () => router.updateHold() !== null,
      // network: the machine's Studio settings file, swapped only while no Studio launches there.
      hostFor: (m) => L.hostFor(m),
      quietWindow: (m, task, label, o) => L.launcher.quietWindow(m, task, label, o),
      // Named in a run's asset warning: "Assets aren't loading on <machine> (Studio signed in as <account>)".
      studioAccount: (m) => signIn.studioMcp.summaryOf(m)?.account ?? null,
      mcpCause: (m) => signIn.studioMcp.causeOf(m),
      // A run's frozen code, served to its copies by its own Rojo server.
      exports: rojo.exports,
      // Code on a paired PC, frozen by its app.
      devices,
      // What of a PC's disk a run for an agent on another one may have.
      otherPcs: {
        closedPlaces: (/** @type {string} */ from) => callerFiles.closedPlaces(from), mayRead: (/** @type {string} */ from, /** @type {string|null} */ on, /** @type {string} */ at) => callerFiles.mayRead(from, on, at),
        told: (/** @type {string} */ machine) => callerFiles.told(machine),
      },
      // staged_dir's models: read as insert_instance reads a file, and brought into a run's copies as it does.
      models: transfer,
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      ...fd.scripted,
    },
  });
  router.use({ hooks: { updateHeld: () => scripted.updateHeld(), turnTicket: (id) => playtests.playtests.queue.knows(id), agentLuau: (call, send) => scripted.agentLuau(call, send) } });
  // run_playtest network: Studio's settings file checked before each launch on a machine where a run plays with delay.
  L.launcher.setBeforeLaunch((m) => scripted.network.beforeStart(m));

  // How busy each machine is, for Devices' Overloaded and where a Blender job goes.
  const deviceLoad = createDeviceLoad({ rules, router, ...(deps.now ? { now: deps.now } : {}), deps: { devices, ...fd.deviceLoad } });
  loadsRef = deviceLoad.recentOf;

  // run_blender: Blender jobs on the machines that may open it, in test copies' own line for room.
  const blender = createBlender({
    ...ctx,
    deps: { copies: testCopies.copies, devices, loadOf: (m) => deviceLoad.loadOf(m), roomChanged: () => scripted.machinesChanged(), ...(deps.fetch ? { fetch: deps.fetch } : {}), ...fd.blender },
  });

  // 12. gateway_status and gateway_restart, last: they read every other feature.
  const status = createStatus({
    ...ctx,
    deps: {
      signIn: signIn.watch,
      launcher: L.launcher,
      playtests: playtests.playtests,
      studios: S,
      testCopies: testCopies.copies,
      uploads: U.api,
      uploadAccount: () => U.service.accounts.active()?.label ?? null,
      transfer,
      scripted,
      // Every agent call in flight, not only Studio calls (v2: status().activeCalls), and every call an update holds (APP_UPDATE_LISTS_HELD_CALLS).
      activeCalls: () => [...router.activeCalls(), ...router.heldCalls()],
      ...fd.status,
    },
  });

  // Hooks other features fill in.
  const testCopyOf = (/** @type {string} */ fullId) => testCopies.copies.testCopyOf(fullId);
  S.setHooks({
    testCopyOf,
    // A copy launched whose window lists before its launch connects: that window is the copy (never a plain Studio).
    copyLaunching: (machine, file) => testCopies.copies.launchingFor(machine, file),
    openedAs: (fullId) => L.launcher.openedAs(fullId),
    rojoProjectsOf: (fullId) => rojo.rojoProjectsOf(fullId),
  });
  // A pending update (APP_UPDATE_WAITS_FOR_PLAYTESTS) waits for every playtest going, not only run_playtest's.
  // APP_UPDATE_NAMES_SYNCS_IN_PLAY: while an update waits, which synced windows are in Play (read in the background; the
  // hold answers the last reading at once).
  const syncNotes = { at: 0, list: /** @type {string[]} */ ([]), loading: false };
  const updateNotes = () => syncsInPlayNotes();
  const syncsInPlayNotes = () => {
    if (!APP_UPDATE_NAMES_SYNCS_IN_PLAY) return [];
    if (!syncNotes.loading && Date.now() - syncNotes.at >= APP_UPDATE_SYNCS_IN_PLAY_EVERY_MS) {
      syncNotes.loading = true;
      void rojo.sync.syncsInPlay().then((list) => { syncNotes.list = list; }, () => {}).finally(() => { syncNotes.at = Date.now(); syncNotes.loading = false; });
    }
    return syncNotes.list;
  };
  router.use({ hooks: { updateNotes } });
  // PLAYTESTS_SESSION_END_ENDS_TURN: an agent's MCP session that ended can no longer stop Play or release its turn.
  router.clients.onEnded((session) => { playtests.playtests.endTurnsOf('session', session); });
  router.use({ hooks: { playtestsRunning: () => [...Object.entries(playtests.playtests.summary() ?? {}).filter(([, q]) => q?.holder).map(([fullId, q]) => `${q.holder.label ?? 'a playtest'} in ${fullId}${q.holder.since ? ` (since ${String(q.holder.since).slice(11, 16)}Z)` : ''}`), ...scripted.detached(), ...blender.running()] } }); // not-a-rule: the time part of an ISO string
  playtests.playtests.setHooks({
    testCopyOf,
    // A recording running when Play stops is stopped first and its result kept.
    beforePlayStop: (fullId) => images.recordings.beforePlayStop({ fullId, machine: machineOf(fullId) },
      () => router.forward('video_capture', { target_studio_id: fullId, is_start: false, datamodel_type: 'Client' }, { capture: false })),
    // RECORDINGS_HOLD_PLAY_STARTS: Play starting in one Studio empties the machine's capture folder, so it waits for
    // the recordings in the others, and a recording waits while Play starts elsewhere.
    beforePlayStart: (fullId) => images.recordings.holdPlayStart({ fullId, machine: machineOf(fullId) }),
    afterPlayStart: (fullId) => images.recordings.playStartDone({ fullId, machine: machineOf(fullId) }),
  });
  // A window gone from its machine's list frees its Rojo projects after the grace period (each a Decision),
  // and a test copy's slot at once (it crashed or was closed by hand).
  const unsubscribeGone = S.onGone((fullId) => { rojo.onStudioGone(fullId); testCopies.copies.windowGone(fullId); });
  // A window the gateway closed leaves the list at once, and with it the map (HEALTH_CLOSED_WINDOW_HIDE_MS).
  const unsubscribeClosed = L.onWindowClosed((fullId) => S.closed(fullId));
  const unsubscribe = () => { unsubscribeGone(); unsubscribeClosed(); unsubscribeToolList(); };

  // Devices health status (HEALTH_STATUS_CHECK_EVERY_MS): each window's and machine's worst problem, from what the
  // features already know, logged to Activity when it starts and when it clears.
  const deviceHealth = createDeviceHealth({
    activity, ...(deps.now ? { now: deps.now } : {}),
    windows: () => S.snapshot().map((s) => ({
      id: s.target_studio_id, machine: s.machine, notAnswering: s.health?.state !== 'ok', testCopy: Boolean(s.testCopy),
      pluginProblem: rojo.api.pluginProblem?.(s.target_studio_id) ?? null, relay: transfer.studioRelaySummary(s.target_studio_id),
    })),
    machines: () => {
      const signedIn = signIn.watch.summary();
      return [...router.backends.values()].map((b) => {
        const off = signIn.studioMcp?.alertOf?.(b.id) ?? null;
        // The same sign-in Devices shows (tray.js signInShown): 'signed_out' only while the link is up with a Studio open there.
        const signedOut = signInShown(b.state, signedIn[b.id]) === 'signed_out' ? { since: signedIn[b.id]?.since ?? null } : null;
        return {
          ...machineBasics(b), connected: b.state === 'connected', signedOut,
          mcpOff: off ? { text: off.text, cause: off.why ?? null, since: off.since ?? null } : null, copies: L.copyStreaks?.alertOf(b.id) ?? null, overloaded: deviceLoad.loadOf(b.id)?.overloaded ?? null, protocol: devices.protocolRefusedOf?.(b.id) ?? null,
        };
      });
    },
  });

  /** run_playtest's copies on a machine and Studios opening there, each in a few words. @param {string} machine */
  const runsOn = (machine) => {
    const runs = scripted.summary().machines.find((x) => x.machine === machine)?.running ?? 0;
    const opening = L.launcher.openingOn(machine);
    const trial = scripted.machineHealth.trialOn(machine);
    return [...(runs ? [`run_playtest copies: ${runs}`] : []), ...(trial ? [trial] : []), ...(opening ? [`Studios opening: ${opening}`] : [])];
  };
  /** The playtest queues on a machine: [target_studio_id, its holder and who waits]. @param {string} machine */
  const queuesOn = (machine) => Object.entries(playtests.playtests.summary() ?? {}).filter(([fullId]) => fullId.startsWith(`${machine}:`));
  // DEVICES_UPDATES_WAIT_FOR_TESTS: only what always ends (a turn, a run, a launch and a call each have their own end).
  // An open copy nobody plays or calls is left out: its Studio stays open through its machine's update.
  testsOnRef = (machine) => {
    const held = queuesOn(machine).filter(([, q]) => q?.holder);
    const turns = new Set(held.map(([fullId]) => fullId));
    const calls = testCopies.copies.list().filter((c) => c.machine === machine && c.target && !turns.has(c.target) && S.inUse(c.target));
    const making = testCopies.copies.comingCount(machine);
    return [
      ...held.map(([fullId, q]) => `${q.holder.label ?? 'a playtest'} in ${fullId}`), ...calls.map((c) => `a call in ${c.target}`),
      ...(making ? [`test copies being opened: ${making}`] : []), ...runsOn(machine), ...blender.running(machine),
    ];
  };
  machinesChangedRef = () => scripted.machinesChanged();

  // machines.staleLinkRestart: a machine whose Studio updated under its link ("Client proxy is out of date") takes no
  // new test copies, and its link restarts by itself once no copy is in Play, no run_playtest copy and no Studio opening there.
  const staleLinks = new StaleLinks({
    backends: router.backends, activity, ...(deps.now ? { now: deps.now } : {}),
    enabled: (machine) => rules.get('machines.staleLinkRestart', { machine }) !== false,
    busy: (machine) => [
      ...queuesOn(machine).filter(([, q]) => q?.holder || q?.waiting?.length).map(([fullId, q]) => `${q?.holder?.label ?? 'a playtest waiting'} in ${fullId}`),
      ...runsOn(machine),
    ],
    changed: () => scripted.machinesChanged(),
  });

  /** Whether the gateway opened this window: a test copy, or open_place's. @param {string} id */
  const gatewayOpened = (id) => Boolean(testCopies.copies.testCopyOf(id)) || L.launcher.openedAs(id)?.launched === true;

  // Agents a person gave more powers (agentAccess.js), and the tools those open: looking into a machine and fixing it.
  const access = createAgentAccess({ secrets, activity, machines: () => [...router.backends.keys()], dataDir, ...(deps.now ? { now: deps.now } : {}) });
  const agentTools = createAgentTools({
    ...ctx,
    deps: {
      access, devices, ...(deps.run ? { run: deps.run } : {}),
      windows: async (machine) => (await Promise.all(S.snapshot().filter((s) => s.machine === machine).map(async (s) => {
        const id = s.target_studio_id;
        const p = await S.processOf(id).catch(() => null);
        return p && 'pid' in p ? [{ id, pid: p.pid, byGateway: gatewayOpened(id) }] : [];
      }))).flat(),
      runningOn: (machine) => testsOnRef?.(machine) ?? [],
      inUse: (machine) => { const load = deviceLoad.loadOf(machine); return load ? load.inUse : 'the gateway can\'t tell whether someone uses it'; },
      personAt: (machine) => deviceLoad.personAt(machine),
      ...fd.agentAccess,
    },
  });

  // An agent on a paired device needs the switches its dashboard needs.
  const switches = createDeviceSwitches({ rules, activity, router, access, change: (id) => store.change(id), gatewayOpened });
  // Settings, one service for the dashboard's /api/settings and the settings_* tools (applyRules is set below, before any call).
  const settings = createSettings({ rules, store, activity, machines: () => [...router.backends.keys()], onRulesChanged: () => { void applyRules(); }, registry: () => machineRegistryRef, access, machineOf: (m) => router.backends.get(m)?.machine ?? null,
    osOf: (m) => { const b = router.backends.get(m); return b ? osOf(b.machine, rules, b.remote) : null; } });
  /** The machines registry, built below (machine_rename reads it once it exists). @type {*} */
  let machineRegistryRef = null;
  const settingsTools = createSettingsTools({ settings: () => settings, machines: () => [...router.backends.keys()], exampleMachine: () => String(router.hubName?.() ?? router.hub?.() ?? 'machine'), renamer: () => /** @type {*} */ (machineRegistryRef), lacksSwitch: switches.lacksFor });
  // Whose disk a path in an agent's call is on, and the files of agents on paired PCs (docs/EVERY-PC.md).
  const callerFiles = createCallerFiles({
    rules, activity, router, devices, dataDir, projects: () => projects.list(), uploads: { extensionsOf: U.service.extensionsOf, maxFiles: UPLOADS_BATCH_MAX_ITEMS },
    inUse: (folder) => testCopies.copies.readsFrom(folder) || blender.readsFrom(folder) || scripted.readsFrom(folder),
  });
  callerFilesRef = callerFiles;
  // callerFiles after the features: its first look for copies nothing needs comes once they know what they still do.
  const features = [studios, playtests, signIn, L, rojo, testCopies, U, transfer, images, deviceTools, scripted, blender, deviceLoad, status, deviceHealth, settingsTools, agentTools, callerFiles];
  router.use({
    tools: features.flatMap((f) => /** @type {*} */ (f).tools ?? []),
    hooks: {
      deviceMay: switches.check,
      files: callerFiles.forCall,
      guardCall: S.guardCall, timeoutAnswer: S.timeoutAnswer, markedText: S.markedText, targetGone: S.targetGone, transitionBarrier: S.transitionBarrier,
      // STUDIO_USER_RESTART_CLEARS_ON_LIST: a user restart is done once the list shows its window again.
      noteListed: (machine, list) => { S.noteListed(machine, list); L.userActions.listed(machine, list); },
      decorateResult: playtests.playtests.decorateResult,
      placeSaved: (fullId, result) => L.placeSaved(fullId, result),
      // An agent's call naming a Studio also keeps the Play turn held there in use (testCopies.idleCloseMinutes). In a
      // multi-client test it is use of the whole test: closing the copy it was started from would end every Studio of it.
      touch: (id, tool, args) => {
        playtests.playtests.touch(id);
        testCopies.copies.touch(id, tool, args);
        for (const other of S.sessionOf(id)) if (other !== id) { playtests.playtests.touch(other); testCopies.copies.touch(other); }
      },
      saveImages: images.save,
      recordings: images.recordings,
      callFailed: (o) => { staleLinks.note(o); },
      linkStale: (machine) => staleLinks.isStale(machine),
      // DEVICES_UNANSWERED_SKIPS_PLAYTESTS: its app let a request time out and has not answered one since.
      hostUnanswered: (machine) => devices.unanswered(machine),
      // DEVICES_UPDATES_WAIT_FOR_TESTS: its app has an update ready and restarts when its playtests end.
      hostUpdating: (machine) => devices.updateOf(machine),
      // playtests.takeOutFailingMachines: out until a trial passes there.
      outOfPool: (machine) => scripted.machineHealth.outOf(machine),
      // health.overload.*: of the machines a pick has in the same place, an overloaded one comes last.
      overloaded: (machine) => Boolean(deviceLoad.loadOf(machine)?.overloaded),
    },
  });

  // The dashboard API, and who may call it.
  const adminToken = await loadAdminToken(secrets, activity);
  const auth = createAuth({ secrets, adminToken, machines: () => [...router.backends.keys()], renamed: (n) => router.resolveMachine(n, { any: true })?.id ?? null });
  // Add a machine: a device paired by code (a new machine, or the app of one already listed).
  const am = deps.addMachines ?? {};
  machineRegistryRef = createMachineRegistry({ router, rules, activity, cacheDir, clientVersion: VERSION, file: machinesFile, deviceLink: devices, snapshot: linkLog.snapshot, store, ...(am.start ? { start: am.start } : {}) });
  const machineRegistry = machineRegistryRef;
  const adding = {
    registry: machineRegistry,
    pairing: createPairing({ auth, registry: machineRegistry, activity, hubAddress: () => devices.hubUrl(), hubAddresses: () => devices.hubUrls(), hubPin: async () => (await hubCert.ensure())?.pin ?? null, machineOf: (id) => { const m = router.backends.get(id)?.machine; return m ? { ...m, os: osOf(m, rules, m.transport?.kind === 'device') ?? undefined } : null; }, ...(am.now ?? deps.now ? { now: am.now ?? deps.now } : {}), ...(am.randomCode ? { randomCode: am.randomCode } : {}) }),
  };
  authRef = auth;
  pairingRef = adding.pairing;
  // Setting up the install: Devices' Get started card, gateway_setup and set_key; Remove a machine is the person's.
  const setup = createSetup({
    ...ctx,
    deps: {
      studios: S,
      studioMcp: () => signIn.studioMcp ?? null,
      projects,
      keyCount: () => (U.service.accounts.accounts ?? []).reduce((n, a) => n + (a.keys?.length ?? 0), 0),
      adding: () => adding,
      // A machine paired by code loses its tokens and its link with it.
      revoke: async (id) => { const n = await auth.revokeDeviceTokens(id); devices?.drop(id, 'removed'); await people.forget(id); return n; },
      mcpUrl: () => (listening ? `http://127.0.0.1:${listening}/mcp` : null),
      keys: () => keys,
      ...fd.setup,
    },
  });
  router.use({ tools: setup.tools });
  features.push(setup);
  // report_gateway_problem, and what Activity's Problems and the app's notifications read.
  const problems = createProblems({ router, store: problemStore, version: VERSION, appVersion: (m) => (m === router.hub() ? VERSION : devices?.describe(m)?.app ?? null) });
  router.use({ tools: problems.tools });
  features.push(problems);
  /** @type {number|null} */
  let listening = null;
  const applyRules = createRulesApplier({ rules, activity, backends: () => router.backends.values(), devices, rojo, playtests: playtests.playtests });
  const api = apiRouter({
    rules, store, settings, activity, router, auth, leases, adding, devices, access, people,
    features: { studios, playtests, signIn, testCopies, uploads: U, rojo, scripted, devices: deviceTools, launch: L, keys, deviceHealth, deviceLoad, blender, staleLinks, setup, problems },
    info: () => ({ version: VERSION, port: listening, devicePort: devices?.listening?.port ?? null }),
    // A settings change takes effect at once (rulesApplied.js): the playtest queue, the device port's LAN side,
    // machines turned on or off, and Rojo leases the rules now refuse.
    onRulesChanged: () => { void applyRules(); },
    // The app shell's alert, release relay and file picker (app/shell.js), when the app runs this gateway.
    desktop: shell.desktop ?? null, releases: shell.releases ?? null, pickFile: shell.pickFile ?? null,
  });
  apiRef = api;
  endpointRef = createAgentEndpoint({ rules, router, version: VERSION, toolList, access });

  for (const b of backends) b.start();
  /** @param {{name: string}} f @param {unknown} e */
  const failed = (f, e) => activity.event({ type: 'feature', message: `${f.name} did not start: ${e instanceof Error ? e.message : e}` });
  for (const f of features) {
    try { await /** @type {*} */ (f).start?.(); } catch (e) { failed(f, e); }
  }
  let server;
  try {
    server = await startServer({ rules, router, activity, version: VERSION, port, api, auth, toolList, access });
  } catch (e) {
    await stopAll();
    throw e;
  }
  listening = server.port;
  shell.onListening?.(server.port);
  // The device port, where machines paired by code connect (and pair): this PC, and the LAN when devices.allowLan.
  // The certificate first, so every welcome carries its pin.
  if (devicePort !== null) await hubCert.ensure();
  if (devicePort !== null) await devices.listen({ port: devicePort, lan: rules.get('devices.allowLan') !== false });

  /** @param {{quitting?: boolean}} [o] */
  async function stopAll({ quitting = false } = {}) {
    unsubscribe();
    staleLinks.stop();
    // Each step has a time limit (HEALTH_STOP_STEP_TIMEOUT_MS): one stop that never settles must not hang an update.
    // The features first, while the device link is up: run_playtest closes its copies on paired machines through it.
    for (const f of [...features].reverse()) {
      await stopStep(`the ${/** @type {*} */ (f).name ?? 'unnamed'} feature`, () => /** @type {*} */ (f).stop?.(), { activity });
    }
    await stopStep('the device link', () => devices.close({ quitting }), { activity });
    // Every machine, those added while running (Add a machine) included.
    await Promise.all([...router.backends.values()].map((b) => stopStep(`machine '${b.id}'`, () => b.stop({ disabled: true }), { activity })));
  }

  return {
    rules, store, activity, router, server, secrets, leases, auth, adding,
    /** The device link (machines/deviceLink.js): machines paired by code, through their app. */
    devices,
    features: { studios, playtests, signIn, launch: L, rojo, testCopies, uploads: U, transfer, images, files: callerFiles, devices: deviceTools, scripted, status, keys, deviceHealth, deviceLoad, blender, staleLinks, problems },
    /** The per-install admin token, for the app shell and its dashboard window only. */
    adminToken: () => adminToken,
    /** @type {Map<string, Backend>} */
    backends: router.backends,
    url: server.url,
    /**
     * A gateway restart or update: the features stop, the Rojo servers keep running for the next gateway to adopt,
     * and the device port stays published on the tailnet. On a real app quit call features.rojo.shutdown({quit: true})
     * first, and close({quitting: true}), which also unpublishes it (DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY).
     * drainMs: the app (app/shell.js) passes NETWORK_GATEWAY_DRAIN_MS, so calls inside finish and new ones wait in the
     * doorway (server.js close); tests and dev runs close at once.
     * @param {{quitting?: boolean, drainMs?: number}} [o]
     */
    async close({ quitting = false, drainMs = 0 } = {}) {
      stoppingSince ??= `${new Date().toISOString().slice(11, 16)}Z`; // not-a-rule: the time part of an ISO string
      scripted.drain();
      playtests.playtests.drain();
      await server.close({ drainMs });
      await stopAll({ quitting });
    },
  };
}
