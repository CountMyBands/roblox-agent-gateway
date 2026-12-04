// @ts-check
// Where an agent's test copy goes. Pure: the machines and their state come
// in; out come the machines that may take the copy (best first), a Decision
// for every machine passed over, and the refusal when none is left. The
// caller records the Decisions (activity.decide) and opens the copy on the
// first candidate.
//
//   Some machine allows playtests (playtests.allowed, per machine):
//     a named machine must be one of them; with none named, every allowed
//     machine that is connected, has autoPick on, is signed in and has room
//     under testCopies.maxPerMachine is a candidate, fewest open copies first,
//     then shortest playtest queue. If none can take it, the hub steps in only
//     when playtests.hubWhenAllowedDown is on.
//   No machine allows playtests (a fresh install, as v2 with no
//   playtestMachine): playtests.hubWhenNoneAllowed sends the copy to the hub,
//   or to the machine the agent names, after the sign-in and room checks.
//
// v2: lib/test-copies.js toolOpen() 243-273; server.js playtestMachine().
import { quoted } from './text.js';
import { AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED, AGENT_TEXT_REFUSALS_NO_PLAYTEST_MACHINE_FREE } from '../constants/agentText.js';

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
 *
 * @typedef {object} Skipped
 * @property {string} machine
 * @property {string} reason        short, for Activity and the {reasons} of a refusal
 * @property {DecisionInit} decision
 *
 * @typedef {object} Pick
 * @property {'allowed'|'hub'|'hubFallback'} mode
 *   allowed: machines that allow playtests; hub: none allows them, so the hub
 *   or the named machine; hubFallback: no allowed machine could take the copy
 *   and playtests.hubWhenAllowedDown sent it to the hub
 * @property {string[]} candidates  best first
 * @property {Skipped[]} skipped
 * @property {DecisionInit} [fallback] set in hubFallback mode
 * @property {DecisionInit} [refusal]  set when candidates is empty
 */

/**
 * @param {{rules: Registry, machines: PickMachine[], hub: string|null, asked?: string|null}} o
 *   machines in machine-file order; asked = the machine the agent named, if any
 * @returns {Pick}
 */
export function pickPlaytestMachines({ rules, machines, hub, asked }) {
  const byId = new Map(machines.map((m) => [m.id, m]));
  const allowed = machines.filter((m) => m.enabled && rules.get('playtests.allowed', { machine: m.id }) === true);
  const name = String(asked ?? '').trim();
  const hubText = hub ? quoted(hub) : AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED;
  /** @type {Skipped[]} */
  const skipped = [];
  /** @type {Pick['mode']} */
  let mode = allowed.length ? 'allowed' : 'hub';
  const refuse = (/** @type {Omit<DecisionInit, 'action'> & {action?: string}} */ init) => ({ mode, candidates: [], skipped, refusal: /** @type {DecisionInit} */ ({ ...init, action: 'refuse' }) });

  if (name && !byId.get(name)?.enabled) {
    return refuse({ rule: 'machines.enabled', machine: name, summary: `Refused a test copy on '${name}': no enabled machine has that name`, detail: { machine: name } });
  }

  /** @type {PickMachine[]} */
  let pool;
  if (mode === 'allowed') {
    if (name && !allowed.some((m) => m.id === name)) {
      return refuse({
        rule: 'playtests.allowed', machine: name, summary: `Refused a test copy on '${name}': it does not allow playtests`,
        detail: { machine: name, allowed: allowed.map((m) => quoted(m.id)).join(', ') },
      });
    }
    pool = name ? allowed.filter((m) => m.id === name) : allowed;
  } else {
    const where = name || hub;
    if (!rules.get('playtests.hubWhenNoneAllowed') || !where) {
      return refuse({ rule: 'playtests.hubWhenNoneAllowed', summary: `Refused a test copy: no machine allows playtests${where ? '' : ' and there is no hub'}`, detail: { hub: hubText } });
    }
    const m = byId.get(where);
    if (!m?.enabled) return refuse({ rule: 'machines.enabled', machine: where, summary: `Refused a test copy: the hub '${where}' is not enabled`, detail: { machine: where } });
    pool = [m];
  }

  /**
   * Why a machine can't take the copy now, or null.
   * @param {PickMachine} m @param {{connected: boolean, autoPick: boolean}} checks @returns {Skipped|null}
   */
  const unavailable = (m, checks) => {
    const ctx = { machine: m.id };
    const skip = (/** @type {string} */ rule, /** @type {string} */ reason, /** @type {Record<string, *>} */ detail) =>
      ({ machine: m.id, reason, decision: /** @type {DecisionInit} */ ({ rule, action: 'skip', machine: m.id, summary: `Passed over '${m.id}' for a test copy: ${reason}`, detail: { machine: m.id, label: m.label || m.id, hub: hubText, ...detail } }) });
    if (checks.connected && m.state !== 'connected') return skip('playtests.hubWhenAllowedDown', `'${m.id}' is not connected`, { state: m.state });
    if (checks.autoPick && rules.get('playtests.autoPick', ctx) === false) return skip('playtests.autoPick', `'${m.id}' has autoPick off`, {});
    if (m.signIn === 'signed_out' && rules.get('signIn.refuseLaunches', ctx)) return skip('signIn.refuseLaunches', `'${m.id}' is signed out of Studio`, { signedOut: `Studio on '${m.id}' is signed out` });
    const limit = rules.get('testCopies.maxPerMachine', ctx);
    const open = m.copies ?? 0;
    if (limit !== null && open >= limit) return skip('testCopies.maxPerMachine', `'${m.id}' has ${open} of ${limit} test copies open`, { open, limit });
    return null;
  };

  // v2 checks the playtest machine's connection, not the hub's; autoPick
  // keeps a machine out of automatic picks only, never out of a named one.
  const checks = { connected: mode === 'allowed', autoPick: mode === 'allowed' && !name };
  /** @type {PickMachine[]} */
  const ok = [];
  for (const m of pool) {
    const s = unavailable(m, checks);
    if (s) skipped.push(s); else ok.push(m);
  }
  const rank = (/** @type {PickMachine} */ a, /** @type {PickMachine} */ b) => (a.copies ?? 0) - (b.copies ?? 0) || (a.queue ?? 0) - (b.queue ?? 0);
  if (ok.length) return { mode, candidates: ok.sort(rank).map((m) => m.id), skipped };

  if (mode === 'allowed' && rules.get('playtests.hubWhenAllowedDown') && hub && !pool.some((m) => m.id === hub)) {
    const h = byId.get(hub);
    const s = h?.enabled ? unavailable(h, { connected: false, autoPick: false }) : null;
    if (h?.enabled && !s) {
      mode = 'hubFallback';
      const fallback = /** @type {DecisionInit} */ ({
        rule: 'playtests.hubWhenAllowedDown', action: 'other', machine: hub,
        summary: `Sent the test copy to the hub '${hub}': no machine that allows playtests could take it (${skipped.map((x) => x.reason).join('; ')})`,
        detail: { machine: hub, hub: hubText },
      });
      return { mode, candidates: [hub], skipped, fallback };
    }
    if (s) skipped.push(s);
  }

  // One machine in play: its own reason, worded as v2 words it.
  if (pool.length === 1) return refuse({ ...skipped[0].decision, summary: `Refused a test copy: ${skipped[0].reason}` });
  const reasons = skipped.map((x) => x.reason).join('; ');
  return refuse({
    rule: 'playtests.allowed', summary: `Refused a test copy: no machine that allows playtests can take one (${reasons})`,
    agentText: AGENT_TEXT_REFUSALS_NO_PLAYTEST_MACHINE_FREE, detail: { reasons, hub: hubText },
  });
}
