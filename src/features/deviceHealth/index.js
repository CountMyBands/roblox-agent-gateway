// @ts-check
// Devices health status (HEALTH_STATUS_CHECK_EVERY_MS): each Studio window's and each machine's problems, worst first,
// on GET /api/devices-map as `health` (the worst one) and, for a machine, `problems` (every one Devices shows), each
// with the fix the dashboard offers, and one Activity line when a problem starts and one when it clears. It only reads
// what other features already know (no Studio is asked):
//   window:  mcpDisconnected (Studio's MCP stopped answering it), pluginNotLoaded (a connect found no plugin running
//            there, ROJO_PLUGIN_NOT_LOADED), pluginOld (its plugin was refused for an old secret); a copy relay that fell back to the inline path is a
//            note, not a problem (HEALTH_STATUS_RELAY_INLINE_IS_NOTE: noteOf)
//   machine: appTooOld (the hub refused its app's device protocol), mcpDisconnected (the gateway can't reach
//            it), signedOut (HEALTH_STATUS_SIGNED_OUT), mcpOff (Studio's MCP server off for the signed-in account),
//            copiesNotConnecting, overloaded (its processor or memory stays full, features/deviceLoad)
import {
  HEALTH_STATUS_CHECK_EVERY_MS, HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET, HEALTH_STATUS_DOWN_SHOWS_ONLY_LINK, HEALTH_STATUS_MACHINE_DOWN,
  HEALTH_STATUS_MACHINE_DOWN_TEXT, HEALTH_STATUS_RELAY, HEALTH_STATUS_RELAY_INLINE_IS_NOTE, HEALTH_STATUS_SIGNED_OUT, HEALTH_STATUS_SIGNED_OUT_TEXT,
  HEALTH_STATUS_OVERLOADED, HEALTH_STATUS_OVERLOADED_TEXT, HEALTH_STATUS_WINDOW_NOT_ANSWERING, HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT,
} from '../../constants/health.js';
import { DEVICES_PROTOCOL_VERSION, DEVICES_PROTOCOL_VERSION_TEXT } from '../../constants/devices.js';
import { fill } from '../../core/text.js';

/**
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {'pluginOld'|'pluginNotLoaded'|'mcpDisconnected'|'mcpOff'|'copiesNotConnecting'|'appTooOld'|'signedOut'|'overloaded'} Reason
 * @typedef {'restart'|'updateApp'|'turnOnMcp'|'recheckSignIn'|'activity'|null} Fix  restart: POST /api/studio-action {action: 'restart'};
 *   updateApp: POST /api/machines/:id/app-update; turnOnMcp: POST /api/machines/:id/studio-mcp {on: true};
 *   recheckSignIn: POST /api/machines/:id/sign-in/check; activity: Activity for that machine (see what failed there)
 * @typedef {{reason: Reason, text: string, cause?: string|null, fix: Fix, since?: number|null}} Problem  since: when its own
 *   feature says it started (else when health first saw it)
 * @typedef {{reason: Reason, text: string, fix: Fix, since: string, also: Reason[]}} Health  the worst problem, and the others
 * @typedef {{key: Reason, since: string|null, text: string, cause: string|null, fix: Fix}} Shown  one row of machines[].problems
 *
 * @typedef {object} WindowFacts
 * @property {string} id
 * @property {string} machine
 * @property {boolean} notAnswering                 the studios feature's health: not 'ok'
 * @property {boolean} [testCopy]                   a test copy (the gateway closes it when it stops answering)
 * @property {{reason: string, text: string}|null} [pluginProblem]  the Rojo feature's (ROJO_PLUGIN_OLD_WINDOW_SEEN_MS)
 * @property {{mode: string|null, reason?: string, cause?: string|null, fix?: string|null}|null} [relay]  the transfer feature's relay check
 *
 * @typedef {{text: string, cause?: string|null, since?: number|string|null}} Alert
 * @typedef {object} MachineFacts
 * @property {string} id
 * @property {string} label
 * @property {boolean} enabled
 * @property {boolean} connected
 * @property {Alert|null} [mcpOff]                   signIn.studioMcp's alert (SIGN_IN_STUDIO_MCP_OFF; cause: why it was not turned on)
 * @property {Alert|null} [copies]                   launch.copyStreaks' alert (cause: the likely one)
 * @property {{since?: number|string|null}|null} [signedOut]  Studio there is signed out with a Studio open (signInShown 'signed_out')
 * @property {{since: string, what: string}|null} [overloaded]  its processor or memory stays full (deviceLoad.loadOf)
 * @property {{theirs: string}|null} [protocol]      the device link refused its app's protocol (DEVICES_PROTOCOL_VERSION)
 */

/** Short names for Activity's "cleared" lines. @type {Record<Reason, string>} */
const LABEL = {
  pluginOld: 'old plugin', pluginNotLoaded: 'plugin not loaded', mcpDisconnected: 'MCP disconnected', mcpOff: "Studio's MCP server off",
  copiesNotConnecting: "test copies not connecting", appTooOld: 'app too old', signedOut: 'signed out', overloaded: 'overloaded',
};

/** Reasons another feature already writes to Activity itself (HEALTH_STATUS_SIGNED_OUT: the sign-in watch). @type {ReadonlySet<Reason>} */
const LOGGED_ELSEWHERE = new Set(/** @type {Reason[]} */ (['signedOut']));

/** Reasons a machine's problems list keeps while its link is down (HEALTH_STATUS_DOWN_SHOWS_ONLY_LINK). @type {ReadonlySet<Reason>} */
const SHOWN_WHILE_DOWN = new Set(/** @type {Reason[]} */ (['appTooOld', 'mcpDisconnected']));

/** A time from a feature (ms or ISO) as ms, or null. @param {number|string|null|undefined} t */
function ms(t) {
  if (t === null || t === undefined || t === '') return null;
  const n = typeof t === 'number' ? t : Date.parse(t);
  return Number.isFinite(n) ? n : null;
}

/** A problem's sentence with its cause, for health.text and Activity. @param {Problem} p */
const said = (p) => (p.cause ? `${p.text}: ${p.cause}` : p.text);

/** A window's problems, worst first. @param {WindowFacts} w @returns {Problem[]} */
export function windowProblems(w) {
  /** @type {Problem[]} */
  const out = [];
  // HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET: a test copy that stops answering is closed by the gateway itself, not the user.
  if (HEALTH_STATUS_WINDOW_NOT_ANSWERING && w.notAnswering && !(HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET && w.testCopy)) out.push({ reason: 'mcpDisconnected', text: HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT, fix: 'restart' });
  if (w.pluginProblem) out.push({ reason: w.pluginProblem.reason === 'pluginNotLoaded' ? 'pluginNotLoaded' : 'pluginOld', text: w.pluginProblem.text, fix: 'restart' });
  return out;
}

/**
 * A window's grey note, or null: its copy relay fell back to the slower inline path (HEALTH_STATUS_RELAY_INLINE_IS_NOTE).
 * Copies still work there, so it is never a problem; text is the setting that would make them fast.
 * @param {WindowFacts} w @returns {{key: 'relaySlow', text: string, cause: string|null}|null}
 */
export function windowNote(w) {
  if (!HEALTH_STATUS_RELAY_INLINE_IS_NOTE || w.relay?.mode !== 'inline') return null;
  return { key: 'relaySlow', text: String(w.relay.fix || w.relay.reason || ''), cause: w.relay.cause ?? null };
}

/**
 * A machine's problems, worst first: an app the hub refused (why its link is down; Update app), the link down, signed
 * out, Studio's MCP off, test copies not connecting, overloaded.
 * @param {MachineFacts} m @returns {Problem[]}
 */
export function machineProblems(m) {
  /** @type {Problem[]} */
  const out = [];
  if (!m.enabled) return out;
  const name = m.label || m.id;
  if (HEALTH_STATUS_RELAY && m.protocol) out.push({ reason: 'appTooOld', text: fill(DEVICES_PROTOCOL_VERSION_TEXT, { theirs: m.protocol.theirs, ours: DEVICES_PROTOCOL_VERSION }), fix: 'updateApp' });
  if (HEALTH_STATUS_MACHINE_DOWN && !m.connected) out.push({ reason: 'mcpDisconnected', text: fill(HEALTH_STATUS_MACHINE_DOWN_TEXT, { machine: name }), fix: null });
  if (HEALTH_STATUS_SIGNED_OUT && m.connected && m.signedOut) out.push({ reason: 'signedOut', text: fill(HEALTH_STATUS_SIGNED_OUT_TEXT, { machine: name }), fix: 'recheckSignIn', since: ms(m.signedOut.since) });
  if (m.mcpOff) out.push({ reason: 'mcpOff', text: m.mcpOff.text, cause: m.mcpOff.cause ?? null, fix: 'turnOnMcp', since: ms(m.mcpOff.since) });
  if (m.copies) out.push({ reason: 'copiesNotConnecting', text: m.copies.text, cause: m.copies.cause ?? null, fix: 'activity', since: ms(m.copies.since) });
  if (HEALTH_STATUS_OVERLOADED && m.connected && m.overloaded) out.push({ reason: 'overloaded', text: fill(HEALTH_STATUS_OVERLOADED_TEXT, { machine: name, what: m.overloaded.what }), fix: null, since: ms(m.overloaded.since) });
  return out;
}

/**
 * The problems Devices shows for a machine (HEALTH_STATUS_DOWN_SHOWS_ONLY_LINK: only the link's own while it is down).
 * @param {MachineFacts} m @param {Problem[]} problems worst first @returns {Problem[]}
 */
export function machineShown(m, problems) {
  return HEALTH_STATUS_DOWN_SHOWS_ONLY_LINK && !m.connected ? problems.filter((p) => SHOWN_WHILE_DOWN.has(p.reason)) : problems;
}

/**
 * @param {{activity: Activity, now?: () => number, windows: () => WindowFacts[], machines: () => MachineFacts[]}} o
 */
export function createDeviceHealth({ activity, now = Date.now, windows, machines }) {
  /** @type {Map<string, Map<Reason, number>>} "window:<id>" or "machine:<id>" → each open problem → since */
  const open = new Map();
  /** @type {Map<string, Health|null>} */
  const current = new Map();
  /** @type {Map<string, Shown[]>} "machine:<id>" → machines[].problems */
  const shown = new Map();
  /** @type {Map<string, NonNullable<ReturnType<typeof windowNote>>>} window id → its grey note */
  const notes = new Map();
  /** @type {*} */
  let timer = null;
  /** When refresh() last ran (ms), or null before the first. */
  let refreshedAt = /** @type {number|null} */ (null);

  /**
   * Records what holds now for one window or machine: an Activity line for each problem that started or cleared.
   * @param {string} key @param {Problem[]} problems @param {{machine: string, studio?: string, where: string}} o
   * @returns {Map<Reason, number>} each problem → since (ms)
   */
  function settle(key, problems, { machine, studio, where }) {
    const before = open.get(key) ?? new Map();
    /** @type {Map<Reason, number>} */
    const after = new Map();
    for (const p of problems) {
      const seen = before.get(p.reason);
      if (seen === undefined && !LOGGED_ELSEWHERE.has(p.reason)) {
        // Alerts that already start with their machine's name keep their own words.
        const text = said(p);
        const message = text.startsWith(where) || text.startsWith(`${machine}:`) ? text : `${where}: ${text}`;
        activity.event({ type: 'health', machine, ...(studio ? { studio } : {}), message, detail: { reason: p.reason, started: true } });
      }
      after.set(p.reason, p.since ?? seen ?? now());
    }
    for (const reason of before.keys()) {
      if (!after.has(reason) && !LOGGED_ELSEWHERE.has(reason)) activity.event({ type: 'health', machine, ...(studio ? { studio } : {}), message: `${where}: ${LABEL[reason]} cleared`, detail: { reason, cleared: true } });
    }
    if (after.size) open.set(key, after); else open.delete(key);
    const [top, ...rest] = problems;
    current.set(key, top ? { reason: top.reason, text: said(top), fix: top.fix, since: new Date(/** @type {number} */ (after.get(top.reason))).toISOString(), also: rest.map((p) => p.reason) } : null);
    return after;
  }

  /** Re-reads every window and machine. A window that left the list is forgotten without a "cleared" line. */
  function refresh() {
    refreshedAt = now();
    const seen = new Set();
    for (const m of machines()) {
      const key = `machine:${m.id}`;
      seen.add(key);
      const problems = machineProblems(m);
      const since = settle(key, problems, { machine: m.id, where: m.label || m.id });
      shown.set(key, machineShown(m, problems).map((p) => {
        const at = since.get(p.reason);
        return { key: p.reason, since: at === undefined ? null : new Date(at).toISOString(), text: p.text, cause: p.cause ?? null, fix: p.fix };
      }));
    }
    for (const w of windows()) {
      const key = `window:${w.id}`;
      seen.add(key);
      settle(key, windowProblems(w), { machine: w.machine, studio: w.id, where: w.id });
      const note = windowNote(w);
      if (note) notes.set(w.id, note); else notes.delete(w.id);
    }
    for (const id of [...notes.keys()]) if (!seen.has(`window:${id}`)) notes.delete(id);
    for (const key of [...current.keys()]) if (!seen.has(key)) { current.delete(key); open.delete(key); shown.delete(key); }
  }

  return {
    name: 'deviceHealth',
    tools: [],
    refresh,
    /**
     * Refreshes only when the last result is missing or older than the timer's HEALTH_STATUS_CHECK_EVERY_MS, so a
     * reader (GET /api/devices-map) uses what the timer last worked out instead of recomputing on every request.
     * @returns {boolean} whether it refreshed
     */
    ensureFresh() {
      if (refreshedAt !== null && now() - refreshedAt < HEALTH_STATUS_CHECK_EVERY_MS) return false;
      refresh();
      return true;
    },
    /** The next ensureFresh() refreshes (something it reads just changed, e.g. a dashboard action). */
    markStale() { refreshedAt = null; },
    /** @param {string} id @returns {Health|null} */
    windowOf: (id) => current.get(`window:${id}`) ?? null,
    /** A window's grey note (windowNote), or null. @param {string} id */
    noteOf: (id) => notes.get(id) ?? null,
    /** @param {string} id @returns {Health|null} */
    machineOf: (id) => current.get(`machine:${id}`) ?? null,
    /** Everything Devices shows for a machine, worst first ([] when fine). @param {string} id @returns {Shown[]} */
    problemsOf: (id) => shown.get(`machine:${id}`) ?? [],
    start() {
      if (timer) return;
      timer = setInterval(() => { try { refresh(); } catch { /* the next tick tries again */ } }, HEALTH_STATUS_CHECK_EVERY_MS);
      timer.unref?.();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

/** @typedef {ReturnType<typeof createDeviceHealth>} DeviceHealth */
