// @ts-check
// The dashboard's HTTP API under /api (documented in API.md). Bound to
// 127.0.0.1 with the loopback Host guard in server.js. Who calls is proved by
// a token (auth.js), never an Origin: the hub's dashboard sends the admin
// token, a paired device its own scoped token. Reads need either; everything
// else needs the hub, or a device the hub gave that route's permission
// (DEVICES_PERMISSIONS; the uploads feature decides who approves). Only the
// hub turns a permission on or off.
// Every refusal is a Decision in Activity. GET /api/activity and /api/status
// stay open to loopback callers, read-only, as before. POST /api/pair needs
// no token: it accepts only a valid pairing code (src/machines/pairing.js).
// v2: server.js app.get/post('/api/...'), lib/request-guard.js.
import express from 'express';
import { RuleRefusal } from '../rules/decision.js';
import { RuleLocked } from '../rules/store.js';
import { createSettings } from './settings.js';
import { settingOf, settingPermission } from './deviceSwitches.js';
import { errorText } from '../machines/backend.js';
import { formFactorOf, localFormFactorNow } from '../machines/formFactor.js';
import { osOf } from '../machines/placeHost.js';
import { mayHost } from './rojoAccess.js';
import { signInShown, trayStatus } from './tray.js';
import { heldRows, playSessionsOf } from './testCopy.js';
import { statusOf as rojoStatusOf } from '../features/rojo/manager.js';
import { placeFromListedName, stripPlaceIdSuffix } from '../features/studios/identity.js';
import { TOOLS_LEGACY_HIDDEN, TOOLS_MACHINE_ARGUMENT, TOOLS_PLAIN_NAMES, TOOLS_SHADOWED, GATEWAY_READ_ONLY_TOOLS, TOOLS_ACCESS_POWERS } from '../constants/tools.js';
import { DEVICES_UPDATES_CHECK_MINUTES, DEVICES_UPDATES_WAIT_CARD, DEVICES_OWN_MACHINE_SETTINGS, DEVICES_OTHER_MACHINE_SETTINGS, DEVICES_HUB_ONLY_SETTINGS, DEVICES_PERMISSIONS, DEVICES_PERMISSIONS_FROM_HUB, DEVICES_UNPAIR_RESETS_PERMISSIONS } from '../constants/devices.js';
import { PEOPLE_BOT_POWERS, PEOPLE_POWERS } from '../constants/devices.js';
import { MACHINES_ID_TAKEN_TEXT } from '../constants/machines.js';
import { idFromName } from '../machines/machineId.js';
import { fill } from './text.js';
import { machineBasics } from './router.js';
import { machineMode, playtestsHere } from './machineMode.js';
import { assetWarningOf as assetWarningFrom, accountWarningOf as accountWarningFrom } from '../features/devices/facts.js';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../rules/store.js').RuleStore} RuleStore
 * @typedef {import('./activity.js').Activity} Activity
 * @typedef {import('./router.js').Router} Router
 * @typedef {import('./auth.js').Auth} Auth
 * @typedef {import('./auth.js').Caller} Caller
 * @typedef {import('./rojoLease.js').RojoLeases} RojoLeases
 *
 * @typedef {object} ApiFeatures  the feature modules the API reads (src/core/gateway.js)
 * @property {ReturnType<typeof import('../features/studios/index.js').createFeature>} studios
 * @property {ReturnType<typeof import('../features/playtests/index.js').createFeature>} playtests
 * @property {ReturnType<typeof import('../features/problems/index.js').createFeature>} [problems]  problems with the gateway itself, for Activity (GET /problems)
 * @property {ReturnType<typeof import('../features/setup/index.js').createFeature>} [setup]  the setup checklist and Remove machine (GET /setup, DELETE /machines/:id)
 * @property {ReturnType<typeof import('../features/launch/index.js').createFeature>} [launch]  the window panel's buttons (POST /studio-action, GET /studio-action/check)
 * @property {ReturnType<typeof import('../features/signIn/index.js').createFeature>} signIn
 * @property {ReturnType<typeof import('../features/testCopies/index.js').createFeature>} testCopies
 * @property {ReturnType<typeof import('../features/uploads/index.js').createFeature>} uploads
 * @property {ReturnType<typeof import('../features/rojo/index.js').createFeature>} [rojo]        without it the map lists the leases and /api/rojo is absent
 * @property {ReturnType<typeof import('../features/scripted/index.js').createFeature>} [scripted] run_playtest's recent runs (testRuns)
 * @property {ReturnType<typeof import('../features/devices/index.js').createFeature>} [devices]  list_devices' list, for GET /devices
 * @property {import('../features/deviceHealth/index.js').DeviceHealth} [deviceHealth]  each window's and machine's health on /devices-map
 *
 * @typedef {{registry: import('../machines/registry.js').MachineRegistry, pairing: import('../machines/pairing.js').Pairing}} AddMachines
 */

// HTTP status codes (protocol, not policy).
const UNAUTHORIZED = 401; // not-a-rule: HTTP status
const CONFLICT_MODE = 409; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const NOT_FOUND = 404; // not-a-rule: HTTP status
const CONFLICT = 409; // not-a-rule: HTTP status
const OK = 200; // not-a-rule: HTTP status
const CREATED = 201; // not-a-rule: HTTP status
const FAILED = 500; // not-a-rule: HTTP status
const BAD_REQUEST = 400; // not-a-rule: HTTP status
const NOT_IMPLEMENTED = 501; // not-a-rule: HTTP status

// What the Playtests view's timeline gathers from Activity.
const PLAYTEST_TOOLS = new Set(['open_test_copy', 'sync_test_copy', 'wait_for_playtest', 'start_stop_play', 'close_studio', 'get_console_output', 'video_capture', 'run_playtest', 'playtest_result']);
const PLAYTEST_EVENTS = new Set(['test-copy', 'playtest', 'recording', 'run-playtest']);
const PLAYTEST_REASONS = /^(playtests|testCopies|signIn)\./;

/** Error status for a thrown error. @param {unknown} e */
function statusOf(e) {
  if (e instanceof RuleRefusal) return FORBIDDEN;
  if (e instanceof RuleLocked) return CONFLICT;
  const status = /** @type {*} */ (e)?.status;
  return Number.isInteger(status) ? status : BAD_REQUEST;
}

/**
 * @param {{rules: Registry, store: RuleStore, settings?: import('./settings.js').Settings|null, activity: Activity, router: Router, auth: Auth, leases: RojoLeases, features: ApiFeatures, info: () => {version: string, port: number|null, devicePort?: number|null}, onRulesChanged?: () => void, adding?: AddMachines, people?: import('./people.js').People|null, access?: import('./agentAccess.js').AgentAccess|null, devices?: {drop: (machine: string, reason: string) => boolean, tokenRefusedAt?: (machine: string) => string|null, protocolRefusedOf?: (machine: string) => {theirs: string, at: string}|null, describe?: (machine: string) => {route?: string|null}}}} o
 *   adding: Add a machine (src/machines/registry.js, pairing.js); without it the /pair and /machines routes are absent
 *   people: who may do what and who uses which PC (people.js); without it the /people routes are absent
 *   access: the agents with powers of their own (agentAccess.js); without it the /agents routes are absent
 *   devices: the device link (src/machines/deviceLink.js); unpairing drops the machine's app link at once
 *   desktop, releases (from the desktop app, app/shell.js; @type {(() => *)|null} and {import('../../app/releases.js').Releases|null}):
 *   desktop: its alert, shown in GET /status and /tray; releases: the release relay mounted at /updates (absent without the app)
 * @returns {import('express').Router}
 */
export function apiRouter({ rules, store, settings: given = null, activity, router, auth, leases, features, info, onRulesChanged, adding, devices, access = null, people = null, desktop = /** @type {(() => *)|null} */ (null), releases = /** @type {import('../../app/releases.js').Releases|null} */ (null), pickFile = /** @type {((o?: {title?: string, defaultPath?: string, filters?: {name: string, extensions: string[]}[]}) => Promise<{cancelled: boolean, path: string|null}|null>)|null} */ (null) }) {
  const settings = given ?? createSettings({ rules, store, activity, machines: () => [...router.backends.keys()], onRulesChanged: onRulesChanged ?? null, registry: () => adding?.registry ?? null, machineOf: (m) => router.backends.get(m)?.machine ?? null,
    osOf: (m) => { const b = router.backends.get(m); return b ? osOf(b.machine, rules, b.remote) : null; } });
  const api = express.Router();
  const { studios, playtests, signIn, testCopies, uploads, rojo, scripted } = features;

  // The map reads health as its timer last worked it out; a dashboard action (Re-check sign-in, Turn on MCP, ...) may
  // change what it says, so once one has answered the next map read works it out again.
  api.use((req, res, next) => {
    if (req.method !== 'GET') res.on('finish', () => features.deviceHealth?.markStale());
    next();
  });

  /** Sends an error: refusals are Forbidden, locks Conflict. @param {import('express').Response} res @param {unknown} e */
  const fail = (res, e) => {
    if (res.headersSent) return;
    res.status(statusOf(e)).json({ error: errorText(e), ...(e instanceof RuleRefusal ? { reason: e.decision.rule ?? e.decision.constant } : {}), ...(e instanceof RuleLocked ? { lock: e.lock } : {}) });
  };
  /** An async route handler whose errors become answers. @param {(req: import('express').Request, res: import('express').Response) => *} fn */
  const route = (fn) => (/** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res) => {
    Promise.resolve().then(() => fn(req, res)).then((body) => { if (body !== undefined && !res.headersSent) res.json(body); }, (e) => fail(res, e));
  };
  /** @param {import('express').Response} res @returns {Caller} */
  const callerOf = (res) => res.locals.caller;

  /**
   * Actions that reach Studio or Roblox (moving a Rojo sync runs a script in a
   * Studio; approving an upload sends it to Roblox; starting a Rojo server
   * serves files) obey the same rule as agents' tools: in observe mode
   * (GATEWAY_MODE, while v3 runs beside v2) they are refused, naming the constant.
   * @param {string} what
   */
  const full = (what) => (/** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res, /** @type {import('express').NextFunction} */ next) => {
    if (router.mode === 'full') { next(); return; }
    const d = activity.decide({ constant: 'tools.GATEWAY_MODE', action: 'refuse', summary: `Refused ${req.method} ${req.path}: watching only, so the dashboard may not ${what}`, detail: { path: req.path } });
    res.status(CONFLICT_MODE).json({ error: d.forAgent() });
  };

  /** Whether the hub gave this device the permission; the hub itself has every one. @param {Caller} caller @param {string} permission */
  const may = (caller, permission) => Boolean(caller.hub) || (Boolean(caller.device) && rules.get(permission, { machine: caller.device }) === true);
  /** The refusal of a device without a permission, a Decision naming its switch. @param {Caller} caller @param {string} permission @param {string} what @param {Record<string, *>} [detail] */
  const refusal = (caller, permission, what, detail = {}) => activity.decide({ rule: permission, action: 'refuse', machine: caller.device, summary: `Refused to ${what} from '${caller.device}': ${rules.offFor(permission, String(caller.device))}`, detail: { device: caller.device, ...detail } });

  /**
   * Who may call: 'any' = the hub's dashboard or a paired device; else a permission (DEVICES_PERMISSIONS, or a function
   * of the request giving one): the hub, or a device the hub gave it. action names the call for the record. deviceMay:
   * when a device needs no permission for this request (its own machine).
   * @param {'any'|string|((req: import('express').Request) => string)} who @param {string} [action] @param {(req: import('express').Request, device: string) => boolean} [deviceMay]
   */
  const need = (who, action = '', deviceMay = undefined) => (/** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res, /** @type {import('express').NextFunction} */ next) => {
    auth.callerOf(req).then((caller) => {
      if (!caller) {
        const d = activity.decide({ constant: 'network.NETWORK_GUARD_DASHBOARD_TOKEN', action: 'refuse', summary: `Refused ${req.method} ${req.path}: no valid admin or device token`, detail: { path: req.path } });
        res.status(UNAUTHORIZED).json({ error: d.forAgent() });
        return;
      }
      const permission = typeof who === 'function' ? who(req) : who;
      if (permission !== 'any' && !may(caller, permission) && !(deviceMay && caller.device && deviceMay(req, caller.device))) {
        const d = refusal(caller, permission, action || `${req.method} ${req.path}`, { action, path: req.path });
        res.status(FORBIDDEN).json({ error: d.forAgent(), reason: permission });
        return;
      }
      res.locals.caller = caller;
      next();
    }, (e) => fail(res, e));
  };

  // ------------------------------------------------------------ open reads (as before)

  const READ_ONLY_TOOLS = new Set(GATEWAY_READ_ONLY_TOOLS);
  /** A tool call marked readOnly when the tool only reads (Activity's "Changes" filter hides those). @param {*} e */
  const withReadOnly = (e) => (e.kind === 'event' && e.type === 'call'
    ? { ...e, readOnly: router.features.get(e.tool)?.readOnly === true || READ_ONLY_TOOLS.has(e.tool) }
    : e);

  /** Supported /api/activity ?kind= filter keys cached per activity.version. */
  const ACTIVITY_CACHE_KINDS = new Set(['', 'call', 'event', 'decision']);
  /** Cached pre-serialized /api/activity JSON payloads keyed by kind, invalidated whenever activity.version advances. @type {{version: number, byKind: Map<string, string>}|null} */
  let activityCache = null;
  /** Cached agentCalls + downAt indexes from Activity, invalidated whenever activity.version advances. @type {{version: number, agentCalls: Map<string, string>, downAt: Map<string, string>}|null} */
  let activityIndexCache = null;

  function activityIndex() {
    const ver = typeof activity.version === 'number' ? activity.version : null;
    if (ver !== null && activityIndexCache?.version === ver) return activityIndexCache;
    /** @type {Map<string, string>} window → when an agent's tool call last ran in it (the gateway's own probes don't count) */
    const agentCalls = new Map();
    /** @type {Map<string, string>} machine → when it was last reported down */
    const downAt = new Map();
    const list = Array.isArray(activity.entries) && ver !== null ? activity.entries : activity.list();
    for (const e of list) {
      if (e.kind === 'event' && e.type === 'call' && e.studio) agentCalls.set(e.studio, e.at);
      if (e.kind === 'decision' && e.constant === 'health.HEALTH_RECONNECT_INITIAL_MS' && e.machine) downAt.set(e.machine, e.at);
    }
    const out = { version: ver ?? -1, agentCalls, downAt };
    if (ver !== null) activityIndexCache = out;
    return out;
  }

  api.get('/activity', (req, res) => {
    const kind = String(req.query.kind ?? '');
    const ver = typeof activity.version === 'number' ? activity.version : null;
    if (ver !== null && ACTIVITY_CACHE_KINDS.has(kind)) {
      if (!activityCache || activityCache.version !== ver) activityCache = { version: ver, byKind: new Map() };
      let json = activityCache.byKind.get(kind);
      if (json === undefined) {
        const raw = Array.isArray(activity.entries) ? activity.entries : activity.list();
        const entries = (kind
          ? raw.filter((e) => (kind === 'call' ? e.kind === 'event' && e.type === 'call' : e.kind === kind))
          : raw).map(withReadOnly);
        json = JSON.stringify({ entries });
        activityCache.byKind.set(kind, json);
      }
      res.type('application/json').send(json);
      return;
    }
    const entries = activity.list().filter((e) => !kind || (kind === 'call' ? e.kind === 'event' && e.type === 'call' : e.kind === kind)).map(withReadOnly);
    res.json({ entries });
  });
  // version: the sidebar's label (it was a fixed 'v3.0.0').
  api.get('/status', (_req, res) => { res.json({ ...router.status(), version: info().version, ...(desktop ? { desktop: desktop() } : {}) }); });
  // The app's tray and badge (src/core/tray.js): the hub's app reads it in-process, a paired device's app asks here.
  // A device that may not approve uploads has none waiting for it: no badge, no "Approval needed".
  api.get('/tray', need('any'), route((_req, res) => trayStatus({ router, signIn, uploads, desktop, problems: features.problems, load: features.deviceLoad, approves: may(callerOf(res), 'devices.canApprove') })));
  // App updates for paired devices (app/releases.js), when the app runs this gateway.
  if (releases) api.use('/updates', releases.router({ any: need('any'), manage: need('devices.canManageMachines', 'check for app updates') }));
  // npm run update, after packing (APP_UPDATE_WAITS_FOR_PLAYTESTS): POST {by} turns new playtests away while the
  // running ones end (GET says which still run); DELETE lets them start again when the update gives up.
  api.get('/update-hold', need('devices.canManageMachines', 'see a pending update'), (_req, res) => { res.json({ hold: router.updateHold() }); });
  api.post('/update-hold', need('devices.canManageMachines', 'hold playtests for an update'), (req, res) => { res.json({ hold: router.holdForUpdate(String(req.body?.by ?? ''), { drain: req.body?.drain === true }) }); });
  api.delete('/update-hold', need('devices.canManageMachines', 'release an update hold'), (_req, res) => { res.json({ hold: router.releaseUpdateHold() }); });

  // ------------------------------------------------------------ the Devices map

  /** The project a window belongs to: its place id when known (probed or from StudioMCP's listed name), else the Rojo project it syncs. @param {{name?: string|null, place?: *, rojo?: string[]}} row */
  const projectKey = (row) => {
    const placeId = row.place?.placeId || placeFromListedName(row.name).placeId;
    return placeId ? String(placeId) : row.rojo?.[0] ?? null;
  };

  /**
   * A machine's newest asset warning from run_playtest (PLAYTESTS_SCRIPTED_ASSET_WARNING_TEXT), dropped once Studio there
   * runs as another account than the one it was read under. @param {string} machine @param {string|null} account
   */
  function assetWarningOf(machine, account) {
    return assetWarningFrom(scripted, machine, account);
  }

  /**
   * A machine's newest account warning from run_playtest (PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT: a copy ran on another
   * account than the copy before it there), while Studio there still runs as that account. @param {string} machine @param {string|null} account
   */
  function accountWarningOf(machine, account) {
    return accountWarningFrom(scripted, machine, account);
  }

  /**
   * A machine's red alerts: [{id, sev, text, cause, since}]. studioMcpOff: Studio's MCP server is off for the signed-in
   * account and was not turned on (SIGN_IN_STUDIO_MCP_OFF); copiesNotConnecting: test copies failed one after another
   * (TEST_COPIES_NOT_CONNECTING_AFTER).
   * @param {string} machine
   */
  function machineAlerts(machine) {
    /** @type {{id: string, sev: 'crit', text: string, cause: string|null, since: string|null}[]} */
    const out = [];
    const mcp = signIn.studioMcp?.alertOf?.(machine) ?? null;
    if (mcp) out.push({ id: 'studioMcpOff', sev: 'crit', text: mcp.text, cause: mcp.why, since: mcp.since ? new Date(mcp.since).toISOString() : null });
    const copies = features.launch?.copyStreaks?.alertOf(machine);
    if (copies) out.push(copies);
    return out;
  }

  async function devicesMap() {
    studios.studios.refreshInBackground?.();
    // HEALTH_MAP_LIST_REFRESH_MS: windows that closed on their own leave the map within a few seconds.
    studios.studios.refreshListsInBackground?.();
    // HEALTH_MAP_PLAY_MODE_EVERY_MS: each idle window's mode, so a window in Play shows a play mark, whoever started it.
    studios.studios.refreshPlayModesInBackground?.();
    const hub = router.hub();
    // HEALTH_MAP_WINDOWS_NEED_LINK: a machine's windows and copies show only while its link is up (what it listed before
    // the link dropped may be long gone: a reboot); its card says "Can't see its Studios" meanwhile.
    const linkUp = (/** @type {string} */ machine) => studios.studios.linkUp?.(machine) ?? router.backends.get(machine)?.state === 'connected';
    const listed = studios.studios.snapshot().filter((s) => linkUp(s.machine));
    // Each copy's idle-close time (testCopies.idleCloseMinutes, its machine's value, after its last call), for "Closes in N min".
    // With those still being made (no file yet), as testCopiesOpen counts them, so a machine's "N of M" matches its rows.
    const listedCopies = [...testCopies.copies.list(), ...(testCopies.copies.beingMade?.() ?? [])];
    // A copy whose window listed before its launch connected (studios copyLaunching): that window is the copy's, one row.
    for (const s of listed) {
      const c = s.launchingCopy ? listedCopies.find((x) => !x.target && x.machine === s.machine && x.file === s.launchingCopy?.file) : null;
      if (c) c.target = s.target_studio_id;
    }
    // run_playtest's copy shares (scripted holds): one still starting before the list has it, and the room a multi-client
    // copy keeps for its server and players, as rows: the "N of M" and its rows count what agents are told is in use.
    // A test nobody holds room for (an agent started it in its copy, or the user in a Studio) is counted from its windows.
    // Blender jobs (features/blender) take test slots too: each is a row of its own, with the slots it takes.
    const blenderJobs = (features.blender?.rows() ?? []).map((/** @type {import('../features/blender/index.js').JobRow} */ j) => ({
      target: '', machine: j.machine, file: '', project: '', purpose: j.purpose, kind: 'test', openedAt: j.startedAt ?? j.since, lastUsedAt: j.since,
      heldId: `blender:${j.id}`, state: 'blender', slots: j.slots, blender: { job: j.id, state: j.state, version: j.version, kept: j.kept },
    }));
    const held = [...heldRows(features.scripted?.holds?.() ?? [], listedCopies, playSessionsOf(listed)), ...blenderJobs];
    /** @type {Map<string, number>} */
    const heldByMachine = new Map();
    for (const c of held) heldByMachine.set(c.machine, (heldByMachine.get(c.machine) ?? 0) + (Number(c.slots) || 0));
    /** Room the held rows take on a machine (testCopiesOpen). @param {string} machine */
    const heldOn = (machine) => heldByMachine.get(machine) ?? 0;
    const copies = [...listedCopies, ...held].filter((c) => linkUp(c.machine)).map((c) => {
      const idleMin = Number(rules.get('testCopies.idleCloseMinutes', { machine: c.machine }));
      return { ...c, closesAt: c.state === 'open' && idleMin > 0 ? new Date(Date.parse(c.lastUsedAt) + idleMin * 60 * 1000).toISOString() : null };
    });
    const signedIn = signIn.watch.summary();
    // Devices health status: each window's and machine's worst problem, as its timer last worked it out (worked out
    // here only when that is missing or older than the timer's interval, never on every read).
    const health = features.deviceHealth ?? null;
    try { health?.ensureFresh(); } catch { /* the map still answers */ }
    const { agentCalls, downAt } = activityIndex();
    const listedIds = new Set(listed.map((s) => s.target_studio_id));
    /** @type {Map<string, (typeof copies)[number]>} */
    const copyByTarget = new Map();
    for (const c of copies) if (c.target && !copyByTarget.has(c.target)) copyByTarget.set(c.target, c);
    /** @type {Map<string, {id: string, role: string, playerNumber: number|null, name: string, pid: number|null, status: string, inUse: boolean}[]>} */
    const sessionsByParent = new Map();
    /** @type {Set<string>} play-session windows folded into their parent copy or Studio */
    const foldedIds = new Set();
    for (const s of listed) {
      const ps = s.playSession;
      const parentId = ps?.parentTestCopy || ps?.parentStudioId || null;
      if (!ps || !parentId || (!listedIds.has(parentId) && !copyByTarget.has(parentId))) continue;
      foldedIds.add(s.target_studio_id);
      let list = sessionsByParent.get(parentId);
      if (!list) { list = []; sessionsByParent.set(parentId, list); }
      list.push({
        id: s.target_studio_id,
        role: ps.role,
        playerNumber: ps.playerNumber ?? null,
        name: s.name || 'Playtest window',
        pid: s.pid ?? null,
        status: s.status,
        inUse: s.inUse,
      });
    }
    const rows = listed.map((s) => {
      const copy = testCopies.copies.testCopyOf(s.target_studio_id) ?? (s.launchingCopy ? { ...s.launchingCopy, kind: 'test' } : null);
      const listedCopy = copy ? copyByTarget.get(s.target_studio_id) ?? null : null;
      const owner = copy ? 'testCopy' : (s.owner ?? 'user');
      // TEST_COPIES_REFERENCE_COPIES: a copy of a reference place file is a Studio window named after its file, with no project.
      const reference = copy?.kind === 'reference' ? copy.reference || 'Reference copy' : null;
      const playSessions = sessionsByParent.get(s.target_studio_id) ?? [];
      const playMode = studios.studios.playModeOf?.(s.target_studio_id);
      const pluginProblem = rojo?.api.pluginProblem?.(s.target_studio_id);
      const note = health?.noteOf?.(s.target_studio_id);
      return {
        id: s.target_studio_id, machine: s.machine, name: reference ?? (s.displayName || stripPlaceIdSuffix(s.name) || s.name),
        place: s.place ? { id: s.place.placeId, universeId: s.place.universeId, name: s.place.name } : null,
        project: reference ? null : projectKey(s) ?? (listedCopy?.placeId || listedCopy?.project || null),
        kind: reference ? 'reference' : owner, owner, ...(copy ? { purpose: copy.purpose ?? null } : {}),
        ...(s.pid ? { pid: s.pid } : {}),
        ...(s.noPlaceOpen ? { noPlaceOpen: true } : {}),
        ...(s.playSession ? { playSession: s.playSession } : {}),
        ...(playSessions.length ? { playSessions } : {}),
        ...(playMode ? { playMode } : {}),
        status: s.status, inUse: s.inUse || playSessions.some((p) => p.inUse), heldBy: s.playtestHolder, rojo: s.rojo, openedAt: s.openedAt, lastCallAt: s.lastCallAt,
        lastAgentCallAt: agentCalls.get(s.target_studio_id) ?? null,
        // Still on an older Studio plugin than the one on its machine: Devices shows "Restart Studio to finish the update".
        ...(rojo?.api.pluginRestart?.(s.target_studio_id) ? { pluginRestart: true } : {}),
        // Its plugin was refused lately for no valid machine secret (ROJO_PLUGIN_OLD_WINDOW_SEEN_MS): {reason: 'oldPlugin', text}.
        ...(pluginProblem ? { pluginProblem } : {}),
        // Its worst problem and the fix (features/deviceHealth): {reason, text, fix, since, also}, or null.
        health: health?.windowOf(s.target_studio_id) ?? null,
        // A grey note, never a problem (HEALTH_STATUS_RELAY_INLINE_IS_NOTE): {key: 'relaySlow', text, cause}.
        ...(note ? { note } : {}),
      };
    });
    // One run_playtest run spread over several copies (Copies per run): each says which part it is, in the order they
    // opened ("Part 1 of 2"), so two copies with one title on two machines read as one run, not as a duplicate.
    /** @type {Map<string, typeof copies>} */
    const runs = new Map();
    for (const c of copies) {
      if (!c.run || c.kind === 'reference') continue;
      let list = runs.get(c.run);
      if (!list) { list = []; runs.set(c.run, list); }
      list.push(c);
    }
    /** @type {Map<(typeof copies)[number], {index: number, of: number}>} */
    const runPartMap = new Map();
    for (const parts of runs.values()) {
      if (parts.length < 2) continue;
      parts.sort((a, b) => a.openedAt.localeCompare(b.openedAt));
      for (let i = 0; i < parts.length; i++) runPartMap.set(parts[i], { index: i + 1, of: parts.length });
    }
    /** @type {typeof copies} */
    const enrichedCopies = [];
    /** @type {typeof copies} */
    const referenceCopies = [];
    for (const c of copies) {
      const playSessions = c.target ? sessionsByParent.get(c.target) : null;
      const runPart = runPartMap.get(c) ?? null;
      const enriched = { ...c, ...(playSessions?.length ? { playSessions } : {}), ...(runPart ? { runPart } : {}) };
      if (c.kind === 'reference') referenceCopies.push(enriched);
      else enrichedCopies.push(enriched);
    }
    // Why a machine paired by code is down, when it is its pairing (Devices: "Pair again"):
    // pairingRejected = the hub refused its app's token; pairingMissing = the hub keeps no token for it.
    /** @type {Map<string, {reason: 'pairingRejected'|'pairingMissing', reasonSince: string|null}>} */
    const pairing = new Map();
    for (const b of router.backends.values()) {
      if (b.state === 'connected' || b.machine?.transport?.kind !== 'device') continue;
      const refusedAt = devices?.tokenRefusedAt?.(b.id) ?? null;
      if (refusedAt) pairing.set(b.id, { reason: 'pairingRejected', reasonSince: refusedAt });
      else if (!(await auth.hasDeviceToken(b.id))) pairing.set(b.id, { reason: 'pairingMissing', reasonSince: null });
    }
    /** @type {Map<string, typeof rows>} */
    const rowsByMachine = new Map();
    for (const r of rows) {
      let list = rowsByMachine.get(r.machine);
      if (!list) { list = []; rowsByMachine.set(r.machine, list); }
      list.push(r);
    }
    /** @type {Map<string, typeof enrichedCopies>} */
    const copiesByMachine = new Map();
    for (const c of enrichedCopies) {
      let list = copiesByMachine.get(c.machine);
      if (!list) { list = []; copiesByMachine.set(c.machine, list); }
      list.push(c);
    }
    const opens = features.launch?.launcher?.recentOpens?.() ?? new Map();
    /** @param {string} id @param {{place?: {id?: *}|null, openedAt?: string|null, kind?: string}[]} windows */
    const openedOn = (id, windows) => {
      const m = opens.get(id);
      /** @type {Record<string, number>} */
      const places = {};
      let at = m?.at ?? 0;
      for (const [pid, t] of m?.places ?? []) places[String(pid)] = t;
      for (const w of windows) {
        const pid = Number(w.place?.id);
        const t = w.openedAt ? Date.parse(w.openedAt) : NaN;
        if (w.kind === 'reference' || !Number.isSafeInteger(pid) || pid <= 0 || !Number.isFinite(t)) continue;
        places[String(pid)] = Math.max(places[String(pid)] ?? 0, t);
        at = Math.max(at, t);
      }
      const iso = (/** @type {number} */ t) => new Date(t).toISOString();
      return { lastOpenAt: at ? iso(at) : null, placesOpenedAt: Object.fromEntries(Object.entries(places).map(([k, t]) => [k, iso(t)])) };
    };
    const machines = [...router.backends.values()].map((b) => {
      const mine = rowsByMachine.get(b.id) ?? [];
      /** @type {Map<string, {key: string|null, name: string|null, rojo: string[], studios: string[], testCopies: {target: string, purpose: string|null, state: string, file: string|null, placeId: string|null, project: string|null}[]}>} */
      const groups = new Map();
      const group = (/** @type {string|null} */ key, /** @type {string|null} */ name) => {
        const k = key ?? '';
        let g = groups.get(k);
        if (!g) { g = { key, name, rojo: [], studios: [], testCopies: [] }; groups.set(k, g); }
        g.name ||= name;
        return g;
      };
      for (const s of mine) {
        if (s.kind === 'testCopy' || foldedIds.has(s.id)) continue;
        const g = group(s.project, s.place?.name ?? null);
        g.studios.push(s.id);
        for (const p of s.rojo ?? []) if (!g.rojo.includes(p)) g.rojo.push(p);
      }
      for (const c of copiesByMachine.get(b.id) ?? []) {
        // A Blender job is no game's: Devices lists it from testCopies itself.
        if (c.state === 'blender') continue;
        // file names the copy exactly, so a copy with no window yet never borrows another copy's game on Devices.
        group(c.placeId || c.project || null, null).testCopies.push({ target: c.target, purpose: c.purpose, state: c.state, file: c.file ?? null, placeId: c.placeId ?? null, project: c.project ?? null });
      }
      const desc = devices?.describe?.(b.id) ?? null;
      // An app paired by code: the route its hello says it dialled (Tailscale or LAN), while it is connected.
      const route = b.machine?.transport?.kind === 'device' ? desc?.route : null;
      const via = route === 'tailscale' || route === 'lan' || route === 'manual' ? route : null;
      // Laptop or desktop: the machine's own report (its app's hello; the hub's own probe), the setting over it.
      const reportedForm = b.remote ? formFactorOf(desc?.client?.formFactor) : localFormFactorNow();
      const setForm = rules.get('machines.formFactor', { machine: b.id });
      const studioAccount = signIn.studioMcp?.summaryOf(b.id) ?? null;
      return {
        ...machineBasics(b), remote: Boolean(b.remote),
        formFactor: formFactorOf(setForm) ?? reportedForm, formFactorReported: reportedForm,
        roles: [b.id === hub && 'hub', playtestsHere(rules, b.id) && 'playtests', mayHost(rules, b.id, hub) && 'rojoHost'].filter(Boolean),
        // SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO: nothing about sign-in while the link is down (that check is from before
        // it dropped), and 'notSignedIn' (quiet) for a sign-out read from a Studio that is no longer running.
        signIn: signInShown(b.state, signedIn[b.id]),
        signInSince: b.state === 'connected' ? signedIn[b.id]?.since ?? null : null,
        // port: the link's port for the map line's tooltip (the hub's device port the app connects to).
        reach: (() => {
          const kind = b.machine?.transport?.kind === 'device' ? 'device' : 'thisPC';
          const port = kind === 'device' ? info().devicePort ?? null : null;
          // A machine with an app: its route list (devices.routes), in its order, each with what it dials and how it went.
          const list = kind === 'device' || desc?.connected ? devices?.routeList?.(b.id) ?? null : null;
          return { kind, ...(via ? { via } : {}), ...(port ? { port } : {}), ...(list ? { routes: list } : {}) };
        })(),
        // When it last opened a place, and each place's last open there (a launch kept, or a window open now): the
        // dashboard's Open picker lists machines by it (the user 2026-12-13: "sorted by recently opened").
        ...openedOn(b.id, mine),
        downSince: b.state === 'connected' ? null : downAt.get(b.id) ?? null,
        // A few words on why the link is down ("Timed out"), or null (MACHINES_LINK_DOWN_WORDS).
        downReason: b.state === 'connected' ? null : b.downReason?.() ?? null,
        ...(pairing.get(b.id) ?? {}),
        // Its Studio list came back since the link came up (HEALTH_MAP_WINDOWS_NEED_LINK); false: "Looking for Studios…".
        windowsListed: b.state === 'connected' ? studios.studios.windowsListed?.(b.id) ?? true : false,
        // Its Mode (machines.mode), and whether agents may open places there (studio.launch.agentsMayOpen).
        mode: machineMode(rules, b.id),
        agentsMayOpen: rules.get('studio.launch.agentsMayOpen', { machine: b.id }) === true,
        placesAgentsCantOpen: rules.get('studio.launch.placesAgentsCantOpen', { machine: b.id }) ?? [],
        testCopiesMax: rules.get('testCopies.maxPerMachine', { machine: b.id }),
        // Whether agents may open Blender there, the test slots each takes, the versions it has (null: it has not said),
        // its MCP add-on, what is newest, and an install under way or failed.
        blender: features.blender?.machineOf(b.id) ?? null,
        // How busy it is (features/deviceLoad): {cpuPercent, memoryPercent, freeBytes, at, overloaded: {since, what}|null}, or null.
        load: features.deviceLoad?.loadOf(b.id) ?? null,
        // Test copies open or being made there (never a copy built with open: false, nor a reference copy).
        // With run_playtest's shares still starting, the slots multi-client tests take for their server and clients,
        // whoever started them, and those Blender jobs take.
        testCopiesOpen: testCopies.copies.openCount ? testCopies.copies.openCount(b.id, { kind: 'test' }) + heldOn(b.id) : null,
        // Reference copies open there: not in the "N of M" above, but they take room under testCopiesMax.
        referenceCopiesOpen: testCopies.copies.openCount?.(b.id, { kind: 'reference' }) ?? null,
        // The Roblox account Studio there runs as and its MCP server switch (SIGN_IN_STUDIO_MCP_TURN_ON), when it can be read.
        studioAccount,
        // run_playtest's newest asset warning there (PLAYTESTS_SCRIPTED_ASSET_WARNING_TEXT), while Studio there still runs as
        // the account it was read under: for agents, never on the card, never a hold. {game, text, account, at} or null.
        assetWarning: assetWarningOf(b.id, studioAccount?.account ?? null),
        // run_playtest's warning that a copy there ran on another account than the copy before it
        // (PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT), while Studio there still runs as it: for agents, never on the card, never a hold.
        accountWarning: accountWarningOf(b.id, studioAccount?.account ?? null),
        // Red alerts for this machine (Devices and the topbar): Studio's MCP server off, copies not connecting.
        alerts: machineAlerts(b.id),
        // machines.staleLinkRestart: its Studio updated under its link, which restarts by itself when its runs end
        // (a grey note: {card, word, rest, since, waitingFor}), or null.
        linkRefresh: b.state === 'connected' ? features.staleLinks?.noteOf?.(b.id) ?? null : null,
        // DEVICES_UPDATES_WAIT_FOR_TESTS: its app has an update ready and installs it when its playtests end (a grey
        // note: {card, version, since, waitingFor}), or null.
        appUpdate: desc?.update ? { card: DEVICES_UPDATES_WAIT_CARD, ...desc.update } : null,
        // Its worst problem and the fix (features/deviceHealth): {reason, text, fix, since, also}, or null.
        health: health?.machineOf(b.id) ?? null,
        // Everything Devices shows for it, worst first (features/deviceHealth: health, alerts and sign-in in one list).
        problems: health?.problemsOf?.(b.id) ?? [],
        projects: [...groups.values()],
      };
    });
    const links = machines.filter((m) => m.enabled).map((m) => ({
      machineId: m.id, transport: m.reach.kind,
      state: m.state !== 'connected' ? 'offline' : rows.some((s) => s.machine === m.id && s.inUse) || blenderJobs.some((/** @type {{machine: string}} */ j) => j.machine === m.id) ? 'inUse' : 'standby',
    }));
    return {
      gateway: { host: '127.0.0.1', ...info(), mode: router.mode },
      hub, machines, links, studios: rows,
      testCopies: enrichedCopies,
      referenceCopies,
      // The user's restarts still reopening, or that didn't come back (STUDIO_USER_RESTART_ANSWER_MS): Devices' "Restarting…" rows.
      restarting: features.launch?.userActions?.restarting?.() ?? [],
      // placeIds: the project's servePlaceIds, so the map can group a project with its place's windows.
      // missing: its project file on this PC is gone (the map leaves an idle one out).
      rojo: rojo ? (() => {
        const mapped = rojo.api.map();
        if (!mapped.length || Object.hasOwn(mapped[0], 'placeIds')) return mapped;
        // Fallback for test doubles whose map() omits placeIds/missing.
        const byId = new Map(rojo.api.list().map((x) => [x.id, x]));
        return mapped.map((e) => {
          const p = byId.get(e.project);
          return { ...e, placeIds: p?.placeIds ?? null, ...(p?.missing ? { missing: true } : {}) };
        });
      })() : leases.list(),
    };
  }
  api.get('/devices-map', need('any'), route((_req, res) => devicesMap().then((map) => ({ ...map, you: youOf(callerOf(res)) }))));
  /** A Studio window on the asking device's own machine: whoever sits there can close it anyway. @param {*} id @param {string} device */
  const ownWindow = (id, device) => String(id ?? '').startsWith(`${device}:`);
  // Devices' Close (the user, 2026-12-05): any Studio window the gateway sees, through close_studio's own checks. A test
  // copy closes at once. Any other window answers 409 needsConfirm until the dashboard's confirm dialog sends
  // confirm: true, which stands for user_studio and discard_unsaved (the user closing their own window, edits and all).
  // A playtest there ends with the window; only an agent's close_studio is refused for one (STUDIO_CLOSE_NOT_DURING_PLAYTEST).
  api.post('/studios/close', need('devices.canControlStudios', 'close a Studio window', (req, device) => ownWindow(req.body?.target_studio_id, device)), full('close Studio windows'), route(async (req, res) => {
    if (!features.launch) { res.status(NOT_FOUND).json({ error: 'Closing Studio windows is not available on this gateway' }); return; }
    const out = await features.launch.userActions.close(String(req.body?.target_studio_id ?? ''), { confirm: req.body?.confirm === true });
    const needsConfirm = !out?.ok && ['not_opened_by_gateway', 'unsaved_changes', 'playtest_running'].includes(out?.reason);
    // The confirm dialog names the exact window it will close (orchestrator, 2026-12-05): its name, machine and process.
    let window;
    if (needsConfirm) {
      const id = String(req.body?.target_studio_id ?? '');
      const s = studios.studios.snapshot().find((w) => w.target_studio_id === id);
      const machine = s ? router.backends.get(s.machine) : null;
      const proc = await studios.studios.processOf(id).catch(() => null);
      window = {
        target_studio_id: id, name: s?.displayName || stripPlaceIdSuffix(s?.name) || null, machine: s?.machine ?? null, machineLabel: machine?.label ?? s?.machine ?? null,
        place: s?.place ? { id: s.place.placeId ?? null, name: s.place.name ?? null } : null,
        ...(proc && 'pid' in proc ? { pid: proc.pid, age: proc.age } : {}), openedAt: s?.openedAt ?? null,
      };
    }
    res.status(out?.ok ? OK : needsConfirm ? CONFLICT : out?.reason === 'bad_target' ? BAD_REQUEST : out?.status === 'refused' ? CONFLICT : FAILED)
      .json({ ...out, ...(needsConfirm ? { needsConfirm: true, window } : {}) });
  }));
  // The window panel's buttons: the user's own Save / Publish / Restart (Close is /studios/close above) (launch/userActions.js), recorded in Activity as theirs.
  // check: why Publish can't be used on a window now (it asks Open Cloud what the key may do).
  api.get('/studio-action/check', need('devices.canControlStudios', 'check a Studio window', (req, device) => ownWindow(req.query.id, device) || may({ device }, 'devices.canPublish')), route(async (req) => {
    if (!features.launch) throw Object.assign(new Error('Window buttons are not available here.'), { status: CONFLICT });
    return features.launch.userActions.check(String(req.query.id ?? ''));
  }));
  api.post('/studio-action', need((req) => (req.body?.action === 'publish' ? 'devices.canPublish' : 'devices.canControlStudios'), 'save, publish, restart or stop a Studio window', (req, device) => req.body?.action !== 'publish' && ownWindow(req.body?.id, device)), full('save, publish, restart or stop Studio windows'), route(async (req, res) => {
    if (!features.launch) throw Object.assign(new Error('Window buttons are not available here.'), { status: CONFLICT });
    const out = await features.launch.userActions.run(String(req.body?.id ?? ''), String(req.body?.action ?? ''), { stopPlaytest: req.body?.stop_playtest === true });
    // Save and Publish stop a playtest there only once the user said so (stop_playtest): the panel asks.
    if (!out.ok && out.needsConfirm) { res.status(CONFLICT); return { error: out.error, reason: out.reason, needsConfirm: true }; }
    // Roblox was busy: the panel says so calmly, with Try again and Roblox's own words (technical) folded.
    if (!out.ok && out.busy) { res.status(CONFLICT); return { error: out.error, busy: true, technical: out.technical ?? null }; }
    // Any other failure: one plain line; the gateway's reason (every pid and what it shows, ...) goes to Activity, never shown.
    if (!out.ok) { res.status(CONFLICT); return { error: out.error ?? 'failed', technical: out.technical ?? null }; }
    return out;
  }));
  // The fix buttons beside a machine's health status (the user, 2026-12-05: "a fix button with each device health status").
  const refuse = (/** @type {string} */ error, status = CONFLICT) => Object.assign(new Error(error), { status });
  const knownMachine = (/** @type {*} */ req) => {
    const id = String(req.params.id ?? '');
    if (!router.backends.has(id)) throw refuse(`No machine '${id}' in the gateway.`, NOT_FOUND);
    return { id, label: router.backends.get(id)?.label || id };
  };
  // mcpOff → Turn on MCP (SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND): Studio's MCP server on for the account signed in there,
  // any machine the gateway reaches (win too). Backed up, replaced in one move; {ok, changed, text, studioAccount}.
  api.post('/machines/:id/studio-mcp', need('devices.canManageMachines', "turn on Studio's MCP server"), full("change Studio's settings on a machine"), route(async (req) => {
    const { id } = knownMachine(req);
    if (req.body?.on !== true) throw refuse('Send {"on": true}: the gateway only turns Studio\'s MCP server on.', BAD_REQUEST);
    if (!signIn.studioMcp) throw refuse("Studio's MCP switch isn't watched on this gateway.");
    const out = await signIn.studioMcp.turnOnByHand(id);
    if (!out.ok) throw refuse(out.error);
    return out;
  }));
  // appTooOld (protocol) → Update app: the hub can't reach an app it refused (no link to send "update now"
  // down), so it makes its own exact version ready on the update relay (releases.js, UPDATES_DEVICES_MATCH_HUB) and
  // that app installs it at its next poll of /api/updates, every DEVICES_UPDATES_CHECK_MINUTES (an app with
  // DEVICES_UPDATES_CHECK_ON_PROTOCOL_REFUSAL polls the moment it is refused). {ok, version, withinMinutes, text}.
  api.post('/machines/:id/app-update', need('devices.canManageMachines', 'update a device app'), route(async (req) => {
    const { id, label } = knownMachine(req);
    const refused = devices?.protocolRefusedOf?.(id) ?? null;
    if (!refused) throw refuse(`${label}'s app isn't refused for its protocol, so there's nothing to update from here.`);
    const byHand = `Install version ${info().version} on ${label} by hand.`;
    if (!releases) throw refuse(`This gateway isn't running in the app, so it has no update relay for ${label}. ${byHand}`);
    const s = await releases.check();
    if (!s.latest) throw refuse(`The hub couldn't get version ${info().version} ready for devices${s.lastError ? `: ${s.lastError}` : ''}. ${byHand}`);
    const text = `Version ${s.latest.version} is ready for ${label}. Its app installs it by itself within ${DEVICES_UPDATES_CHECK_MINUTES} minutes and restarts.`;
    activity.event({ type: 'updates', machine: id, message: text, detail: { version: s.latest.version, theirs: refused.theirs } });
    return { ok: true, version: s.latest.version, withinMinutes: DEVICES_UPDATES_CHECK_MINUTES, text };
  }));
  // Devices' "Re-check sign-in" on a signed-out machine: reads Studio's logs there now instead of waiting for the
  // watch's next round. {ok, state: 'signed_in'|'signed_out'|'unknown', since, text}; 409 when it can't be read now.
  api.post('/machines/:id/sign-in/check', need('devices.canManageMachines', "re-check a machine's sign-in", (req, device) => req.params.id === device), route(async (req) => {
    const { id, label } = knownMachine(req);
    const s = await signIn.watch.check(id, { maxAgeMs: 0 });
    if (!s) throw refuse(`Could not read Studio's sign-in on ${label} right now. Try again in a moment.`);
    const text = s.state === 'signed_in' ? `${label} is signed in.` : s.state === 'signed_out' ? (s.studioOpen === false ? `${label} isn't signed in. Open Studio there and sign in.` : `${label} is still signed out. Sign in to Studio there.`) : `Could not tell whether Studio on ${label} is signed in.`;
    return { ok: true, state: s.state, since: s.since ? new Date(s.since).toISOString() : null, text };
  }));
  // Install or Update beside "Can open Blender" (Devices, Settings): the newest Blender with its MCP add-on, put on that
  // machine by its own app (devices/blenderInstall.js). {ok}; how it goes is in /devices-map (blender.install).
  api.post('/machines/:id/blender/install', need('devices.canManageMachines', 'install Blender on a machine', (req, device) => req.params.id === device), full('install Blender on a machine'), route(async (req) => {
    const { id } = knownMachine(req);
    const out = await features.blender.installs.start(id);
    if (!out.ok) throw refuse(out.error);
    return out;
  }));
  // Remove old versions: that machine keeps its newest Blender (devices/blenderRemove.js). {ok}; how it goes is there too.
  api.post('/machines/:id/blender/remove-old', need('devices.canManageMachines', 'remove old Blenders from a machine', (req, device) => req.params.id === device), full('remove old Blenders from a machine'), route(async (req) => {
    const { id } = knownMachine(req);
    const out = await features.blender.installs.start(id, 'remove');
    if (!out.ok) throw refuse(out.error);
    return out;
  }));
  // Devices' Stop on a Blender job: it ends, and what it wrote so far is kept.
  const blenderJobOn = (/** @type {*} */ req) => (features.blender?.rows() ?? []).find((/** @type {{id: string}} */ j) => j.id === String(req.body?.job ?? ''));
  api.post('/blender/stop', need('devices.canControlStudios', 'stop a Blender job', (req, device) => blenderJobOn(req)?.machine === device), route(async (req) => {
    const job = blenderJobOn(req);
    if (!job || !features.blender.stopJob(job.id)) throw refuse('That Blender job has already ended.', NOT_FOUND);
    activity.event({ type: 'blender', machine: job.machine, message: `Stopped from Devices: ${job.purpose ?? job.id}` });
    return { ok: true };
  }));
  // Every machine as a device (list_devices). v2's app on a paired machine asks this with its token to pick the hub address
  // that answers (LAN before the tailnet: v2 electron/main.cjs:771-779).
  if (features.devices) { const deviceTools = features.devices; api.get('/devices', need('any'), route(() => deviceTools.list())); }

  // ------------------------------------------------------------ uploads

  // you: who is looking, so a device without devices.canApprove sees the queue view-only.
  // ?history=<n>: only the n newest history rows (the app shell's poll asks for 0); without it, every kept request.
  api.get('/uploads', need('any'), route((req, res) => {
    const caller = callerOf(res);
    const canApprove = Boolean(caller.hub) || rules.get('devices.canApprove', { machine: caller.device }) === true;
    const rows = req.query.history !== undefined ? Number(req.query.history) : NaN;
    return uploads.api.listWithSigners(Number.isInteger(rows) && rows >= 0 ? { history: rows } : {}).then((/** @type {*} */ list) => ({ ...list, you: { hub: Boolean(caller.hub), device: caller.device ?? null, canApprove } }));
  }));
  api.get('/uploads/requests/:id', need('any'), route(async (req) => {
    const r = await uploads.api.getWithSigner(req.params.id);
    if (!r) throw Object.assign(new Error(`No request ${req.params.id}.`), { status: NOT_FOUND });
    return r;
  }));
  api.get('/uploads/requests/:id/file', need('any'), (req, res) => {
    const f = uploads.api.file(req.params.id, Number(req.query.i ?? 0));
    if (!f) { res.status(NOT_FOUND).json({ error: 'No such file.' }); return; }
    res.set(f.headers);
    res.sendFile(f.path, { dotfiles: 'allow' });
  });
  // An approved image Studio's upload_image fetches when Images are on Studio's sign-in: no token (Studio sends none), but the
  // address is unguessable, answers once and only for minutes (UPLOADS_STUDIO_IMAGE_URL_TTL_MS), on this PC's loopback only.
  api.get('/uploads/once/:token', (req, res) => {
    const f = uploads.api.takeOnce?.(req.params.token);
    if (!f) { res.status(NOT_FOUND).json({ error: 'No such file.' }); return; }
    res.set({ 'content-type': f.type, 'cache-control': 'no-store' });
    res.send(f.bytes);
  });
  api.post('/uploads/requests/:id/approve', need('any'), full('send uploads to Roblox'), route((req, res) => uploads.api.approve(req.params.id, {
    caller: callerOf(res), edits: req.body?.edits ?? {}, declineImages: req.body?.declineImages ?? [], reason: req.body?.reason ?? '', confirmOverride: req.body?.confirmOverride === true,
  })));
  // "Review it myself" (UPLOADS_OWNER_REVIEW): the dashboard only; no agent tool reaches it.
  api.post('/uploads/requests/:id/review-myself', need('devices.canReviewDeclined', 'review a declined upload'), route((req, res) => uploads.api.reviewMyself(req.params.id, { caller: callerOf(res) })));
  api.post('/uploads/requests/:id/decline', need('any'), route((req, res) => uploads.api.decline(req.params.id, { caller: callerOf(res), reason: req.body?.reason ?? '' })));
  // "Screen again": a waiting request whose screening failed or never ran; may upload on its own after, so full access as approve.
  api.post('/uploads/requests/:id/rescreen', need('any'), full('screen uploads again'), route((req, res) => uploads.api.rescreen(req.params.id, { caller: callerOf(res) })));

  // ------------------------------------------------------------ history and playtests

  // Saved History (core/history.js): the calls from before a restart too.
  api.get('/history', need('any'), route(() => ({ calls: activity.calls().map(withReadOnly) })));

  // Problems with the gateway itself (features/problems): read by any dashboard, cleared by the hub or a device it lets manage machines.
  if (features.problems) {
    const problems = features.problems;
    api.get('/problems', need('any'), route(() => problems.list()));
    api.delete('/problems/:id', need('devices.canManageMachines', 'clear a reported problem'), route((req) => problems.clear(String(req.params.id))));
  }

  // ?only=copies: the copies alone (the dashboard's Activity lanes), without filtering the whole activity log every poll.
  api.get('/playtests', need('any'), route((req) => {
    if (req.query.only === 'copies') return { copies: testCopies.copies.list(), idleCloseMinutes: rules.get('testCopies.idleCloseMinutes') };
    const timeline = activity.list().filter((e) => (e.kind === 'event' && (PLAYTEST_EVENTS.has(e.type) || (e.type === 'call' && PLAYTEST_TOOLS.has(e.tool))))
      || (e.kind === 'decision' && PLAYTEST_REASONS.test(String(e.rule ?? e.constant ?? ''))));
    return { copies: testCopies.copies.list(), queue: playtests.playtests.summary(), timeline, testRuns: scripted ? scripted.runs.list() : [], idleCloseMinutes: rules.get('testCopies.idleCloseMinutes') };
  }));

  // ------------------------------------------------------------ Rojo projects and the picker (features/rojo/README.md)

  if (rojo) {
    const R = rojo.api;
    /**
     * Sends a Rojo answer with its status: {error, notFound} Not Found, {error, refused, reason}
     * Forbidden, another {error} Bad Request (manager.js statusOf); the markers are not sent.
     * @param {import('express').Response} res @param {*} out @param {number} [ok]
     */
    const send = (res, out, ok) => {
      const code = rojoStatusOf(out, ok);
      const { status: _s, notFound: _n, refused: _r, ...body } = out ?? {};
      res.status(code).json(body);
    };
    /** A Rojo route whose answer carries its own status. @param {(req: import('express').Request) => *} fn */
    const rojoRoute = (fn) => route(async (req, res) => { send(res, await fn(req)); });
    api.get('/rojo/projects', need('any'), route(() => ({ projects: R.listWithPlaces(), summary: R.summary() })));
    /**
     * full() only when the action reaches beyond the gateway's own records:
     * another machine (a project hosted there, Rojo run through its app), or
     * a Rojo server (starting one serves files; removing a running one stops
     * it, an adopted v2 server included). Adding or removing a stopped project
     * on this PC only edits the list, so it is not gated.
     * @param {string} what @param {(req: import('express').Request) => boolean} reaches
     */
    const fullWhen = (what, reaches) => (/** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res, /** @type {import('express').NextFunction} */ next) => {
      if (reaches(req)) full(what)(req, res, next); else next();
    };
    const otherMachine = (/** @type {*} */ m) => m != null && m !== '' && String(m) !== router.hub();
    // body.machine: a project whose folder is on that machine, served there (features/rojo/remote.js); default this PC.
    // body.start: true starts its server, which serves files as /start does, so it is behind full() on this PC too.
    api.post('/rojo/projects', need('devices.canManageRojo', 'add a Rojo project'), fullWhen('add and start Rojo projects', (req) => otherMachine(req.body?.machine) || req.body?.start === true), route(async (req, res) => {
      const out = await R.add({ projectPath: req.body?.projectPath, start: req.body?.start === true, machine: req.body?.machine });
      send(res, out, out?.existing ? undefined : CREATED);
    }));
    for (const action of /** @type {const} */ (['start', 'stop', 'restart'])) {
      api.post(`/rojo/projects/:id/${action}`, need('devices.canManageRojo', `${action} a Rojo project`), full(`${action} Rojo servers`), rojoRoute((req) => R.act(req.params.id, action)));
    }
    api.delete('/rojo/projects/:id', need('devices.canManageRojo', 'remove a Rojo project'), fullWhen('remove a running Rojo project or one on another machine', (req) => Boolean(R.remoteHost(req.params.id)) || R.serving(req.params.id)), rojoRoute((req) => R.remove(req.params.id)));
    api.get('/rojo/projects/:id/logs', need('any'), rojoRoute((req) => R.logs(req.params.id)));
    api.get('/rojo/projects/:id/info', need('any'), rojoRoute((req) => R.info(req.params.id)));
    api.post('/rojo/projects/:id/reveal', need('devices.canManageRojo', 'open a project folder'), rojoRoute((req) => R.reveal(req.params.id)));
    api.delete('/rojo/projects/:id/logs', need('devices.canManageRojo', 'clear Rojo logs'), rojoRoute((req) => R.clearLogs(req.params.id)));
    api.post('/rojo/plugin/install', need('devices.canManageRojo', 'install the Rojo plugin'), full('install the Rojo plugin'), route(async (req, res) => {
      // body.machine: install on that machine (a paired one, through its app); default this PC.
      const out = await R.installPlugin({ machine: req.body?.machine });
      res.status(out.error ? FAILED : OK).json(out);
    }));
    api.get('/rojo/projects/:id/windows', need('any'), rojoRoute((req) => R.windows(req.params.id)));
    // Projects' Open: one of the project's places, opened on the machine the user picked (the hub when none) through
    // open_place's launcher, as the user.
    api.post('/rojo/projects/:id/open', need('devices.canManageRojo', 'open a place in Studio'), full('open places in Studio'), rojoRoute((req) => R.openPlace(req.params.id, { placeId: req.body?.placeId, machine: req.body?.machine })));
    api.post('/rojo/projects/:id/sync', need('devices.canManageRojo', 'move a Rojo sync'), full('move Rojo syncs'), rojoRoute((req) => R.pick(req.params.id, { action: req.body?.action, target_studio_id: req.body?.target_studio_id })));
    // "Host a Rojo project here" (features/rojo/picker.js): read-only on the hub's own disk; another machine is
    // reached through its app, so that is behind full(). A clone is a real action wherever it runs.
    const pickerReaches = (/** @type {import('express').Request} */ req) => otherMachine(req.params.machine);
    api.get('/rojo/picker/:machine', need('devices.canManageRojo', 'look for Rojo projects on a machine'), fullWhen('look for Rojo projects on another machine', pickerReaches), rojoRoute((req) => R.pickerDetect(req.params.machine)));
    api.get('/rojo/picker/:machine/list', need('devices.canManageRojo', 'browse folders on a machine'), fullWhen('browse folders on another machine', pickerReaches), rojoRoute((req) => R.pickerList(req.params.machine, req.query.dir)));
    api.post('/rojo/picker/:machine/clone', need('devices.canManageRojo', 'clone a repository'), full('clone repositories and start Rojo projects'), route(async (req, res) => {
      const out = await R.cloneAndHost(req.params.machine, req.body?.url);
      send(res, out, out?.project && !out.existing ? CREATED : undefined);
    }));
  }

  // ------------------------------------------------------------ settings

  // One service with the settings_* tools (src/core/settings.js): the dashboard changes as 'dashboard', with unlock after its warning.
  /** @param {*} q */
  const machineQuery = (q) => (typeof q === 'string' && q ? q : null);
  /** What a device may change on each other device now: {<machine>: [rule]}, only machines with something. @param {string} device */
  const othersOf = (device) => {
    const may = Object.entries(DEVICES_OTHER_MACHINE_SETTINGS).filter(([, needs]) => rules.get(needs, { machine: device }) === true).map(([rule]) => rule);
    return may.length ? Object.fromEntries([...router.backends.keys()].filter((id) => id !== device && id !== router.hub()).map((id) => [id, may])) : {};
  };
  // you: who is looking. permissions: what the hub gave it (every one for the hub). A device may change
  // DEVICES_OWN_MACHINE_SETTINGS for its own machine (mayChange) and what the hub permits it on other devices
  // (mayChangeOthers), or every setting with devices.canChangeSettings; never fromHub, the permissions themselves.
  const youOf = (/** @type {Caller} */ caller) => ({ hub: Boolean(caller.hub), device: caller.device ?? null, mayChange: caller.hub ? null : [...DEVICES_OWN_MACHINE_SETTINGS], mayChangeOthers: caller.hub || !caller.device ? null : othersOf(caller.device), permissions: DEVICES_PERMISSIONS.filter((p) => may(caller, p)), fromHub: [...DEVICES_HUB_ONLY_SETTINGS] });
  api.get('/you', need('any'), route((_req, res) => youOf(callerOf(res))));
  /** The value a checked change is about: a recorded change's own (/settings/revert's {id}), else the one it names. @param {*} body @returns {{rule?: *, scope?: *, target?: *}|null} */
  const valueOf = (body) => {
    const { id, rule, scope = 'global', target } = body ?? {};
    return settingOf(id, { rule, scope, target }, (known) => store.change(known));
  };
  /**
   * Refuses a device's POST /settings or /settings/revert that the hub did not permit. With devices.canChangeSettings it
   * may change (and unlock) every setting, else its own machine's own ones, and another device's that a permission
   * covers. Never a permission itself (DEVICES_PERMISSIONS_FROM_HUB). @param {Caller} caller @param {*} body
   */
  const checkPermission = (caller, body) => {
    if (caller.hub || !caller.device) return;
    const device = caller.device;
    const c = valueOf(body);
    const detail = { setting: c?.rule ?? null, target: c?.target ?? null };
    if (DEVICES_PERMISSIONS_FROM_HUB && c && DEVICES_HUB_ONLY_SETTINGS.includes(String(c.rule))) {
      throw new RuleRefusal(activity.decide({ constant: 'devices.DEVICES_PERMISSIONS_FROM_HUB', action: 'refuse', machine: device, summary: `Refused a change to the permission '${rules.def(String(c.rule)).title}' from '${device}': only the hub gives permissions`, detail: { device, ...detail } }));
    }
    if (may(caller, 'devices.canChangeSettings')) return;
    const needs = body?.unlock === true ? 'devices.canChangeSettings' : settingPermission(c, device, (id) => id !== device && id !== router.hub() && router.backends.has(id));
    if (needs && !may(caller, needs)) throw new RuleRefusal(refusal(caller, needs, `change ${detail.setting ?? 'a setting'}${detail.target ? ` on '${detail.target}'` : ''}`, detail));
  };
  /** Who made a change, for its Activity line: a device by name. @param {Caller} caller */
  const whoOf = (caller) => (caller.hub ? {} : { who: `the app on '${caller.device}'` });
  api.get('/settings', need('any'), route((req, res) => ({ ...settings.list(machineQuery(req.query.machine)), you: youOf(callerOf(res)), canPickFile: typeof pickFile === 'function' && Boolean(callerOf(res).hub) })));
  // The dialog opens on the hub's own screen, so a device is told to type the path instead, whatever it may change.
  api.post('/settings/pick-file', need('devices.canChangeSettings', 'choose a file on the hub'), route(async (req, res) => {
    if (typeof pickFile !== 'function' || !callerOf(res).hub) {
      res.status(NOT_IMPLEMENTED).json({ error: 'File picker is only available in the desktop app on the hub. Paste the full file path instead.' });
      return;
    }
    const defaultPath = typeof req.body?.defaultPath === 'string' && req.body.defaultPath.trim() && req.body.defaultPath.trim() !== 'default' ? req.body.defaultPath.trim() : undefined;
    const picked = await pickFile({
      title: 'Choose screening prompt file',
      ...(defaultPath ? { defaultPath } : {}),
      filters: [{ name: 'Prompt files', extensions: ['md', 'txt'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (!picked) {
      res.status(NOT_IMPLEMENTED).json({ error: 'File picker is not available. Paste the full file path instead.' });
      return;
    }
    return picked;
  }));
  api.post('/settings', need('any'), route((req, res) => {
    const { rule, scope = 'global', target, value, reset = false, unlock = false } = req.body ?? {};
    // Checked on exactly what is written: an id here names no change (only /settings/revert reads one).
    checkPermission(callerOf(res), { rule, scope, target, unlock });
    return settings.set({ rule, scope, ...(target ? { target: String(target) } : {}), value, reset: reset === true, unlock: unlock === true, by: 'dashboard', ...whoOf(callerOf(res)) });
  }));
  api.get('/settings/history', need('any'), route(() => ({ changes: settings.history() })));
  // Undo one recorded change ({id} from /settings/history), or return a value
  // to the layer below ({rule, scope?, target?}: a global value to its
  // default). A locked rule needs unlock: true, as POST /settings. Recorded as
  // a gateway decision naming the rule.
  api.post('/settings/revert', need('any'), route((req, res) => {
    const { id, rule, scope = 'global', target, unlock = false } = req.body ?? {};
    checkPermission(callerOf(res), req.body);
    const out = settings.revert({ id, rule, scope, ...(target ? { target: String(target) } : {}), unlock: unlock === true, by: 'dashboard', ...whoOf(callerOf(res)) });
    return { ...out, settings: settings.list(null) };
  }));

  // ------------------------------------------------------------ people (people.js), and agents with powers of their own (agentAccess.js)

  /** Only the hub's own dashboard gives a person or an agent a permission (DEVICES_PERMISSIONS_FROM_HUB). @type {import('express').RequestHandler} */
  const hubOnly = (req, res, next) => {
    const { device } = callerOf(res);
    if (!device) { next(); return; }
    const d = activity.decide({ constant: 'devices.DEVICES_PERMISSIONS_FROM_HUB', action: 'refuse', machine: device, summary: `Refused ${req.method} ${req.path} from '${device}': only the hub gives permissions`, detail: { device, path: req.path } });
    res.status(FORBIDDEN).json({ error: d.forAgent() });
  };
  /** @param {Record<string, {title: string, line: string, covers: readonly string[]}>} powers */
  const listed = (powers) => Object.entries(powers).map(([id, p]) => ({ id, ...p }));
  if (people) {
    const everyone = async () => ({ ...(await people.all()), powers: listed(PEOPLE_POWERS) });
    api.get('/people', need('devices.canChangeSettings', 'see who may do what'), route(everyone));
    api.post('/people', need('any'), hubOnly, route(async (req) => { await people.give(String(req.body?.login ?? ''), req.body?.powers); return everyone(); }));
    // Who uses a PC: {login}, or null for nobody in particular.
    api.post('/people/pcs/:id', need('any'), hubOnly, route(async (req) => { await people.use(String(req.params.id), req.body?.login == null ? null : String(req.body.login)); return everyone(); }));
  }
  if (access) {
    const agents = async () => ({ ...(await access.all()), powers: listed(PEOPLE_BOT_POWERS), parts: Object.fromEntries(Object.entries(TOOLS_ACCESS_POWERS).map(([id, p]) => [id, p.title])) });
    api.get('/agents', need('devices.canChangeSettings', 'see which agents have access'), route(agents));
    api.post('/agents/:id', need('any'), hubOnly, route(async (req) => {
      const { powers, machines, paused } = req.body ?? {};
      await access.update(String(req.params.id), { powers, machines, paused });
      return agents();
    }));
    api.post('/agents/:id/decline', need('any'), hubOnly, route(async (req) => { await access.decline(String(req.params.id)); return agents(); }));
    api.delete('/agents/:id', need('any'), hubOnly, route(async (req) => { await access.remove(String(req.params.id)); return agents(); }));
  }

  // ------------------------------------------------------------ connected agents (names only: never a session id, header or token)

  // Each machine sees only its own connections: the hub admin the hub's, a paired device its own (clients.js ownerOf).
  api.get('/clients', need('any'), route((_req, res) => router.clients.seenBy(callerOf(res))));

  // Every tool name, for the Settings Tools grids: each machine's Studio tools
  // (its live or cached list) and the gateway's own listed tools. Read-only.
  // off: what the router refuses (router.toolsOff), so a machine's grid shows a tool off everywhere as locked off.
  api.get('/tools', need('any'), route(() => {
    const never = new Set([...TOOLS_LEGACY_HIDDEN, ...TOOLS_SHADOWED]);
    const gateway = [...router.features.values()].filter((f) => !f.hidden).map((f) => f.name);
    // TOOLS_MACHINE_ARGUMENT: open_place and open_test_copy obey each machine's switches, so each machine lists them too.
    const perMachine = TOOLS_MACHINE_ARGUMENT.filter((n) => gateway.includes(n));
    const machines = Object.fromEntries([...router.backends.values()].map((b) => [b.id, [...new Set([...b.tools.map((t) => t.name), ...perMachine])].filter((n) => !never.has(n))]));
    const off = { everywhere: router.toolsOff().everywhere, machines: Object.fromEntries([...router.backends.keys()].map((id) => [id, router.toolsOff(id).here])) };
    // TOOLS_PLAIN_NAMES: what Settings shows above each tool's id.
    return { gateway, machines, off, names: TOOLS_PLAIN_NAMES };
  }));

  // ------------------------------------------------------------ keys (the Keys tab; never a value)
  // The user 2026-12-05: no accounts ("I never used the users thing"): /api/accounts is gone. The keys
  // and the cookie still sit on the uploads feature's one account, under the harbor.

  if (features.keys) {
    const keys = features.keys;
    const manage = (/** @type {string} */ what) => need('devices.canManageKeys', what);
    api.get('/keys', manage('see keys'), route(() => keys.list()));
    api.post('/keys', manage('add keys'), full('add keys'), route((req, res) => keys.add(req.body ?? {}, callerOf(res))));
    // The cookie's routes before /keys/:id, which would take 'cookie' for an id.
    api.post('/keys/cookie', manage('set the Roblox cookie'), full('set the Roblox cookie'), route((req, res) => keys.cookie.set(req.body?.value, callerOf(res))));
    api.delete('/keys/cookie', manage('remove the Roblox cookie'), route((req, res) => keys.cookie.remove(callerOf(res))));
    api.post('/keys/cookie/check', manage('check the Roblox cookie'), full('check the Roblox cookie'), route((req, res) => keys.cookie.check(callerOf(res))));
    // A screening engine's custom endpoint key (screening.codexEndpoint, screening.claudeEndpoint; :engine codex or claude), also before /keys/:id.
    api.post('/keys/screening-endpoint/:engine', manage('set a screening endpoint key'), full('set a screening endpoint key'), route((req) => keys.screeningEndpoint.set(req.params.engine, req.body?.value)));
    api.delete('/keys/screening-endpoint/:engine', manage('remove a screening endpoint key'), route((req) => keys.screeningEndpoint.remove(req.params.engine)));
    // A use's slot: {keyId} pins that key to it (off every other key), {keyId: null} unpins it, {keyId: 'studio'} is Studio's sign-in where it works.
    api.post('/keys/uses/:use', manage('assign keys'), route((req, res) => keys.assign(req.params.use, req.body?.keyId ?? null, callerOf(res))));
    api.post('/keys/:id', manage('replace keys'), full('replace keys'), route((req, res) => keys.replace(req.params.id, req.body ?? {}, callerOf(res))));
    api.delete('/keys/:id', manage('remove keys'), route((req, res) => keys.remove(req.params.id, callerOf(res))));
    api.post('/keys/:id/check', manage('check keys'), full('check keys with Roblox'), route((req) => keys.check(req.params.id)));
    // A person puts a key on hold by hand (KEYS_MANUAL_HOLD_TEXT): {reason?}; only clear-hold lifts it.
    api.post('/keys/:id/hold', manage('hold keys'), full('hold keys'), route((req, res) => keys.hold(req.params.id, req.body?.reason, callerOf(res))));
    // KEYS_HOLD_MODERATED (or a hold by hand): a person says it is over (never a timer or a check).
    api.post('/keys/:id/clear-hold', manage('clear key holds'), full('clear key holds'), route((req, res) => keys.clearHold(req.params.id, callerOf(res))));
  }

  // ------------------------------------------------------------ device tokens

  /**
   * A device may pair only as a machine with nothing more than itself: a token signs in as that machine, so one for the
   * hub, or for a machine with a permission this device lacks, would hand it what the hub did not give
   * (DEVICES_PERMISSIONS_FROM_HUB); and one for a machine, a new one too, whose agents may read where its own may not.
   * @param {Caller} caller @param {*} machine
   */
  const checkPairing = (caller, machine) => {
    if (caller.hub || !DEVICES_PERMISSIONS_FROM_HUB) return;
    const id = String(machine ?? '').trim();
    const offFor = (/** @type {string|null|undefined} */ m) => /** @type {string[]} */ (m && router.backends.has(m) ? rules.get('devices.files.noReading', { machine: m }) : []);
    const reads = offFor(caller.device).some((m) => m !== id && !offFor(id).includes(m));
    if (!id && !reads) return;
    const more = id === router.hub() ? 'is the hub' : reads ? 'may read files where it may not' : DEVICES_PERMISSIONS.some((p) => router.backends.has(id) && rules.get(p, { machine: id }) === true && !may(caller, p)) ? 'has permissions it lacks' : null;
    if (more) throw new RuleRefusal(activity.decide({ constant: 'devices.DEVICES_PERMISSIONS_FROM_HUB', action: 'refuse', machine: caller.device, summary: `Refused to pair '${id || 'a new machine'}' from '${caller.device}': '${id || 'a new machine'}' ${more}`, detail: { device: caller.device, target: id } }));
  };

  api.post('/devices/:machine/tokens', need('devices.canManageMachines', 'pair a device'), route(async (req, res) => {
    checkPairing(callerOf(res), req.params.machine);
    const token = await auth.issueDeviceToken(req.params.machine);
    activity.event({ type: 'device', machine: req.params.machine, message: `New dashboard token for '${req.params.machine}'` });
    return { machine: req.params.machine, token };
  }));
  // Unpairing (DEVICES_UNPAIR_REVOKES_ALL_TOKENS): every token goes, and a
  // device paired again starts view-only, as in v2 (its permissions back to their defaults, DEVICES_UNPAIR_RESETS_PERMISSIONS).
  api.delete('/devices/:machine/tokens', need('devices.canManageMachines', 'unpair a device'), route(async (req) => {
    const machine = req.params.machine;
    const revoked = await auth.revokeDeviceTokens(machine);
    // Its app's device link goes at once, not at its next reconnect (machines/deviceLink.js).
    devices?.drop(machine, 'unpaired');
    await people?.forget(machine);
    const given = router.backends.has(machine) ? DEVICES_UNPAIR_RESETS_PERMISSIONS.filter((rule) => rules.effective(rule, { machine }).from === 'machine') : [];
    for (const rule of given) store.set({ rule, scope: 'machine', target: machine, value: undefined, by: 'unpair' });
    activity.decide({
      constant: 'devices.DEVICES_UNPAIR_REVOKES_ALL_TOKENS', action: 'other', ...(router.backends.has(machine) ? { machine } : {}),
      summary: `Unpaired '${machine}': revoked ${revoked} token(s); its app and dashboard are refused until it is paired again${given.length ? ', and it starts view-only' : ''}`,
      detail: { machine, revoked },
    });
    if (given.length) onRulesChanged?.();
    return { machine, revoked };
  }));

  // ------------------------------------------------------------ Add a machine: by code

  if (adding) {
    /**
     * A route for Add a machine: its refusals answer one plain line ({error,
     * reason?, field?, step?}) with their own status, never an agent's text.
     * @param {(req: import('express').Request, res: import('express').Response) => *} fn @param {number} [ok]
     */
    const addRoute = (fn, ok = OK) => (/** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res) => {
      Promise.resolve().then(() => fn(req, res)).then((body) => { if (!res.headersSent) res.status(ok).json(body); }, (e) => {
        if (res.headersSent) return;
        if (!e?.plain) { fail(res, e); return; }
        res.status(statusOf(e)).json({ error: errorText(e), ...(e.reason ? { reason: e.reason } : {}), ...(e.field ? { field: e.field } : {}), ...(e.step ? { step: e.step } : {}) });
      });
    };
    const { pairing } = adding;
    // The hub's window makes a code (shown once), watches what became of it, or drops it. {attach: '<machine>'}
    // makes it for a listed machine, whose app then joins that machine (DEVICES_PAIR_FOR_MACHINE).
    api.get('/devices/pairing', need('devices.canManageMachines', 'pair a device'), addRoute(() => pairing.status()));
    api.post('/devices/pairing', need('devices.canManageMachines', 'pair a device'), addRoute((req, res) => { checkPairing(callerOf(res), req.body?.attach); return pairing.issue({ attach: req.body?.attach ?? null }); }, CREATED));
    api.delete('/devices/pairing', need('devices.canManageMachines', 'pair a device'), addRoute(() => pairing.cancel()));
    // The joining device: no token, only a valid code (DEVICES_PAIR_CODE_*).
    api.post('/pair', addRoute((req) => pairing.exchange(req.body), CREATED));
    // Renaming a machine (MACHINES_RENAME_AT_START): the id it would get (no change), and the rename itself.
    api.get('/machines/:machine/id', need('any'), addRoute((req) => adding.registry.previewId(req.params.machine, {
      ...(typeof req.query.label === 'string' ? { label: req.query.label } : {}), ...(typeof req.query.id === 'string' ? { id: idFromName(req.query.id) } : {}),
    })));
    api.post('/machines/:machine/rename', need('devices.canManageMachines', 'rename a machine'), addRoute((req) => {
      const out = adding.registry.rename(req.params.machine, { ...(typeof req.body?.label === 'string' ? { label: req.body.label } : {}), ...(typeof req.body?.id === 'string' ? { id: req.body.id } : {}), by: 'dashboard' });
      onRulesChanged?.();
      return out;
    }));
    // Remove a machine (MACHINES_REMOVE): never the hub; a machine paired by code loses its tokens.
    if (features.setup) {
      const setup = features.setup;
      api.delete('/machines/:id', need('devices.canManageMachines', 'remove a machine'), addRoute((req) => setup.removeMachine(String(req.params.id ?? ''), 'dashboard')));
    }
  }

  // ------------------------------------------------------------ setup (Devices' Get started card)

  if (features.setup) {
    const setup = features.setup;
    api.get('/setup', need('devices.canManageMachines', 'see the setup checklist'), route(() => setup.checklist()));
    api.post('/setup/hidden', need('devices.canManageMachines', 'hide the setup checklist'), route((req) => setup.setHidden(req.body?.hidden !== false)));
  }

  return api;
}
