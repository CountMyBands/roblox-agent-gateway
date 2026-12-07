// @ts-check
// Devices health status (HEALTH_STATUS_CHECK_EVERY_MS): each Studio window's and each machine's worst problem,
// as one `health` field on GET /api/devices-map with the fix the dashboard offers, and one Activity line when a
// problem starts and one when it clears. It only reads what other features already know (no Studio is asked):
//   window:  mcpDisconnected (Studio's MCP stopped answering it), pluginOld (its plugin was refused for an old
//            secret), relayMisconfigured (its copy relay check fell back to the inline path)
//   machine: mcpDisconnected (the gateway can't reach it), relayMisconfigured (the hub refused its app's device
//            protocol), mcpOff (Studio's MCP server off for the signed-in account), copiesNotConnecting
import {
  HEALTH_STATUS_CHECK_EVERY_MS, HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET, HEALTH_STATUS_MACHINE_DOWN, HEALTH_STATUS_MACHINE_DOWN_TEXT, HEALTH_STATUS_RELAY,
  HEALTH_STATUS_WINDOW_NOT_ANSWERING, HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT,
} from '../../constants/health.js';
import { DEVICES_PROTOCOL_VERSION, DEVICES_PROTOCOL_VERSION_TEXT } from '../../constants/devices.js';
import { fill } from '../../core/text.js';

/**
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {'pluginOld'|'mcpDisconnected'|'mcpOff'|'copiesNotConnecting'|'relayMisconfigured'} Reason
 * @typedef {'restart'|'updateApp'|'turnOnMcp'|null} Fix  restart: POST /api/studio-action {action: 'restart'}; updateApp: POST /api/machines/:id/app-update;
 *   turnOnMcp: POST /api/machines/:id/studio-mcp {on: true}
 * @typedef {{reason: Reason, text: string, fix: Fix}} Problem
 * @typedef {{reason: Reason, text: string, fix: Fix, since: string, also: Reason[]}} Health  the worst problem, and the others
 *
 * @typedef {object} WindowFacts
 * @property {string} id
 * @property {string} machine
 * @property {boolean} notAnswering                 the studios feature's health: not 'ok'
 * @property {boolean} [testCopy]                   a test copy (the gateway closes it when it stops answering)
 * @property {{reason: string, text: string}|null} [pluginProblem]  the Rojo feature's (ROJO_PLUGIN_OLD_WINDOW_SEEN_MS)
 * @property {{mode: string|null, reason?: string, cause?: string|null, fix?: string|null}|null} [relay]  the transfer feature's relay check
 *
 * @typedef {object} MachineFacts
 * @property {string} id
 * @property {string} label
 * @property {boolean} enabled
 * @property {boolean} connected
 * @property {{text: string}|null} [mcpOff]          signIn.studioMcp's alert (SIGN_IN_STUDIO_MCP_OFF)
 * @property {{text: string, cause?: string|null}|null} [copies]  launch.copyStreaks' alert
 * @property {{theirs: string}|null} [protocol]      the device link refused its app's protocol (DEVICES_PROTOCOL_VERSION)
 */

/** Short names for Activity's "cleared" lines. @type {Record<Reason, string>} */
const LABEL = {
  pluginOld: 'old plugin', mcpDisconnected: 'MCP disconnected', mcpOff: "Studio's MCP server off",
  copiesNotConnecting: "test copies not connecting", relayMisconfigured: 'relay misconfigured',
};

/** A window's problems, worst first. @param {WindowFacts} w @returns {Problem[]} */
export function windowProblems(w) {
  /** @type {Problem[]} */
  const out = [];
  // HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET: a test copy that stops answering is closed by the gateway itself, not the user.
  if (HEALTH_STATUS_WINDOW_NOT_ANSWERING && w.notAnswering && !(HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET && w.testCopy)) out.push({ reason: 'mcpDisconnected', text: HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT, fix: 'restart' });
  if (w.pluginProblem) out.push({ reason: 'pluginOld', text: w.pluginProblem.text, fix: 'restart' });
  if (HEALTH_STATUS_RELAY && w.relay?.mode === 'inline') out.push({ reason: 'relayMisconfigured', text: String(w.relay.fix || w.relay.reason || "This Studio can't reach the copy relay over HTTP."), fix: null });
  return out;
}

/** A machine's problems, worst first. @param {MachineFacts} m @returns {Problem[]} */
export function machineProblems(m) {
  /** @type {Problem[]} */
  const out = [];
  if (!m.enabled) return out;
  if (HEALTH_STATUS_MACHINE_DOWN && !m.connected) out.push({ reason: 'mcpDisconnected', text: fill(HEALTH_STATUS_MACHINE_DOWN_TEXT, { machine: m.label || m.id }), fix: null });
  if (HEALTH_STATUS_RELAY && m.protocol) out.push({ reason: 'relayMisconfigured', text: fill(DEVICES_PROTOCOL_VERSION_TEXT, { theirs: m.protocol.theirs, ours: DEVICES_PROTOCOL_VERSION }), fix: 'updateApp' });
  if (m.mcpOff) out.push({ reason: 'mcpOff', text: m.mcpOff.text, fix: 'turnOnMcp' });
  if (m.copies) out.push({ reason: 'copiesNotConnecting', text: m.copies.cause ? `${m.copies.text}: ${m.copies.cause}` : m.copies.text, fix: null });
  return out;
}

/**
 * @param {{activity: Activity, now?: () => number, windows: () => WindowFacts[], machines: () => MachineFacts[]}} o
 */
export function createDeviceHealth({ activity, now = Date.now, windows, machines }) {
  /** @type {Map<string, Map<Reason, number>>} "window:<id>" or "machine:<id>" → each open problem → since */
  const open = new Map();
  /** @type {Map<string, Health|null>} */
  const current = new Map();
  /** @type {*} */
  let timer = null;

  /**
   * Records what holds now for one window or machine: an Activity line for each problem that started or cleared.
   * @param {string} key @param {Problem[]} problems @param {{machine: string, studio?: string, where: string}} o @returns {Health|null}
   */
  function settle(key, problems, { machine, studio, where }) {
    const before = open.get(key) ?? new Map();
    /** @type {Map<Reason, number>} */
    const after = new Map();
    for (const p of problems) {
      const since = before.get(p.reason);
      // Alerts that already start with their machine's name keep their own words.
      const message = p.text.startsWith(where) || p.text.startsWith(`${machine}:`) ? p.text : `${where}: ${p.text}`;
      if (since === undefined) activity.event({ type: 'health', machine, ...(studio ? { studio } : {}), message, detail: { reason: p.reason, started: true } });
      after.set(p.reason, since ?? now());
    }
    for (const reason of before.keys()) {
      if (!after.has(reason)) activity.event({ type: 'health', machine, ...(studio ? { studio } : {}), message: `${where}: ${LABEL[reason]} cleared`, detail: { reason, cleared: true } });
    }
    if (after.size) open.set(key, after); else open.delete(key);
    const [top, ...rest] = problems;
    const health = top ? { reason: top.reason, text: top.text, fix: top.fix, since: new Date(/** @type {number} */ (after.get(top.reason))).toISOString(), also: rest.map((p) => p.reason) } : null;
    current.set(key, health);
    return health;
  }

  /** Re-reads every window and machine. A window that left the list is forgotten without a "cleared" line. */
  function refresh() {
    const seen = new Set();
    for (const m of machines()) {
      const key = `machine:${m.id}`;
      seen.add(key);
      settle(key, machineProblems(m), { machine: m.id, where: m.label || m.id });
    }
    for (const w of windows()) {
      const key = `window:${w.id}`;
      seen.add(key);
      settle(key, windowProblems(w), { machine: w.machine, studio: w.id, where: w.id });
    }
    for (const key of [...current.keys()]) if (!seen.has(key)) { current.delete(key); open.delete(key); }
  }

  return {
    name: 'deviceHealth',
    tools: [],
    refresh,
    /** @param {string} id @returns {Health|null} */
    windowOf: (id) => current.get(`window:${id}`) ?? null,
    /** @param {string} id @returns {Health|null} */
    machineOf: (id) => current.get(`machine:${id}`) ?? null,
    start() {
      if (timer) return;
      timer = setInterval(() => { try { refresh(); } catch { /* the next tick tries again */ } }, HEALTH_STATUS_CHECK_EVERY_MS);
      timer.unref?.();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

/** @typedef {ReturnType<typeof createDeviceHealth>} DeviceHealth */
