// @ts-check
// Where an agent's test copy goes. Pure: the machines and their state come
// in; out come the machines that may take the copy (best first), a Decision
// for every machine passed over, and the refusal when none is left. The
// caller records the Decisions (activity.decide) and opens the copy on the
// first candidate.
//
//   Some machine allows playtests (playtests.allowed, per machine):
//     a named machine must be one of them; with none named, every allowed
//     machine that is connected, is signed in and has room
//     under testCopies.maxPerMachine is a candidate: in playtests.order when
//     one is set (fill in order), then fewest open copies first,
//     then shortest playtest queue. If none can take it, the copy is refused:
//     it never falls back to the hub (PLAYTESTS_HUB_WHEN_ALLOWED_DOWN).
//   No machine allows playtests: no copy opens anywhere, the hub included
//   (PLAYTESTS_HUB_WHEN_NONE_ALLOWED, off since the user 2026-12-07). With that
//   constant on it would go to the hub, or to the machine the agent names.
//   A signed-out machine never takes one (SIGN_IN_REFUSE_LAUNCHES), nor one
//   whose tool switches turn open_test_copy off (TOOLS_MACHINE_ARGUMENT).
//
// v2: lib/test-copies.js toolOpen() 243-273; server.js playtestMachine().
import { fill, quoted } from './text.js';
import { AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED, AGENT_TEXT_REFUSALS_NO_PLAYTEST_MACHINE_FREE } from '../constants/agentText.js';
import { SIGN_IN_ONLY_USER_CLEARS_TEXT } from '../constants/signIn.js';
import { PLAYTESTS_HUB_WHEN_NONE_ALLOWED, PLAYTESTS_MACHINE_NEEDS_TOOL } from '../constants/playtests.js';

const COPY_TOOL = 'open_test_copy';

/**
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('../rules/decision.js').DecisionInit} DecisionInit
 *
 * @typedef {object} PickMachine
 * @property {string} id
 * @property {string} [label]
 * @property {boolean} enabled
 * @property {'disabled'|'down'|'connecting'|'connected'} state
 * @property {'signed_in'|'signed_out'|'unknown'} [signIn]
 * @property {number} [copies]  test copies open there now
 * @property {number} [queue]   agents waiting in its playtest queues
 * @property {boolean} [studioTools]  it lists PLAYTESTS_MACHINE_NEEDS_TOOL (false: connected, but its Studio tools are not listed)
 * @property {boolean} [linkStale]  its Studio link is older than its Studio and restarts once its runs end (MACHINES_STALE_LINK_RESTART)
 * @property {boolean} [displayAsleep]  Studio logged its display off (MACHINES_DISPLAY_ASLEEP_SKIPS)
 * @property {boolean} [displayPending]  its display is not read yet, or its read failed (MACHINES_DISPLAY_UNREAD_TAKES_NONE)
 *
 * @typedef {object} Skipped
 * @property {string} machine
 * @property {string} reason        short, for Activity and the {reasons} of a refusal
 * @property {DecisionInit} decision
 *
 * @typedef {object} Pick
 * @property {'allowed'|'hub'} mode
 *   allowed: machines that allow playtests; hub: none allows them, so the hub
 *   or the named machine
 * @property {string[]} candidates  best first
 * @property {Skipped[]} skipped
 * @property {DecisionInit} [refusal]  set when candidates is empty
 */

/**
 * A machine's place in playtests.order (0 = fills first); machines left off the list come after it, all at one
 * place. With no order set, every machine is at 0 (spread evenly). @param {Registry} rules
 * @returns {(machine: string) => number}
 */
export function playtestOrder(rules) {
  const order = /** @type {string[]} */ (rules.get('playtests.order') ?? []);
  return (machine) => { const i = order.indexOf(machine); return i < 0 ? order.length : i; };
}

/**
 * A pick's Decision summary under playtests.order: "picked home (priority 1, 2 of 4 free)"; a machine off the list
 * says so. @param {string} machine @param {string[]} order @param {number} free @param {number} limit
 */
export function pickedText(machine, order, free, limit) {
  const i = order.indexOf(machine);
  return `picked ${machine} (${i < 0 ? 'not in Playtest order' : `priority ${i + 1}`}, ${free} of ${limit} free)`;
}

/**
 * @param {{rules: Registry, machines: PickMachine[], hub: string|null, asked?: string|null}} o
 *   machines in machine-file order; asked = the machine the agent named, if any
 * @returns {Pick}
 */
export function pickPlaytestMachines({ rules, machines, hub, asked }) {
  const toolOff = (/** @type {string} */ machine) => [...rules.get('tools.disabled'), ...rules.get('tools.disabled', { machine })].includes(COPY_TOOL);
  const byId = new Map(machines.map((m) => [m.id, m]));
  const allowed = machines.filter((m) => m.enabled && rules.get('playtests.allowed', { machine: m.id }) === true);
  const name = String(asked ?? '').trim();
  const hubText = hub ? quoted(hub) : AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED;
  /** @type {Skipped[]} */
  const skipped = [];
  /** @type {Pick['mode']} */
  const mode = allowed.length ? 'allowed' : 'hub';
  const refuse = (/** @type {Omit<DecisionInit, 'action'> & {action?: string}} */ init) => ({ mode, candidates: [], skipped, refusal: /** @type {DecisionInit} */ ({ ...init, action: 'refuse' }) });

  if (name && !byId.get(name)?.enabled) {
    return refuse({ rule: 'machines.enabled', machine: name, summary: `Refused a test copy on '${name}': no enabled machine has that name`, detail: { machine: name } });
  }
  if (mode === 'hub' && !PLAYTESTS_HUB_WHEN_NONE_ALLOWED) {
    return refuse({ constant: 'playtests.PLAYTESTS_HUB_WHEN_NONE_ALLOWED', summary: `Refused a test copy${name ? ` on '${name}'` : ''}: no machine has Playtests here on`, detail: { hub: hubText, machine: name } });
  }

  /** @type {PickMachine[]} */
  let pool;
  if (mode === 'allowed') {
    if (name && !allowed.some((m) => m.id === name)) {
      return refuse({
        rule: 'playtests.allowed', machine: name, summary: `Refused a test copy on '${name}': it does not allow playtests`,
        // {where}: v2's "the hub" when the hub was asked for (lib/test-copies.js:260), else the machine.
        detail: { machine: name, allowed: allowed.map((m) => quoted(m.id)).join(', '), where: name === hub ? 'the hub' : quoted(name) },
      });
    }
    pool = name ? allowed.filter((m) => m.id === name) : allowed;
  } else {
    const where = name || hub;
    if (!where) {
      return refuse({ constant: 'playtests.PLAYTESTS_HUB_WHEN_NONE_ALLOWED', summary: 'Refused a test copy: no machine allows playtests and there is no hub', detail: { hub: hubText } });
    }
    const m = byId.get(where);
    if (!m?.enabled) return refuse({ rule: 'machines.enabled', machine: where, summary: `Refused a test copy: the hub '${where}' is not enabled`, detail: { machine: where } });
    pool = [m];
  }

  /**
   * Why a machine can't take the copy now, or null.
   * @param {PickMachine} m @param {{connected: boolean}} checks @returns {Skipped|null}
   */
  const unavailable = (m, checks) => {
    const ctx = { machine: m.id };
    /** @param {{rule: string}|{constant: string}} why @param {string} reason @param {Record<string, *>} detail */
    const skip = (why, reason, detail) =>
      ({ machine: m.id, reason, decision: /** @type {DecisionInit} */ ({ ...why, action: 'skip', machine: m.id, summary: `Passed over '${m.id}' for a test copy: ${reason}`, detail: { machine: m.id, label: m.label || m.id, hub: hubText, ...detail } }) });
    // TOOLS_MACHINE_ARGUMENT: a machine whose tool switches turn open_test_copy off never takes a copy.
    if (toolOff(m.id)) return skip({ rule: 'tools.disabled' }, `'${m.id}' has open_test_copy turned off`, { tool: COPY_TOOL });
    if (checks.connected && m.state !== 'connected') return skip({ constant: 'playtests.PLAYTESTS_HUB_WHEN_ALLOWED_DOWN' }, `'${m.id}' is not connected`, { state: m.state });
    // PLAYTESTS_MACHINE_NEEDS_TOOL: connected, but with no Studio tools listed every call in a copy there is refused.
    if (checks.connected && m.studioTools === false) return skip({ constant: 'playtests.PLAYTESTS_MACHINE_NEEDS_TOOL' }, `'${m.id}' lists no ${PLAYTESTS_MACHINE_NEEDS_TOOL} yet (its Studio tools are not listed)`, { tool: PLAYTESTS_MACHINE_NEEDS_TOOL });
    // MACHINES_STALE_LINK_RESTART: every call there answers "Client proxy is out of date" until its link restarts.
    if (checks.connected && m.linkStale) return skip({ constant: 'machines.MACHINES_STALE_LINK_RESTART' }, `'${m.id}' waits for its Studio link to restart (its Studio updated)`, {});
    // MACHINES_DISPLAY_ASLEEP_SKIPS: with its display asleep, Play there slows to a crawl.
    if (checks.connected && m.displayAsleep) return skip({ constant: 'machines.MACHINES_DISPLAY_ASLEEP_SKIPS' }, `'${m.id}''s display is asleep`, {});
    if (checks.connected && m.displayPending) return skip({ constant: 'machines.MACHINES_DISPLAY_UNREAD_TAKES_NONE' }, `'${m.id}''s display is not read yet (waiting for its display read)`, {});
    if (m.signIn === 'signed_out') return skip({ constant: 'signIn.SIGN_IN_REFUSE_LAUNCHES' }, `'${m.id}' is signed out of Studio`, { signedOut: fill(SIGN_IN_ONLY_USER_CLEARS_TEXT, { machine: m.id }) });
    const limit = rules.get('testCopies.maxPerMachine', ctx);
    const open = m.copies ?? 0;
    if (limit !== null && open >= limit) return skip({ rule: 'testCopies.maxPerMachine' }, `'${m.id}' has ${open} of ${limit} test copies open`, { open, limit });
    return null;
  };

  // v2 checks the playtest machine's connection, not the hub's. (playtests.autoPick, which
  // kept a machine out of automatic picks only, was merged into playtests.allowed 2026-12-04.)
  const checks = { connected: mode === 'allowed' };
  /** @type {PickMachine[]} */
  const ok = [];
  for (const m of pool) {
    const s = unavailable(m, checks);
    if (s) skipped.push(s); else ok.push(m);
  }
  // playtests.order: with an order set, the first listed machine that can take the copy comes first (fill in order);
  // empty, the fewest open copies first (spread evenly).
  const at = playtestOrder(rules);
  const rank = (/** @type {PickMachine} */ a, /** @type {PickMachine} */ b) => at(a.id) - at(b.id) || (a.copies ?? 0) - (b.copies ?? 0) || (a.queue ?? 0) - (b.queue ?? 0);
  if (ok.length) return { mode, candidates: ok.sort(rank).map((m) => m.id), skipped };
  // No allowed machine can take it: never the hub (PLAYTESTS_HUB_WHEN_ALLOWED_DOWN).

  // One machine in play: its own reason, worded as v2 words it.
  if (pool.length === 1) return refuse({ ...skipped[0].decision, summary: `Refused a test copy: ${skipped[0].reason}` });
  const reasons = skipped.map((x) => x.reason).join('; ');
  return refuse({
    rule: 'playtests.allowed', summary: `Refused a test copy: no machine that allows playtests can take one (${reasons})`,
    agentText: AGENT_TEXT_REFUSALS_NO_PLAYTEST_MACHINE_FREE, detail: { reasons, hub: hubText },
  });
}
