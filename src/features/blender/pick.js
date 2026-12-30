// @ts-check
// Where a Blender job may run. Pure: the machines and what is known of them come in; out come the ones that could run it
// now, best first, or the refusal. Room is not looked at here: test copies' own line gives it (claimBlender).
//
//   A machine takes Blender jobs when "Can open Blender" (blender.allowed) is on for it and its Mode is not Off, its app is
//   connected and new enough, and it has a Blender (the asked version). An agent on a paired device may use its own
//   machine only, unless the hub gave that device devices.canRunBlender. Best first: one nobody uses, then one
//   in use (a person there, or a busy graphics card), then an overloaded one; among equals playtests.order, then the most
//   free test slots. Only an order: each is still used when no better one has room.
import { quoted } from '../../core/text.js';
import { machineMode } from '../../core/machineMode.js';
import { playtestOrder } from '../../core/playtestPick.js';
import { BLENDER_NONE_ALLOWED_TEXT, BLENDER_NO_MACHINE_TEXT } from '../../constants/blender.js';

/**
 * @typedef {object} BlenderMachine
 * @property {string} id
 * @property {boolean} connected               its app is on the line (the hub always is)
 * @property {string|null} [problem]           why its app can't run Blender jobs at all (too old), or null
 * @property {string[]|null} versions          the Blenders it has, newest first; null: it has not said yet
 * @property {{version: string}|null} [updating]  its app is about to install an update
 * @property {number} free                     test slots free there
 * @property {string|null} [overloaded]        what is full there ("processor 98%"), or null
 * @property {string|null} [inUse]             who or what uses it ("someone is using it"), or null
 */

/** How much a job would be in the way there: 0 not at all, 1 it is in use, 2 it is overloaded. @param {BlenderMachine} m */
export const inTheWay = (m) => (m.overloaded ? 2 : m.inUse ? 1 : 0);

/** Whether a machine's versions hold the asked one, or a longer form of it (major.minor takes any patch). @param {string[]} versions @param {string} wanted */
export const hasVersion = (versions, wanted) => versions.some((v) => !wanted || v === wanted || v.startsWith(`${wanted}.`));

/**
 * @param {{rules: import('../../rules/registry.js').Registry, machines: BlenderMachine[], asked: string|null, via: string|null, version: string, tool?: string}} o
 *   machines: the enabled ones; tool: the one that asks (run_blender, open_blender), which a machine may have turned off; asked: the machine the agent named; via: the paired device the agent is on, null for the hub's
 * @returns {import('../testCopies/copies.js').BlenderPick}
 */
export function pickBlenderMachines({ rules, machines, asked, via, version, tool = 'run_blender' }) {
  /** @param {Omit<import('../../rules/decision.js').DecisionInit, 'action'>} refusal @returns {import('../testCopies/copies.js').BlenderPick} */
  const refuse = (refusal) => ({ candidates: [], refusal });
  if (asked && !machines.some((m) => m.id === asked)) {
    return refuse({ rule: 'machines.enabled', machine: asked, summary: `Refused a Blender job on '${asked}': no enabled machine has that name`, detail: { machine: asked, known: false } });
  }
  const own = via && rules.get('devices.canRunBlender', { machine: via }) !== true ? via : null;
  if (own && asked && asked !== own) {
    return refuse({ rule: 'devices.canRunBlender', machine: own, summary: `Refused a Blender job on '${asked}' from an agent on '${own}'`, detail: { device: own, machine: asked } });
  }
  const pool = machines.filter((m) => !own || m.id === own);
  const allowed = pool.filter((m) => rules.get('blender.allowed', { machine: m.id }) === true);
  if (!allowed.length) return refuse({ rule: 'blender.allowed', summary: 'Refused a Blender job: no machine may open Blender', agentText: BLENDER_NONE_ALLOWED_TEXT });
  if (asked && !allowed.some((m) => m.id === asked)) {
    return refuse({ rule: 'blender.allowed', machine: asked, summary: `Refused a Blender job on '${asked}': it may not open Blender`, detail: { machine: asked, allowed: allowed.map((m) => quoted(m.id)).join(', ') } });
  }

  /** Why a machine can't take one now, and whether that ends by itself; null when it can. @param {BlenderMachine} m @returns {{why: string, passing?: boolean}|null} */
  const unavailable = (m) => {
    if (machineMode(rules, m.id) === 'off') return { why: `'${m.id}' is in Off mode` };
    if ([...rules.get('tools.disabled'), ...rules.get('tools.disabled', { machine: m.id })].includes(tool)) return { why: `'${m.id}' has ${tool} turned off` };
    if (!m.connected) return { why: `'${m.id}' is not connected`, passing: true };
    if (m.problem) return { why: m.problem };
    if (m.updating) return { why: `'${m.id}' is about to update its app to ${m.updating.version}`, passing: true };
    if (!m.versions) return { why: `'${m.id}' has not said yet whether it has Blender`, passing: true };
    if (!m.versions.length) return { why: `Blender is not installed on '${m.id}'` };
    if (!hasVersion(m.versions, version)) return { why: `'${m.id}' has Blender ${m.versions.join(', ')}, not ${version}` };
    return null;
  };
  const looked = allowed.filter((m) => !asked || m.id === asked).map((m) => ({ m, no: unavailable(m) }));
  const at = playtestOrder(rules);
  const ok = looked.filter((x) => !x.no).map((x) => x.m).sort((a, b) => inTheWay(a) - inTheWay(b) || at(a.id) - at(b.id) || b.free - a.free);
  if (ok.length) return { candidates: ok.map((m) => m.id) };
  const why = looked.map((x) => x.no?.why).join('; ');
  return {
    candidates: [], why, passing: looked.some((x) => x.no?.passing),
    refusal: { rule: 'blender.allowed', ...(asked ? { machine: asked } : {}), summary: `Refused a Blender job: ${why}`, agentText: BLENDER_NO_MACHINE_TEXT, detail: { reasons: why } },
  };
}
