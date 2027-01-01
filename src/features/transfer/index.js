// @ts-check
// Moving instances: copy_instance (serialize in a source Studio and park the
// bytes on the hub), paste_instance (fetch a parked copy into any Studio) and
// insert_instance (load a .rbxm/.rbxmx file from the hub's disk into any
// Studio, or pieces of a saved place, which search_place_file looks into: src/places). save_instances writes instances out as files, one each (saved.js). The bytes travel Studio -> relay -> Studio over HTTP, or base64 in
// chunks through execute_luau when a Studio can't use HTTP; they never enter
// an agent's context.
//
// The relay listens on 127.0.0.1 (relay.js). A remote machine whose app offers
// tunnels gets it at its own 127.0.0.1 through a forward over its app's device
// link (forward.js, machines/linkTunnel.js), whichever route that is on.
// Tailscale is the fallback address (the only one for an older app). Each Studio's reach is checked by a
// small Luau script (check.luau) whose answer is remembered per Studio and
// per machine.
// v2: server.js TransferStore, runTransferLuau(), transferCheck(),
// recordRelayCheck(), checkStudioRelay(), sweepStudioRelays(),
// checkRelayFor(), inlineCopy(), inlinePaste(), toolCopyInstance(),
// toolPasteInstance(), pasteParked(), toolInsertInstance(),
// ensureRelayForward(), relayUrlsFor(), initTransferNetwork(), transferRouter.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { RuleRefusal } from '../../rules/decision.js';
import { errorText } from '../../machines/backend.js';
import { fill, textOf, textResult } from '../../core/text.js';
import { TransferStore, isKey, newKey } from './store.js';
import { SavedSets } from './saved.js';
import { relayRouter, startRelay } from './relay.js';
import { createAppRelayForward } from './forward.js';
import { checkProblems, describeCheck, relayCause } from './check.js';
import { checkModelBytes, insertFolders, insertMaxBytes, readInsertFile } from './insert.js';
import { searchPlace, takeFromPlace } from '../../places/index.js';
import { SCRIPTS, fillLuau, luauString, luauStringList } from './luau.js';
import { NETWORK_RELAY_INTERNAL_PORT } from '../../constants/network.js';
import { besidePort } from '../../core/beside.js';
import { DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY } from '../../constants/devices.js';
import {
  TRANSFER_CHECK_FORGET_GONE_STUDIOS, TRANSFER_CHECK_KEEP_WORKING, TRANSFER_CHECK_RECHECK_MS, TRANSFER_CHECK_RETRY_MS, TRANSFER_CHECK_SKIP_TEST_COPIES,
  TRANSFER_CHECK_WAIT_FOR_FORWARD, TRANSFER_INLINE_ALLOWED, TRANSFER_INLINE_COPY_CHUNK_CHARS, TRANSFER_INLINE_PASTE_CHUNK_CHARS,
  TRANSFER_INSERT_ALWAYS_DELETE, TRANSFER_INSERT_EXAMPLE_PATH, TRANSFER_INSERT_MAX_MB, TRANSFER_PLACE_SEARCH_ROWS, TRANSFER_PASTE_DEFAULT_PARENT, TRANSFER_PASTE_DELETE_AFTER, TRANSFER_PASTE_KEEP_ON_FAILURE,
  TRANSFER_PASTE_KEEP_ON_FAILURE_TEXT, TRANSFER_RELAY_METADATA_MAX_CHARS, TRANSFER_RELAY_TOKEN_BYTES, TRANSFER_RELAY_TOKEN_SECRET_NAME, TRANSFER_RELAY_TTL_HOURS, TRANSFER_RELAY_TTL_HOURS_TEXT,
  TRANSFER_RELAY_V3_DEV_PORT, TRANSFER_REPORT_SNIPPET_CHARS, TRANSFER_TAILSCALE_BINARY, TRANSFER_TAILSCALE_CANDIDATES_UNIX,
  TRANSFER_TAILSCALE_CANDIDATES_WINDOWS, TRANSFER_TAILSCALE_TIMEOUT_MS, TRANSFER_TAILSCALE_UNPUBLISH_TIMEOUT_MS, TRANSFER_URL_ORDER,
  TRANSFER_RELAY_PORT, TRANSFER_PUBLIC_URL, TRANSFER_RBXM_INSTANCE_COUNT_AT, TRANSFER_RELAY_SWEEP_MS, TRANSFER_SAVED_KEY_HEADER, TRANSFER_SAVED_ROUND_BYTES, TRANSFER_SAVED_ROUND_FILES,
  TRANSFER_SAVED_ROUND_SECONDS,
} from '../../constants/transfer.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/router.js').Router} Router
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {import('../../core/callerFiles.js').CallFiles} CallFiles
 * @typedef {import('./check.js').CheckReport} CheckReport
 * @typedef {import('./forward.js').RelayForward} RelayForward
 * @typedef {{error: string, report?: undefined} | {report: Record<string, *>, error?: undefined}} LuauReport
 * @typedef {{stdout: string, stderr: string, error: Error|null}} TailscaleResult
 * @typedef {{mode?: 'http'|'inline', reason?: string, cause?: string|null, fix?: string|null, url?: string|null, placeId?: number|null,
 *   checkedAt?: number, attemptAt?: number, checking?: Promise<*>}} StudioRelay
 * @typedef {{mode?: 'http'|'inline', reason?: string, target?: string, checkedAt?: number, attemptAt?: number, checking?: Promise<*>}} MachineRelay
 * @typedef {{target_studio_id: string, state?: string, place?: {placeId?: number}|null, placeId?: number|null, placeProblem?: string}} StudioRow
 *
 * @typedef {object} TransferDeps
 * @property {() => string} [getToken]   the relay token; wins over secrets
 * @property {import('../../secrets/index.js').SecretStore} [secrets] where the relay token is kept (TRANSFER_RELAY_TOKEN_SECRET_NAME);
 *   without either, a random token per process (the gateway writes it into every script, so nothing else needs it)
 * @property {number} [relayPort]        listen and advertise this port instead of the rule (tests pass 0 for a free one)
 * @property {number} [relayListenPort]  listen here but advertise the rule's port (a doorway in front)
 * @property {(fullId: string, code: string) => Promise<ToolResult>} [runLuau] default: the router's execute_luau in Edit
 * @property {(args: string[], o?: {timeoutMs?: number}) => Promise<TailscaleResult>} [tailscale] runs the Tailscale CLI; tests pass a fake
 * @property {{baseline: (fullId: string) => number|null|undefined, read: (fullId: string) => Promise<number|null>, set: (fullId: string, step: number) => void}} [undo]
 *   the window's undo baseline (close_studio's "edited since it opened" mark); default none
 * @property {(fullId: string) => boolean} [isBusy]      background checks skip a Studio in a call or playtest
 * @property {(fullId: string) => boolean} [isBlocked]   background checks skip an unresponsive Studio
 * @property {(fullId: string) => boolean} [isTestCopy]  background checks skip test copies (TRANSFER_CHECK_SKIP_TEST_COPIES)
 * @property {{canTunnel: (machine: string) => boolean, tunnel: (machine: string, o: *) => import('../../machines/linkTunnel.js').LinkTunnel}|null} [devices]
 *   the device link (machines/deviceLink.js): a machine paired by code whose app offers tunnels gets the relay forward over it
 */

// Studio's own tool and datamodel names (protocol, not policy). Serializing
// and pasting run against the Edit datamodel (TRANSFER_EDIT_MODE_ONLY).
const EXECUTE_LUAU = 'execute_luau';
const DATAMODEL = 'Edit';

/** @param {*} value @param {boolean} [isError] */
const json = (value, isError = false) => textResult(JSON.stringify(value), isError);
const MINUTE_MS = 60_000; // not-a-rule: unit conversion
const HOUR_MINUTES = 60; // not-a-rule: unit conversion
const DAY_HOURS = 24; // not-a-rule: unit conversion
/** How long ago, in its largest unit. @param {number} ms */
function ageText(ms) {
  const minutes = Math.max(0, Math.floor(ms / MINUTE_MS));
  const hours = Math.floor(minutes / HOUR_MINUTES);
  const [n, unit] = hours >= DAY_HOURS ? [Math.floor(hours / DAY_HOURS), 'day'] : hours ? [hours, 'hour'] : [minutes, 'minute'];
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}
/** @param {string} fullId */
const machineOf = (fullId) => (String(fullId).includes(':') ? String(fullId).slice(0, String(fullId).indexOf(':')) : '');
/** A pending copy as agents see it: never the payload. @param {import('./store.js').TransferMeta} m */
const pendingRow = (m) => ({ key: m.key, name: m.name, bytes: m.bytes, createdAt: m.createdAt });

/** Runs the Tailscale CLI (TRANSFER_TAILSCALE_BINARY, else the usual install places, else PATH). */
function defaultTailscale(/** @type {string[]} */ args, { timeoutMs = TRANSFER_TAILSCALE_TIMEOUT_MS } = {}) {
  const candidates = process.platform === 'win32'
    ? TRANSFER_TAILSCALE_CANDIDATES_WINDOWS.map((c) => c.replace('%ProgramFiles%', process.env.ProgramFiles || 'C:\\Program Files'))
    : TRANSFER_TAILSCALE_CANDIDATES_UNIX;
  const binary = TRANSFER_TAILSCALE_BINARY ?? candidates.find((c) => fs.existsSync(c)) ?? 'tailscale';
  return new Promise((resolve) => {
    execFile(binary, args, { windowsHide: true, timeout: timeoutMs }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

/**
 * @param {{rules: Registry, activity: Activity, router: Router, machines?: *, dataDir: string, now?: () => number, deps?: TransferDeps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router, dataDir } = ctx;
  const deps = ctx.deps ?? {};
  const now = ctx.now ?? Date.now;
  const store = new TransferStore(dataDir, {
    now,
    onExpired: (gone) => activity.decide({
      constant: 'transfer.TRANSFER_RELAY_TTL_HOURS', action: 'other',
      summary: `Deleted ${gone.length} parked cop${gone.length === 1 ? 'y' : 'ies'} older than ${TRANSFER_RELAY_TTL_HOURS} h`,
      detail: { keys: gone.map((m) => m.key), ttlHours: TRANSFER_RELAY_TTL_HOURS },
    }),
  });
  const saved = new SavedSets(store.dir, { now });
  /** @type {NodeJS.Timeout|null} */
  let savedSweep = null;
  const randomToken = () => crypto.randomBytes(TRANSFER_RELAY_TOKEN_BYTES).toString('hex');
  let token = randomToken();
  const getToken = deps.getToken ?? (() => token);
  const tailscale = deps.tailscale ?? defaultTailscale;

  /** @type {import('./relay.js').RunningRelay|null} */
  let relay = null;
  let started = false;
  /** The port Studios are given (the relay's own, or the doorway's in front of it). */
  let advertisedPort = deps.relayPort ?? besidePort(TRANSFER_RELAY_V3_DEV_PORT) ?? TRANSFER_RELAY_PORT;
  /** @type {string|null} the tailnet address found at start */
  let discoveredPublicUrl = null;
  /** @type {string} 'pending' | 'disabled' | 'published' | 'failed: ...' | 'skipped: ...' */
  let tailscaleState = 'pending';
  /** @type {Map<string, {key: string, forward: RelayForward}>} */
  const forwards = new Map();
  /** @type {Map<string, StudioRelay>} target_studio_id -> its latest check */
  const studioRelay = new Map();
  /** @type {Map<string, MachineRelay>} machine -> its latest check */
  const relayChecks = new Map();
  /** @type {Set<string>} machines whose Studios are being checked in the background */
  const relaySweeps = new Set();

  const localUrl = () => `http://127.0.0.1:${advertisedPort}`;
  /** The tailnet address found at start (TRANSFER_PUBLIC_URL: never set by hand). */
  const publicUrl = () => TRANSFER_PUBLIC_URL || discoveredPublicUrl;
  /** @param {string} machine */
  const backendOf = (machine) => router.backends.get(machine);
  /** @param {string} machine */
  const isRemote = (machine) => Boolean(backendOf(machine)?.remote);

  // ------------------------------------------------------------------ the relay forward

  /** Whether this backend is paired by code with an app that offers tunnels (its forward rides the device link). @param {import('../../machines/backend.js').Backend} b */
  const overApp = (b) => b.machine?.transport?.kind === 'device' && typeof deps.devices?.tunnel === 'function' && deps.devices.canTunnel(b.id) === true;

  /** @param {import('../../machines/backend.js').Backend} b @returns {string|null} what identifies the forward it wants, or null */
  function wantedForward(b) {
    // Every machine paired by code whose app tunnels gets one (TRANSFER_FORWARD_ENABLED).
    if (!started || !b.enabled || !b.remote) return null;
    if (overApp(b)) return JSON.stringify(['app', advertisedPort]);
    return null;
  }

  /** Starts, restarts (its port changed) or stops one machine's forward. @param {import('../../machines/backend.js').Backend} b */
  function syncForward(b) {
    const key = wantedForward(b);
    const current = forwards.get(b.id);
    if (current && current.key === key) return;
    current?.forward.stop();
    forwards.delete(b.id);
    if (!key) return;
    const log = (/** @type {string} */ message) => activity.event({ type: 'transfer', machine: b.id, message });
    const onRetry = (/** @type {{delayMs: number, error: string|null}} */ { delayMs, error }) => activity.decide({
      constant: 'transfer.TRANSFER_FORWARD_RETRY_MIN_MS', action: 'retry', machine: b.id,
      summary: `Retrying the relay forward to '${b.id}' in ${Math.round(delayMs / 1000)} s${error ? ` (${error})` : ''}`,
      detail: { delayMs, error },
    });
    // The forward over the app's device link: its 127.0.0.1:<port> reaches this PC's relay.
    const forward = createAppRelayForward({ devices: /** @type {*} */ (deps.devices), name: b.id, port: advertisedPort, log, onRetry });
    forwards.set(b.id, { key, forward });
    forward.start();
  }

  /** Brings every machine's forward in line with the rules and machine list. */
  function syncForwards() {
    for (const b of router.backends.values()) syncForward(b);
    for (const [machine, entry] of forwards) {
      if (!router.backends.has(machine)) { entry.forward.stop(); forwards.delete(machine); }
    }
  }

  /** @param {string} machine */
  const forwardState = (machine) => forwards.get(machine)?.forward.state() ?? null;

  // ------------------------------------------------------------------ addresses

  /**
   * The addresses a Studio on this machine may reach the relay at, best
   * first: the hub's loopback address for a local machine; for a remote one
   * its forwarded loopback address (once its app says the forward is up), then
   * the tailnet address (TRANSFER_URL_ORDER). No machine has an address set
   * by hand (TRANSFER_MACHINE_URL).
   * @param {string} machine @returns {string[]}
   */
  function relayUrlsFor(machine) {
    const b = backendOf(machine);
    if (!b || !b.remote) return [localUrl()];
    syncForward(b);
    const forwarded = forwardState(machine) === 'up' ? localUrl() : null;
    const order = TRANSFER_URL_ORDER === 'forwardFirst' ? [forwarded, publicUrl()] : [publicUrl(), forwarded];
    return [...new Set(order.filter((u) => typeof u === 'string' && u))];
  }

  // ------------------------------------------------------------------ running Luau

  /**
   * Runs gateway housekeeping (work that edits nothing but leaves an undo
   * step, like the HttpEnabled flip) and moves the window's undo baseline past
   * it, provided nothing had been edited before.
   * @template T @param {string} fullId @param {() => Promise<T>} task @returns {Promise<T>}
   */
  async function keepingUndoBaseline(fullId, task) {
    const undo = deps.undo;
    const baseline = undo?.baseline(fullId) ?? null;
    if (!undo || baseline === null) return task();
    const before = await undo.read(fullId).catch(() => null);
    try {
      return await task();
    } finally {
      if (before === baseline) {
        const after = await undo.read(fullId).catch(() => null);
        if (after !== null) undo.set(fullId, after);
      }
    }
  }

  // The gateway's own scripts, not agent calls: forwarded as the router forwards Studio tools (the target's
  // checks, the time limit, the breaker), but never logged as an agent's call, never touching a test copy's
  // idle clock, and never refused because agents may not use execute_luau (tools.disabled, bug hunt G14).
  /** @param {string} fullId @param {string} code @returns {Promise<ToolResult>} */
  const runLuau = (fullId, code) => (deps.runLuau ? deps.runLuau(fullId, code) : router.forward(EXECUTE_LUAU, { target_studio_id: fullId, datamodel_type: DATAMODEL, code }, { capture: false, internal: true }));

  /**
   * Runs a script and parses the small JSON report it returns. A line with
   * the error prefix is a script-level failure.
   * @param {string} fullId @param {string} template @param {Record<string, string>} values @returns {Promise<LuauReport>}
   */
  async function runReport(fullId, template, values) {
    const prefix = 'TRANSFER_ERROR:';
    let result;
    try { result = await runLuau(fullId, fillLuau(template, values)); } catch (e) { return { error: `execute_luau on '${fullId}' failed: ${errorText(e)}` }; }
    const text = textOf(result);
    if (result.isError) return { error: `execute_luau on '${fullId}' failed: ${text}` };
    const at = text.indexOf(prefix);
    if (at >= 0) return { error: `${fullId}: ${text.slice(at + prefix.length).trim()}` };
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return { error: `Unexpected execute_luau output from '${fullId}': ${text.slice(0, TRANSFER_REPORT_SNIPPET_CHARS)}` };
    try { return { report: JSON.parse(text.slice(start, end + 1)) }; }
    catch { return { error: `Could not parse the report from '${fullId}': ${text.slice(0, TRANSFER_REPORT_SNIPPET_CHARS)}` }; }
  }

  /**
   * A transfer script with the relay address and token filled in. The
   * address is the one this Studio's last check reached, else its machine's best.
   * @param {string} fullId @param {string} template @param {Record<string, string>} values @param {{url?: string|null}} [o]
   * @returns {Promise<LuauReport>}
   */
  async function runTransferLuau(fullId, template, values, { url = null } = {}) {
    const machine = machineOf(fullId);
    const urls = relayUrlsFor(machine);
    const known = studioRelay.get(fullId)?.url;
    const baseUrl = url || (known && urls.includes(known) ? known : urls[0]);
    if (!baseUrl) return { error: `Machine '${machine}' is remote but the gateway has no address it can reach the relay at: its forward (over its app's link) is not up yet and no Tailscale address was found. Make sure Tailscale is running on this PC, or wait for the forward.` };
    return runReport(fullId, template, {
      BASE_URL: luauString(baseUrl), TOKEN: luauString(getToken()), REQUIRE_CLASS: luauString(''), SOURCE: luauString('paths'), FIRST: '1', MAX_FILES: '0', MAX_BYTES: '0', MAX_SECONDS: '0',
      ALLOW_TOGGLE: 'true', ...values, // TRANSFER_ALLOW_TOGGLE_HTTP_ENABLED
    });
  }

  // ------------------------------------------------------------------ checking a Studio can use the relay

  /**
   * Runs the check in a Studio. A machine with several relay addresses is
   * tried at each in turn, but only past a block another address could get
   * around (the allow list, or no answer). The answer kept is the first that
   * works; failing that the best address's, unless nothing answered there and
   * a later address got a reason a person can fix. The HttpEnabled flip leaves
   * an undo step, so the window's baseline moves past it.
   * sweep: a background check of one Studio, which leaves its machine's entry alone.
   * @param {string} fullId @param {{sweep?: boolean}} [o] @returns {Promise<CheckReport>}
   */
  async function transferCheck(fullId, { sweep = false } = {}) {
    const machine = machineOf(fullId);
    const remote = isRemote(machine);
    const urls = relayUrlsFor(machine);
    /** @type {CheckReport[]} */
    const checks = [];
    for (const url of urls.length ? urls : [null]) {
      const outcome = await keepingUndoBaseline(fullId, () => runTransferLuau(fullId, SCRIPTS.check, {}, { url }));
      if (outcome.error !== undefined) return { target: fullId, error: outcome.error };
      const check = /** @type {CheckReport} */ ({ target: fullId, ...outcome.report });
      checks.push(check);
      if (check.mode === 'http' || !check.serializationService) break;
      const cause = relayCause(check, { remote })?.cause;
      if (cause !== 'allowlist' && cause !== 'unreachable') break;
    }
    const check = checks.find((c) => c.mode === 'http')
      || (relayCause(checks[0], { remote })?.cause === 'unreachable' && checks.find((c) => relayCause(c, { remote })?.cause !== 'unreachable'))
      || checks[0];
    if (checks.length > 1) check.triedUrls = checks.map((c) => /** @type {string} */ (c.gatewayUrl));
    recordRelayCheck(check, { machine: !sweep });
    return check;
  }

  /**
   * Every check (an agent's preflight or a background one) updates its
   * Studio's entry and, unless it was a sweep, its machine's. A check that
   * could not run says nothing about the relay and leaves the last answer.
   * @param {CheckReport} check @param {{machine?: boolean}} [o]
   */
  function recordRelayCheck(check, { machine: updateMachine = true } = {}) {
    if (check.error || !check.serializationService || !check.mode) return;
    const machine = machineOf(check.target);
    const described = describeCheck(check, { remote: isRemote(machine) });
    const previousStudio = studioRelay.get(check.target) ?? {};
    if (previousStudio.mode && previousStudio.mode !== check.mode) activity.event({ type: 'transfer', machine, studio: check.target, message: `relay from ${check.target} (${check.place || '?'}): ${previousStudio.mode} -> ${check.mode}` });
    studioRelay.set(check.target, {
      ...previousStudio, mode: check.mode, reason: described.modeReason, cause: described.cause ?? null, fix: described.fix ?? null,
      url: check.mode === 'http' ? check.gatewayUrl ?? null : null, placeId: check.placeId ?? null, checkedAt: now(),
    });
    if (!updateMachine) return;
    const previous = relayChecks.get(machine) ?? {};
    const entry = { ...previous, mode: check.mode, reason: described.modeReason, target: check.target, checkedAt: now() };
    if (previous.mode && previous.mode !== entry.mode) activity.event({ type: 'transfer', machine, message: `relay from ${machine}: ${previous.mode} -> ${entry.mode}` });
    relayChecks.set(machine, entry);
  }

  /**
   * One Studio's own check, for the background. Whether HTTP reaches the
   * relay is a per-place setting, so each Studio is checked once when first
   * seen with a place; one that falls back is re-checked every
   * TRANSFER_CHECK_RECHECK_MS, and one that works is left alone
   * (TRANSFER_CHECK_KEEP_WORKING: each check leaves an undo step) until its
   * place changes or force asks again.
   * @param {string} fullId @param {{force?: boolean, placeId?: number|null}} [o]
   */
  async function checkStudioRelay(fullId, { force = false, placeId = null } = {}) {
    const entry = studioRelay.get(fullId) ?? {};
    if (entry.checking) return entry.checking.then(() => studioRelay.get(fullId));
    const at = now();
    const samePlace = !placeId || !entry.placeId || Number(entry.placeId) === Number(placeId);
    if (!force && samePlace && TRANSFER_CHECK_KEEP_WORKING && entry.mode === 'http') return entry;
    if (!force && samePlace && entry.checkedAt && at - entry.checkedAt < TRANSFER_CHECK_RECHECK_MS) return entry;
    if (!force && entry.attemptAt && at - entry.attemptAt < TRANSFER_CHECK_RETRY_MS) return entry;
    entry.attemptAt = at;
    entry.checking = transferCheck(fullId, { sweep: !force })
      .catch(() => null)
      .finally(() => { const current = studioRelay.get(fullId); if (current) delete current.checking; });
    studioRelay.set(fullId, entry);
    await entry.checking;
    return studioRelay.get(fullId);
  }

  /** @param {StudioRow} s */
  const placeIdOf = (s) => s.place?.placeId ?? s.placeId ?? null;
  /** @param {StudioRow} s */
  const hasPlace = (s) => Boolean(s.place) || (s.placeId !== undefined && s.placeId !== null);

  /**
   * Background: checks each listed Studio that has a place and is free, one
   * at a time per machine. Test copies are skipped (they come and go); a
   * preflight there still records its answer. A machine whose forward is
   * still coming up waits (TRANSFER_CHECK_WAIT_FOR_FORWARD), or every Studio
   * there would settle on the fallback address.
   * @param {StudioRow[]} studios
   */
  function sweepStudioRelays(studios) {
    /** @type {Map<string, StudioRow[]>} */
    const byMachine = new Map();
    for (const studio of studios) {
      const fullId = studio.target_studio_id;
      if (!hasPlace(studio) || (studio.state && studio.state !== 'ok')) continue;
      if (deps.isBlocked?.(fullId) || deps.isBusy?.(fullId) || (TRANSFER_CHECK_SKIP_TEST_COPIES && deps.isTestCopy?.(fullId))) continue;
      const machine = machineOf(fullId);
      if (!byMachine.has(machine)) byMachine.set(machine, []);
      byMachine.get(machine)?.push(studio);
    }
    /** @type {Promise<void>[]} */
    const runs = [];
    for (const [machine, list] of byMachine) {
      if (relaySweeps.has(machine)) continue;
      if (TRANSFER_CHECK_WAIT_FOR_FORWARD && forwardState(machine) === 'starting') continue;
      relaySweeps.add(machine);
      runs.push((async () => {
        for (const studio of list) await checkStudioRelay(studio.target_studio_id, { placeId: placeIdOf(studio) }).catch(() => {});
      })().finally(() => relaySweeps.delete(machine)));
    }
    return Promise.all(runs).then(() => {});
  }

  /**
   * Checks one machine through a Studio that has a place open (a bare window
   * cannot run Luau). force skips the freshness wait (the dashboard's Re-check).
   * @param {string} machine @param {StudioRow[]} studios @param {{force?: boolean}} [o]
   */
  async function checkRelayFor(machine, studios, { force = false } = {}) {
    const entry = relayChecks.get(machine) ?? {};
    if (entry.checking) return entry.checking.then(() => relayChecks.get(machine));
    const at = now();
    if (!force && entry.checkedAt && at - entry.checkedAt < TRANSFER_CHECK_RECHECK_MS) return entry;
    if (!force && entry.attemptAt && at - entry.attemptAt < TRANSFER_CHECK_RETRY_MS) return entry;
    const mine = studios.filter((s) => machineOf(s.target_studio_id) === machine);
    const candidate = mine.find(hasPlace) || mine.find((s) => !/not open/i.test(s.placeProblem ?? ''));
    if (!candidate) return entry;
    entry.attemptAt = at;
    entry.checking = transferCheck(candidate.target_studio_id)
      .catch(() => null)
      .finally(() => { const current = relayChecks.get(machine); if (current) delete current.checking; });
    relayChecks.set(machine, entry);
    await entry.checking;
    return relayChecks.get(machine);
  }

  /**
   * Drops the answers of Studios that are gone, except on machines whose
   * Studio list just failed, so answers survive an outage.
   * @param {Iterable<string>} listedIds @param {Iterable<string>} [failedMachines]
   */
  function forgetGoneStudios(listedIds, failedMachines = []) {
    if (!TRANSFER_CHECK_FORGET_GONE_STUDIOS) return;
    const listed = new Set(listedIds);
    const failed = new Set(failedMachines);
    for (const [fullId, entry] of studioRelay) {
      if (!listed.has(fullId) && !failed.has(machineOf(fullId)) && !entry.checking) studioRelay.delete(fullId);
    }
  }

  /** A Studio's relay answer for the Studio list and dashboard, or null. @param {string} fullId */
  function studioRelaySummary(fullId) {
    const entry = studioRelay.get(fullId);
    if (!entry?.mode) return entry?.checking ? { mode: null, checking: true } : null;
    return {
      mode: entry.mode, reason: entry.reason, ...(entry.url ? { url: entry.url } : {}),
      ...(entry.mode === 'inline' ? { cause: entry.cause, fix: entry.fix } : {}),
      checkedAt: new Date(/** @type {number} */ (entry.checkedAt)).toISOString(), checking: Boolean(entry.checking),
    };
  }

  /** A machine's latest check, plus which of its Studios fall back. @param {string} machine */
  function relaySummary(machine) {
    const entry = relayChecks.get(machine);
    const blocked = [...studioRelay].filter(([fullId, s]) => machineOf(fullId) === machine && s.mode === 'inline').map(([fullId]) => fullId);
    if (!entry?.mode) return { mode: null, checking: Boolean(entry?.checking), blocked };
    return { mode: entry.mode, reason: entry.reason, target: entry.target, checkedAt: new Date(/** @type {number} */ (entry.checkedAt)).toISOString(), checking: Boolean(entry.checking), blocked };
  }

  // ------------------------------------------------------------------ the inline path

  /**
   * Refuses when a Studio can't use HTTP and the inline fallback is off;
   * otherwise records that the copy goes the inline way.
   * @param {CheckReport} check @param {string} tool
   */
  function inlineOrRefuse(check, tool) {
    const machine = machineOf(check.target);
    const reason = describeCheck(check, { remote: isRemote(machine) }).modeReason;
    if (!TRANSFER_INLINE_ALLOWED) {
      throw new RuleRefusal(activity.decide({ constant: 'transfer.TRANSFER_INLINE_ALLOWED', action: 'refuse', machine, studio: check.target, summary: `Refused ${tool} on ${check.target}: no HTTP and no inline fallback`, detail: { target: check.target, reason } }));
    }
    activity.decide({ constant: 'transfer.TRANSFER_INLINE_ALLOWED', action: 'other', machine, studio: check.target, summary: `${tool} on ${check.target} goes the inline way: ${reason}`, detail: { tool, target: check.target } });
  }

  /**
   * Serializes in a Studio without HTTP: the bytes are staged as base64 in a
   * non-archivable ServerStorage folder and read back in chunks.
   * @param {string} fullId @param {string[]} paths @param {string} label @param {Record<string, string>|null} [each] save_instances: one serialization per instance, with these values
   * @returns {Promise<LuauReport>}
   */
  async function inlineCopy(fullId, paths, label, each = null) {
    const key = newKey();
    const begin = await runTransferLuau(fullId, each ? SCRIPTS.inlineCopyBeginEach : SCRIPTS.inlineCopyBegin, { KEY: luauString(key), PATHS: luauStringList(paths), CHUNK: String(TRANSFER_INLINE_COPY_CHUNK_CHARS), ...each });
    if (begin.error !== undefined || begin.report.bytes === 0) return begin;
    const b = begin.report;
    const pieces = [];
    for (let index = 1; index <= b.chunks; index++) {
      const part = await runTransferLuau(fullId, SCRIPTS.inlineCopyChunk, { KEY: luauString(key), INDEX: String(index), LAST: index === b.chunks ? 'true' : 'false' });
      if (part.error !== undefined) return part;
      pieces.push(part.report.chunk);
    }
    const encoded = pieces.join('');
    if (encoded.length !== b.encodedLength) return { error: `${fullId}: inline copy received ${encoded.length} base64 characters but Studio staged ${b.encodedLength}.` };
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length !== b.bytes) return { error: `${fullId}: inline copy decoded ${bytes.length} bytes but Studio serialized ${b.bytes}.` };
    const meta = store.put(bytes, { key, name: label, source: `${b.place || ''}` });
    return { report: { status: 'uploaded', key: meta.key, bytes: meta.bytes, count: b.count, instances: b.instances, shortNames: b.shortNames, each: b.each, expiresAt: meta.expiresAt, chunks: b.chunks } };
  }

  /** @param {string} fullId @param {string} key @param {string} parentPath @returns {Promise<LuauReport>} */
  async function inlinePaste(fullId, key, parentPath) {
    const found = store.get(key);
    if (!found) return { error: `No pending copy with key '${key}'.` };
    const encoded = found.bytes.toString('base64');
    const chunks = Math.max(1, Math.ceil(encoded.length / TRANSFER_INLINE_PASTE_CHUNK_CHARS));
    for (let index = 1; index <= chunks; index++) {
      const data = encoded.slice((index - 1) * TRANSFER_INLINE_PASTE_CHUNK_CHARS, index * TRANSFER_INLINE_PASTE_CHUNK_CHARS);
      const part = await runTransferLuau(fullId, SCRIPTS.inlinePasteChunk, { KEY: luauString(key), INDEX: String(index), DATA: luauString(data) });
      if (part.error !== undefined) return part;
    }
    const end = await runTransferLuau(fullId, SCRIPTS.inlinePasteEnd, { KEY: luauString(key), PARENT_PATH: luauString(parentPath), CHUNKS: String(chunks), EXPECTED_BYTES: String(found.bytes.length) });
    if (end.error !== undefined) return end;
    return { report: { ...end.report, chunks } };
  }

  /**
   * The destination half of a paste, shared by paste_instance and
   * insert_instance: bring parked bytes into a Studio whose check already
   * ran, deserialize them under parentPath, and delete the copy unless keep.
   * @param {string} destination @param {string} key @param {CheckReport} check @param {{parentPath?: string, keep?: boolean, tool: string}} o
   * @returns {Promise<LuauReport>}
   */
  async function pasteParked(destination, key, check, { parentPath = TRANSFER_PASTE_DEFAULT_PARENT, keep = false, tool }) {
    if (check.mode === 'http') return runTransferLuau(destination, SCRIPTS.download, { KEY: luauString(key), PARENT_PATH: luauString(parentPath), KEEP: keep ? 'true' : 'false' });
    inlineOrRefuse(check, tool);
    const down = await inlinePaste(destination, key, parentPath);
    if (down.error === undefined) { down.report.kept = keep; down.report.deletedFromGateway = keep ? false : store.delete(key); }
    return down;
  }

  // ------------------------------------------------------------------ the tools

  /** Validates the Studio a call names (unknown or turned-off machines are refused by the router). @param {*} raw @param {string} tool */
  const targetOf = (raw, tool) => router.target(raw, tool).fullId;

  /** @param {Record<string, *>} args @returns {Promise<ToolResult>} */
  async function copyInstance(args = {}) {
    const raw = String(args.target_studio_id ?? '').trim();
    if (!raw) return textResult('copy_instance requires target_studio_id (the SOURCE Studio, machine-prefixed, from list_roblox_studios).', true);
    const paths = Array.isArray(args.instance_paths) ? args.instance_paths.map((p) => String(p).trim()).filter(Boolean) : [];
    if (!paths.length && args.check_only !== true) return textResult('copy_instance requires instance_paths, e.g. ["game.Workspace.House"] (full DataModel paths of creatable instances; services cannot be copied). Pass check_only: true to only run the HttpService/SerializationService preflight.', true);
    const source = targetOf(raw, 'copy_instance');
    const check = await transferCheck(source);
    const problem = checkProblems(check);
    if (problem) return json({ ok: false, stage: 'preflight', error: problem }, true);
    const remote = isRemote(machineOf(source));
    if (args.check_only === true) return json({ ok: true, stage: 'preflight', mode: check.mode, check: describeCheck(check, { remote }) });
    const label = String(args.label || paths.join(', ')).slice(0, TRANSFER_RELAY_METADATA_MAX_CHARS);
    if (check.mode !== 'http') inlineOrRefuse(check, 'copy_instance');
    // Copying out edits nothing, but the HttpEnabled flip leaves an undo step.
    const up = await keepingUndoBaseline(source, () => (check.mode === 'http'
      ? runTransferLuau(source, SCRIPTS.upload, { PATHS: luauStringList(paths), LABEL: luauString(label) })
      : inlineCopy(source, paths, label)));
    if (up.error !== undefined) return json({ ok: false, stage: 'copy', mode: check.mode, error: up.error }, true);
    const r = up.report;
    activity.event({ type: 'transfer', machine: machineOf(source), studio: source, message: `copied ${r.count} instance(s), ${r.bytes} bytes, key ${r.key} (${check.mode})` });
    return json({ ok: true, stage: 'copied', mode: check.mode, key: r.key, count: r.count, bytes: r.bytes, expiresAt: r.expiresAt });
  }

  /**
   * Saves every instance of one call into a set, a round at a time.
   * @param {string} source @param {CheckReport} check @param {{from: 'paths'|'children'|'selected', paths: string[]}} what @param {ReturnType<SavedSets['begin']>} set
   * @returns {Promise<{error: string}|{files: Record<string, *>[], failed: {path: string, error: string}[]}>}
   */
  async function saveRounds(source, check, { from, paths }, set) {
    /** @type {Record<string, *>[]} */
    const files = [];
    /** @type {{path: string, error: string}[]} */
    const failed = [];
    /** @type {number|null} */
    let total = null;
    for (let first = 1; ;) {
      const each = { SOURCE: luauString(from), FIRST: String(first), MAX_FILES: String(TRANSFER_SAVED_ROUND_FILES), MAX_BYTES: String(TRANSFER_SAVED_ROUND_BYTES), MAX_SECONDS: String(TRANSFER_SAVED_ROUND_SECONDS) };
      const up = check.mode === 'http' ? await runTransferLuau(source, SCRIPTS.uploadEach, { PATHS: luauStringList(paths), LABEL: luauString('save_instances'), ...each }) : await inlineCopy(source, paths, 'save_instances', each);
      if (up.error !== undefined) return { error: up.error };
      const r = up.report;
      total ??= r.each.total;
      if (r.each.total !== total) return { error: `${source}: what was to be saved changed from ${total} to ${r.each.total} instances while it was being saved; nothing was kept. Save again.` };
      const bytes = r.key ? store.get(r.key)?.bytes : Buffer.alloc(0);
      if (r.key) store.delete(r.key);
      if (bytes?.length !== r.bytes) return { error: `${source}: ${r.bytes} bytes were sent and ${bytes?.length ?? 0} arrived` };
      let at = 0;
      for (const f of r.each.files) {
        if (f.error) { failed.push({ path: f.path ?? paths[f.index - 1], error: f.error }); continue; }
        const own = bytes.subarray(at, at + f.bytes);
        at += f.bytes;
        const file = set.add(f.name, own);
        const held = own.length >= TRANSFER_RBXM_INSTANCE_COUNT_AT + Int32Array.BYTES_PER_ELEMENT ? own.readInt32LE(TRANSFER_RBXM_INSTANCE_COUNT_AT) : 0;
        files.push({
          path: f.path, file, class: f.class, instances: held, bytes: f.bytes,
          ...(held < f.instances ? { left_out: f.instances - held } : {}), ...(file !== `${f.name}.rbxm` ? { name: f.name } : {}), ...(f.sameName ? { same_name: f.sameName } : {}),
        });
      }
      if (!r.each.next) return { files, failed };
      first = r.each.next;
    }
  }

  /** How an agent on another PC fetches a set: the relay, at the address its own PC reaches it. @param {string} device @param {string} key */
  function downloadFor(device, key) {
    const base = relayUrlsFor(device)[0];
    if (!base) return { problem: `the files are saved, but '${device}' has no way to the hub's relay right now; save them again once its app is connected` };
    const header = `${TRANSFER_SAVED_KEY_HEADER}: ${key}`;
    return { url: `${base}/saved`, header, run: [`curl -fsS -H "${header}" -o saved.tar ${base}/saved`, 'tar -xf saved.tar'] };
  }

  /**
   * What a call's model or place file is read by: the hub's disk, or the disk of the PC its agent runs on, through that PC's
   * app (core/callerFiles.js). Only the piece that was asked for, or a whole model file, comes over.
   * @param {string} given @param {{files?: CallFiles}} callCtx
   */
  function diskOf(given, { files }) {
    const at = files && given ? files.where(given) : { machine: null, path: given };
    /** @param {{tool?: string, read?: boolean, place?: boolean, studio?: string}} o */
    const hubs = { file: at.path, read: async (/** @type {*} */ o) => readInsertFile(at.path, { rules, activity, ...o }), search: searchPlace, take: takeFromPlace };
    if (!files || at.machine === null) return hubs;
    return {
      file: at.path,
      /** @param {{tool?: string, read?: boolean, place?: boolean, studio?: string}} o */
      read: async (o) => {
        const from = await files.stat(at.path, { within: /** @type {string[]} */ (rules.get('transfer.insert.allowedFolders')) });
        const ok = readInsertFile(at.path, { rules, activity, ...o, from });
        if ('error' in ok || o.read === false || o.place) return ok;
        const bytes = await files.bytes(from.path, from);
        checkModelBytes(bytes, at.path, (init) => { throw new RuleRefusal(activity.decide({ ...init, ...(o.studio ? { studio: o.studio, machine: machineOf(o.studio) } : {}) })); });
        return { ...ok, bytes };
      },
      /** @type {typeof searchPlace} */
      search: (file, query) => files.ask('files.search', { path: file, query }),
      /** @type {typeof takeFromPlace} */
      take: async (file, paths) => {
        const { piece, size, ...about } = await files.ask('files.take', { path: file, paths });
        try {
          if (size > insertMaxBytes()) throw new Error(tooBig(size));
          const all = [];
          for (let offset = 0; offset < size;) {
            const bytes = Buffer.from(String((await files.ask('files.piece', { piece, offset })).data ?? ''), 'base64');
            if (!bytes.length) throw new Error(`the piece ended at ${offset} of ${size} bytes`);
            offset += bytes.length;
            all.push(bytes);
          }
          return { bytes: Buffer.concat(all), ...about };
        } finally { await files.ask('files.drop', { piece }).catch(() => {}); } // its app gives it up by itself
      },
    };
  }
  const tooBig = (/** @type {number} */ size) => `That piece is ${size} bytes, and one insert takes at most ${TRANSFER_INSERT_MAX_MB} MB. Take it in parts.`;

  /** @param {Record<string, *>} args @param {{session?: string, files?: CallFiles}} [callCtx] @returns {Promise<ToolResult>} */
  async function saveInstances(args = {}, callCtx = {}) {
    const raw = String(args.target_studio_id ?? '').trim();
    if (!raw) return textResult('save_instances requires target_studio_id (the Studio that has the instances, machine-prefixed, from list_roblox_studios).', true);
    const paths = Array.isArray(args.instance_paths) ? args.instance_paths.map((p) => String(p).trim()).filter(Boolean) : [];
    const parent = String(args.children_of ?? '').trim();
    /** @type {{from: 'paths'|'children'|'selected', paths: string[]}[]} */
    const asked = [...(paths.length ? [/** @type {const} */ ({ from: 'paths', paths })] : []), ...(parent ? [/** @type {const} */ ({ from: 'children', paths: [parent] })] : []), ...(args.selected === true ? [/** @type {const} */ ({ from: 'selected', paths: [] })] : [])];
    if (asked.length !== 1) return textResult('save_instances takes one of: instance_paths (e.g. ["game.Workspace.House"]), children_of (each child of that instance), or selected: true (what is selected in that Studio).', true);
    const source = targetOf(raw, 'save_instances');
    const check = await transferCheck(source);
    const problem = checkProblems(check);
    if (problem) return json({ ok: false, stage: 'preflight', error: problem }, true);
    if (check.mode !== 'http') inlineOrRefuse(check, 'save_instances');
    const set = saved.begin();
    /** @type {Awaited<ReturnType<typeof saveRounds>>} */
    let got;
    // Saving edits nothing, but the HttpEnabled flip leaves an undo step.
    try { got = await keepingUndoBaseline(source, () => saveRounds(source, check, asked[0], set)); } catch (e) { set.drop(); throw e; }
    if ('error' in got || !got.files.length) {
      set.drop();
      return json({ ok: false, stage: 'save', mode: check.mode, ...('error' in got ? { error: got.error } : { error: got.failed.length ? 'none of the instances could be saved' : 'there is nothing there to save', failed: got.failed }) }, true);
    }
    const { files, failed } = got;
    const { key, expiresAt } = set.finish();
    const device = router.clients.deviceOf(callCtx.session);
    // On a paired PC the folder is there when the answer is; where its app can't take files yet, the two commands that fetch them.
    let folder = device ? '' : set.folder;
    if (device && callCtx.files?.can('files.begin')) {
      try { folder = await callCtx.files.give(set.folder); } catch (e) { activity.event({ type: 'transfer', machine: device, message: `saved files could not be sent to '${device}': ${errorText(e)}` }); }
    }
    const bytes = files.reduce((n, f) => n + f.bytes, 0);
    activity.event({ type: 'transfer', machine: machineOf(source), studio: source, message: `saved ${files.length} instance(s) as files, ${bytes} bytes${device ? `, for an agent on '${device}'` : ''} (${check.mode})` });
    return json({ ok: failed.length === 0, stage: 'saved', mode: check.mode, count: files.length, bytes, ...(folder ? { folder } : { download: downloadFor(/** @type {string} */ (device), key) }), ...(folder && device ? { files_on: device } : {}), files, ...(failed.length ? { failed } : {}), expiresAt });
  }

  /** @param {Record<string, *>} args @returns {Promise<ToolResult>} */
  async function pasteInstance(args = {}) {
    const pending = store.list();
    if (args.discard === true) {
      const key = String(args.key ?? '').trim();
      if (!isKey(key)) return textResult('discard: true requires the key of the copy to delete (paste_instance with check_only: true lists the pending keys).', true);
      const deleted = store.delete(key);
      if (deleted) activity.event({ type: 'transfer', message: `discarded ${key}` });
      return json({ ok: true, stage: 'discarded', key, deleted });
    }
    const raw = String(args.target_studio_id ?? '').trim();
    if (!raw) return textResult('paste_instance requires target_studio_id (the DESTINATION Studio, machine-prefixed, from list_roblox_studios).', true);
    const destination = targetOf(raw, 'paste_instance');
    let key = String(args.key ?? '').trim();
    if (args.check_only !== true) {
      if (!key) {
        if (!pending.length) return textResult('Nothing to paste: no pending copies on the gateway. Run copy_instance on the source Studio first.', true);
        // Never a guess: the newest copy may be another agent's.
        return json({ ok: false, error: 'paste_instance needs key: the key copy_instance gave you. Nothing was pasted. The copies waiting are listed in pending; another agent may have made some of them.', pending: pending.map(pendingRow) }, true);
      }
      if (!isKey(key) || !store.get(key)) return json({ ok: false, error: `No pending copy with key '${key}' (already pasted, expired, or never copied).`, pending: pending.map(pendingRow) }, true);
    }
    const check = await transferCheck(destination);
    const problem = checkProblems(check);
    if (problem) return json({ ok: false, stage: 'preflight', error: problem }, true);
    if (args.check_only === true) return json({ ok: true, stage: 'preflight', mode: check.mode, check: describeCheck(check, { remote: isRemote(machineOf(destination)) }), pending: pending.map(pendingRow) });
    const parentPath = String(args.destination_parent || TRANSFER_PASTE_DEFAULT_PARENT);
    const keep = args.keep === true || !TRANSFER_PASTE_DELETE_AFTER;
    const down = await pasteParked(destination, key, check, { parentPath, keep, tool: 'paste_instance' });
    if (down.error !== undefined) {
      const note = TRANSFER_PASTE_KEEP_ON_FAILURE ? fill(TRANSFER_PASTE_KEEP_ON_FAILURE_TEXT, { key }) : undefined;
      if (!TRANSFER_PASTE_KEEP_ON_FAILURE) store.delete(key);
      return json({ ok: false, stage: 'paste', mode: check.mode, key, error: down.error, ...(note ? { note } : {}) }, true);
    }
    const r = down.report;
    activity.event({ type: 'transfer', machine: machineOf(destination), studio: destination, message: `pasted key ${key} into ${r.parent} (${check.mode})` });
    return json({ ok: true, stage: 'pasted', mode: check.mode, key, count: r.count, bytes: r.bytes, parent: r.parent, instances: r.instances, deletedFromGateway: r.deletedFromGateway, kept: r.kept });
  }

  /**
   * A model file's bytes into a Studio whose check already ran.
   * @param {string} destination @param {CheckReport} check @param {Buffer} bytes @param {{name: string, source: string, parentPath: string}} o @returns {Promise<LuauReport>}
   */
  async function insertBytes(destination, check, bytes, { name, source, parentPath }) {
    const meta = store.put(bytes, { name, source });
    try { return await pasteParked(destination, meta.key, check, { parentPath, keep: false, tool: 'insert_instance' }); }
    catch (e) { if (e instanceof RuleRefusal) throw e; return { error: errorText(e) }; }
    finally { if (TRANSFER_INSERT_ALWAYS_DELETE) store.delete(meta.key); }
  }

  /**
   * For run_playtest: staged models into one of its own copies, each under its own parent. Answers why it could not, or null.
   * @param {string} destination @param {{name: string, bytes: Buffer, parentPath: string}[]} models @returns {Promise<string|null>}
   */
  async function insertModels(destination, models) {
    const check = await transferCheck(destination);
    const problem = checkProblems(check);
    if (problem) return problem;
    for (const { name, bytes, parentPath } of models) {
      const down = await insertBytes(destination, check, bytes, { name, source: `run:${name}`, parentPath });
      if (down.error !== undefined) return `${name}: ${down.error}`;
    }
    return null;
  }
  /**
   * A model file as insert_instance reads it (its allowed folders, its size), a refusal as an error.
   * @param {string} file @param {boolean} [inside] for a copy of a file on a paired PC: whether it is in an allowed folder there
   */
  const readModelFile = (file, inside) => {
    try {
      if (inside === undefined) return readInsertFile(file, { rules, activity });
      const ok = readInsertFile(file, { rules, activity, from: { path: file, kind: 'file', size: fs.statSync(file).size, modifiedAt: 0, inside } });
      if ('error' in ok) return ok;
      const bytes = fs.readFileSync(file);
      checkModelBytes(bytes, file, (init) => { throw new RuleRefusal(activity.decide(init)); });
      return { ...ok, bytes };
    } catch (e) { if (e instanceof RuleRefusal) return { error: e.message }; throw e; }
  };

  /** @param {Record<string, *>} args @param {{files?: CallFiles}} [callCtx] @returns {Promise<ToolResult>} */
  async function insertInstance(args = {}, callCtx = {}) {
    const raw = String(args.target_studio_id ?? '').trim();
    if (!raw) return textResult('insert_instance requires target_studio_id (the DESTINATION Studio, machine-prefixed, from list_roblox_studios).', true);
    const destination = targetOf(raw, 'insert_instance');
    const checkOnly = args.check_only === true;
    const pieces = Array.isArray(args.instance_paths) ? args.instance_paths.map((p) => String(p).trim()).filter(Boolean) : [];
    if (!pieces.length && /\.rbxl$/i.test(String(args.file_path ?? '').trim())) return json({ ok: false, stage: 'file', error: 'That is a place file. Name what you need from it in instance_paths; search_place_file finds the paths.' }, true);
    const disk = diskOf(String(args.file_path ?? '').trim(), callCtx);
    const read = await disk.read({ read: !checkOnly, studio: destination, place: pieces.length > 0 });
    if ('error' in read) return json({ ok: false, stage: 'file', error: read.error }, true);
    const check = await transferCheck(destination);
    const problem = checkProblems(check);
    if (problem) return json({ ok: false, stage: 'preflight', error: problem }, true);
    if (checkOnly) return json({ ok: true, stage: 'preflight', mode: check.mode, file: read.file, bytes: read.size, check: describeCheck(check, { remote: isRemote(machineOf(destination)) }) });
    const parentPath = String(args.destination_parent || TRANSFER_PASTE_DEFAULT_PARENT);
    const name = /** @type {string} */ (read.file.split(/[\\/]/).at(-1));
    /** @type {Awaited<ReturnType<typeof takeFromPlace>>|null} */
    let piece = null;
    if (pieces.length) {
      try { piece = await disk.take(read.file, pieces); } catch (e) { return json({ ok: false, stage: 'file', file: read.file, error: errorText(e) }, true); }
      if (piece.bytes.length > insertMaxBytes()) return json({ ok: false, stage: 'file', file: read.file, error: tooBig(piece.bytes.length) }, true);
    }
    const bytes = piece?.bytes ?? /** @type {Buffer} */ (read.bytes);
    const down = await insertBytes(destination, check, bytes, { name, source: `file:${read.file}`, parentPath });
    if (down.error !== undefined) return json({ ok: false, stage: 'insert', mode: check.mode, file: read.file, error: down.error }, true);
    const r = down.report;
    activity.event({ type: 'transfer', machine: machineOf(destination), studio: destination, message: `inserted ${name} (${bytes.length} bytes) into ${r.parent} (${check.mode})` });
    return json({ ok: true, stage: 'inserted', mode: check.mode, file: read.file, count: r.count, bytes: r.bytes, parent: r.parent, instances: r.instances, ...(piece ? pieceNotes(piece) : {}) });
  }

  /** How old a saved place is. @param {import('../../places/index.js').Saved} saved */
  const age = (saved) => ({ file_saved_at: saved.savedAt, file_age: ageText(now() - Date.parse(saved.savedAt)) });

  /** What an agent should know about a piece of a saved place. @param {Awaited<ReturnType<typeof takeFromPlace>>} piece */
  const pieceNotes = (piece) => ({
    ...age(piece.saved), taken: piece.roots, instances_inside: piece.count,
    ...(piece.emptied.length ? { emptied: piece.emptied, emptied_note: 'These pointed at something outside the piece (such as the other part of a weld) and are empty now.' } : {}),
    ...(piece.leftOut.length ? { properties_left_out: piece.leftOut } : {}),
  });

  /** @param {Record<string, *>} args @param {{files?: CallFiles}} [callCtx] @returns {Promise<ToolResult>} */
  async function searchPlaceFile(args = {}, callCtx = {}) {
    const disk = diskOf(String(args.file_path ?? '').trim(), callCtx);
    const read = await disk.read({ read: false, place: true, tool: 'search_place_file' });
    if ('error' in read) return json({ ok: false, error: read.error }, true);
    /** @param {*} v */
    const text = (v) => (v === undefined || v === null || v === '' ? undefined : String(v));
    const limit = Number.isInteger(args.limit) && args.limit > 0 ? args.limit : TRANSFER_PLACE_SEARCH_ROWS;
    const offset = Number.isInteger(args.offset) && args.offset > 0 ? args.offset : 0;
    try {
      const { found, total, saved } = await disk.search(read.file, { under: text(args.path), name: text(args.name), className: text(args.class_name), tag: text(args.tag), limit, offset });
      const more = total - offset - found.length;
      return json({ ok: true, file: read.file, ...age(saved), total, found, ...(more > 0 ? { more, next_offset: offset + found.length } : {}) });
    } catch (e) { return json({ ok: false, file: read.file, error: errorText(e) }, true); }
  }

  const ttlText = () => fill(TRANSFER_RELAY_TTL_HOURS_TEXT, { ttlHours: TRANSFER_RELAY_TTL_HOURS });

  const tools = [
    {
      name: 'copy_instance',
      get description() {
        return `Copy instances out of a source Studio (Edit mode) for paste_instance into any other Studio, on any machine. The serialized bytes travel through the gateway, never your context - don't hand-roll SerializationService/HttpService in execute_luau. Returns a key, names, count and size. Services can't be copied. ${ttlText()}`;
      },
      inputSchema: {
        type: 'object',
        properties: {
          target_studio_id: { type: 'string', description: 'The source Studio, machine-prefixed.' },
          instance_paths: { type: 'array', items: { type: 'string' }, description: 'DataModel paths, e.g. ["game.Workspace.House"]. No services.' },
          label: { type: 'string', description: 'Note stored with the copy.' },
          check_only: { type: 'boolean', description: 'Only check HttpService, SerializationService and the relay here; copy nothing.' },
        },
        required: ['target_studio_id'],
        additionalProperties: false,
      },
      readOnly: false,
      handler: (/** @type {Record<string, *>} */ args) => copyInstance(args),
    },
    {
      name: 'save_instances',
      get description() {
        return `Save instances from an open Studio (Edit mode) as model files, one .rbxm per instance with its attributes, tags and everything under it, e.g. to put them in git. Reads only. The answer gives their folder on the PC you run on (where its app is from before this, the two commands that fetch them there). Each file is listed with its instance's path; left_out says how many instances under it Roblox did not save (Archivable off). Copy the files out: they expire after ${TRANSFER_RELAY_TTL_HOURS} hours.`;
      },
      inputSchema: {
        type: 'object',
        properties: {
          target_studio_id: { type: 'string', description: 'The Studio that has the instances, machine-prefixed.' },
          instance_paths: { type: 'array', items: { type: 'string' }, description: 'DataModel paths, e.g. ["game.Workspace.House"]. Of several siblings with one name, Name[2] is the second. No services.' },
          children_of: { type: 'string', description: 'Instead: save each child of this instance as its own file, e.g. "game.ReplicatedStorage.Assets".' },
          selected: { type: 'boolean', description: 'Instead: save each instance selected in that Studio.' },
        },
        required: ['target_studio_id'],
        additionalProperties: false,
      },
      readOnly: false,
      handler: (/** @type {Record<string, *>} */ args, /** @type {{session?: string, files?: CallFiles}} */ callCtx) => saveInstances(args, callCtx),
    },
    {
      name: 'paste_instance',
      get description() {
        const parent = TRANSFER_PASTE_DEFAULT_PARENT;
        return `Paste a copy_instance copy into a destination Studio under destination_parent (default ${parent}), then delete it from the gateway unless keep: true. Only names, count and size come back.`;
      },
      get inputSchema() {
        return {
          type: 'object',
          properties: {
            target_studio_id: { type: 'string', description: 'The destination Studio, machine-prefixed.' },
            key: { type: 'string', description: 'From copy_instance. Required to paste; check_only: true lists the pending keys.' },
            destination_parent: { type: 'string', description: `DataModel path to paste under. Default: ${TRANSFER_PASTE_DEFAULT_PARENT}.` },
            keep: { type: 'boolean', description: 'Keep the copy after pasting, e.g. to paste it into several Studios.' },
            check_only: { type: 'boolean', description: 'Only check this Studio and list pending copies; paste nothing.' },
            discard: { type: 'boolean', description: 'With key: delete that copy without pasting.' },
          },
          required: [],
          additionalProperties: false,
        };
      },
      readOnly: false,
      handler: (/** @type {Record<string, *>} */ args) => pasteInstance(args),
    },
    {
      name: 'insert_instance',
      description: "Load a model file from disk (.rbxm binary or .rbxmx XML) into any machine's Studio under destination_parent - for generated or exported files, e.g. KeyframeSequences from Blender. The gateway reads the file and the bytes travel like paste_instance's, never through your context; prefer this over hand-rolled SerializationService in execute_luau. Only names, count and size come back.",
      get inputSchema() {
        const folders = insertFolders(rules);
        return {
          type: 'object',
          properties: {
            target_studio_id: { type: 'string', description: 'The destination Studio, machine-prefixed.' },
            file_path: { type: 'string', description: `Full path on the PC you run on, under an allowed folder (${folders.join(', ') || 'none allowed'}), e.g. ${TRANSFER_INSERT_EXAMPLE_PATH}.` },
            instance_paths: { type: 'array', items: { type: 'string' }, description: 'Take only these out of the file, which may then be a saved place (.rbxl), e.g. ["game.ServerStorage.House"]. Paths as search_place_file gives them. No services, no Terrain.' },
            destination_parent: { type: 'string', description: `DataModel path to insert under. Default: ${TRANSFER_PASTE_DEFAULT_PARENT}.` },
            check_only: { type: 'boolean', description: 'Only check the file and this Studio; insert nothing.' },
          },
          required: ['target_studio_id', 'file_path'],
          additionalProperties: false,
        };
      },
      readOnly: false,
      handler: (/** @type {Record<string, *>} */ args, /** @type {{files?: CallFiles}} */ callCtx) => insertInstance(args, callCtx),
    },
    {
      name: 'search_place_file',
      description: "Look inside a saved place or model file (.rbxl, .rbxm) without opening it in Studio: what a folder in it holds, or what matches a name, class or tag. Says when the file was last saved. Bring a piece into a Studio with insert_instance's instance_paths.",
      get inputSchema() {
        const folders = insertFolders(rules);
        return {
          type: 'object',
          properties: {
            file_path: { type: 'string', description: `Full path on the PC you run on, under an allowed folder (${folders.join(', ') || 'none allowed'}).` },
            path: { type: 'string', description: 'Look in this instance, e.g. game.Workspace.Shop. Default: game.' },
            name: { type: 'string', description: 'Part of a name, in any case; or a whole name with * for anything, e.g. "Shop*".' },
            class_name: { type: 'string', description: 'This exact class, e.g. MeshPart.' },
            tag: { type: 'string', description: 'This CollectionService tag.' },
            limit: { type: 'integer', minimum: 1, description: `Rows to answer. Default: ${TRANSFER_PLACE_SEARCH_ROWS}.` },
            offset: { type: 'integer', minimum: 0, description: 'Skip this many rows (next_offset of the answer before).' },
          },
          required: ['file_path'],
          additionalProperties: false,
        };
      },
      readOnly: true,
      handler: (/** @type {Record<string, *>} */ args, /** @type {{files?: CallFiles}} */ callCtx) => searchPlaceFile(args, callCtx),
    },
  ];

  // ------------------------------------------------------------------ the network

  /**
   * Learns this PC's tailnet address (MagicDNS name, else its 100.x IP) and
   * publishes the relay port to the tailnet with tailscale serve
   * (devices.tailscalePublish). Never while v3 is built beside the live
   * gateway (TRANSFER_RELAY_V3_DEV_PORT), since that changes this PC's Tailscale settings.
   */
  async function initNetwork() {
    if (!TRANSFER_PUBLIC_URL) {
      let host = null;
      const status = await tailscale(['status', '--json']);
      if (!status.error) {
        try { host = String(JSON.parse(status.stdout)?.Self?.DNSName ?? '').replace(/\.$/, '') || null; } catch { /* not JSON */ }
      }
      if (!host) {
        const ip = await tailscale(['ip', '-4']);
        host = ip.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? null;
      }
      if (host) discoveredPublicUrl = `http://${host}:${advertisedPort}`;
      else activity.event({ type: 'transfer', message: 'no Tailscale address found; remote machines reach the relay only through their app\'s forward' });
    }
    if (rules.get('devices.tailscalePublish') !== true) { tailscaleState = 'disabled'; return; }
    if (advertisedPort === TRANSFER_RELAY_V3_DEV_PORT) {
      tailscaleState = 'skipped: built beside the live gateway';
      activity.decide({ constant: 'transfer.TRANSFER_RELAY_V3_DEV_PORT', action: 'skip', summary: 'Did not publish the relay on the tailnet: v3 runs beside the live gateway', detail: { port: advertisedPort } });
      return;
    }
    const result = await tailscale(['serve', '--bg', `--http=${advertisedPort}`, `http://127.0.0.1:${advertisedPort}`]);
    tailscaleState = result.error ? `failed: ${(result.stderr || errorText(result.error)).trim()}` : 'published';
    activity.event({ type: 'transfer', message: result.error ? `tailscale serve failed: ${result.stderr || errorText(result.error)}` : `tailscale serve published relay port ${advertisedPort} (tailnet only)` });
  }

  /**
   * The relay token kept in the secret store, made the first time. A store
   * that can't be used leaves the random per-process token.
   * @param {import('../../secrets/index.js').SecretStore} secrets
   */
  async function tokenFromSecrets(secrets) {
    try {
      const kept = await secrets.get(TRANSFER_RELAY_TOKEN_SECRET_NAME);
      if (kept) return kept;
      const made = randomToken();
      await secrets.set(TRANSFER_RELAY_TOKEN_SECRET_NAME, made);
      return made;
    } catch (e) {
      activity.event({ type: 'transfer', message: `relay token not kept in the secret store (${errorText(e)}); using one for this run` });
      return token;
    }
  }

  /** Starts the relay listener, the expiry sweep, the forwards and the tailnet lookup. */
  async function start() {
    if (started) return;
    if (!deps.getToken && deps.secrets) token = await tokenFromSecrets(deps.secrets);
    store.start();
    saved.sweep();
    savedSweep = setInterval(() => saved.sweep(), TRANSFER_RELAY_SWEEP_MS);
    savedSweep.unref?.();
    const listen = deps.relayPort ?? deps.relayListenPort ?? NETWORK_RELAY_INTERNAL_PORT ?? advertisedPort;
    relay = await startRelay({ store, saved, activity, getToken, port: listen });
    if (deps.relayPort !== undefined) advertisedPort = relay.port;
    started = true;
    activity.event({ type: 'transfer', message: `relay listening on ${relay.url}${relay.port !== advertisedPort ? ` behind ${localUrl()}` : ''}` });
    syncForwards();
    await initNetwork().catch((e) => activity.event({ type: 'transfer', message: `network init failed: ${errorText(e)}` }));
  }

  /**
   * Stops everything. The tailnet publication stays across restarts and is
   * removed only when the app quits (DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY).
   * @param {{quitting?: boolean}} [o]
   */
  async function stop({ quitting = false } = {}) {
    started = false;
    store.stop();
    if (savedSweep) clearInterval(savedSweep);
    savedSweep = null;
    for (const { forward } of forwards.values()) forward.stop();
    forwards.clear();
    if (tailscaleState === 'published' && (quitting || !DEVICES_TAILSCALE_UNPUBLISH_ON_QUIT_ONLY)) {
      await tailscale(['serve', `--http=${advertisedPort}`, 'off'], { timeoutMs: TRANSFER_TAILSCALE_UNPUBLISH_TIMEOUT_MS }).catch(() => {});
      tailscaleState = 'pending';
    }
    await relay?.close();
    relay = null;
  }

  /** For the dashboard (/api/status) and gateway_status. */
  function summary() {
    return {
      localUrl: localUrl(),
      listening: relay?.url ?? null,
      publicUrl: publicUrl(),
      tailscale: tailscaleState,
      ttlHours: TRANSFER_RELAY_TTL_HOURS,
      pending: store.list().map(({ key, bytes, name, source, createdAt, expiresAt }) => ({ key, bytes, name, source, createdAt, expiresAt })),
      machines: router.enabled().map((b) => ({
        name: b.id, remote: b.remote, transferUrl: relayUrlsFor(b.id)[0] ?? null, relayUrls: relayUrlsFor(b.id),
        ...(forwards.has(b.id) ? { forward: forwards.get(b.id)?.forward.summary() } : {}),
        relay: relaySummary(b.id),
      })),
    };
  }

  /** gateway_status's transfer part, as v2 gave it to agents. */
  function statusForAgents() {
    const s = summary();
    return { tailscale: s.tailscale, ttlHours: s.ttlHours, pending: s.pending.length, machines: s.machines.map(({ relay: _r, ...m }) => m) };
  }

  return {
    name: 'transfer',
    tools,
    start,
    stop,
    // For the integrator: the dashboard, gateway_status, the Studio list and other features.
    store,
    saved,
    summary,
    statusForAgents,
    relayRouter: () => relayRouter({ store, activity, getToken }),
    relayUrlsFor,
    syncForwards,
    transferCheck,
    insertModels,
    readModelFile,
    checkStudioRelay,
    checkRelayFor,
    sweepStudioRelays,
    forgetGoneStudios,
    studioRelaySummary,
    relaySummary,
    /** @returns {number} the port Studios are given */
    get port() { return advertisedPort; },
  };
}
