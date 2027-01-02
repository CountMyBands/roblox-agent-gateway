// @ts-check
// Where an agent's test copy goes. Pure: the machines and their state come
// in; out come the machines that may take the copy (best first), a Decision
// for every machine passed over, and the refusal when none is left. The
// caller records the Decisions (activity.decide) and opens the copy on the
// first candidate.
//
//   Some machine allows playtests (its Mode, machines.mode, is Playtests or Both):
//     a named machine must be one of them; with none named, every allowed
//     machine that is connected, is signed in and has room
//     under testCopies.maxPerMachine is a candidate: in playtests.order when
//     one is set (fill in order), then an overloaded one after the others
//     (health.overload.*: it still takes the copy when they can't), then fewest open copies first,
//     then shortest playtest queue. If none can take it, the copy is refused:
//     it never falls back to another machine (PLAYTESTS_MACHINE_DOWN_TEXT).
//   No machine allows playtests: no copy opens anywhere (PLAYTESTS_NONE_ALLOWED_TEXT).
//   The hub is a machine like any other here: its Mode alone decides
//   (the user 2026-12-07: "It's win or Second PC" should not be a separate rule).
//   A signed-out machine never takes one (SIGN_IN_REFUSE_LAUNCHES), nor one
//   whose tool switches turn open_test_copy off (TOOLS_MACHINE_ARGUMENT) or
//   turn start_stop_play off: no agent could playtest in the copy.
//
// v2: lib/test-copies.js toolOpen() 243-273; server.js playtestMachine().
import { fill, quoted } from './text.js';
import { refusalFault } from './fault.js';
import { playtestsHere } from './machineMode.js';
import { agentPlay, playSetting } from '../features/playtests/agentPlay.js';
import { AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED, AGENT_TEXT_REFUSALS_COPY_PLAY_DISABLED, AGENT_TEXT_REFUSALS_NO_PLAYTEST_MACHINE_FREE } from '../constants/agentText.js';
import { SIGN_IN_ONLY_USER_CLEARS_TEXT } from '../constants/signIn.js';
import { PLAYTESTS_MACHINE_CHECKING_TEXT, PLAYTESTS_MACHINE_DOWN_TEXT, PLAYTESTS_MACHINE_NEEDS_TOOL, PLAYTESTS_NONE_ALLOWED_TEXT } from '../constants/playtests.js';

const COPY_TOOL = 'open_test_copy';
const PLAY_TOOL = 'start_stop_play';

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
 * @property {boolean} [overloaded]  its processor or memory stays full (features/deviceLoad): of machines in the same place, it comes last
 * @property {boolean|null} [studioTools]  it lists PLAYTESTS_MACHINE_NEEDS_TOOL (false: its list lacks it; null: it lists no tools at all, as with no Studio open there)
 * @property {boolean} [linkStale]  its Studio link is older than its Studio and restarts once its runs end (machines.staleLinkRestart)
 * @property {{method: string, at: string}|null} [unanswered]  its app let a request time out and has not answered one since (DEVICES_UNANSWERED_SKIPS_PLAYTESTS)
 * @property {{why: string, when: string, checking?: boolean}|null} [outOfPool]  taken out until a trial passes there; when: its next trial; checking: held while its first one says whether it is taken out (playtests.takeOutFailingMachines)
 * @property {{version: string}|null} [updating]  its app has an update ready and installs it when its playtests end (DEVICES_UPDATES_WAIT_FOR_TESTS)
 *
 * @typedef {object} Skipped
 * @property {string} machine
 * @property {string} reason        short, for Activity and the {reasons} of a refusal
 * @property {DecisionInit} decision
 * @property {boolean} [passing]    it ends by itself (a dropped connection, a missed answer): waiting helps. A setting, a
 *   signed-out Studio and a full machine are not this (testCopies waits for room on its own)
 *
 * @typedef {object} Pick
 * @property {string[]} candidates  best first
 * @property {Skipped[]} skipped
 * @property {DecisionInit} [refusal]  set when candidates is empty
 * @property {boolean} [passing]  with refusal: a machine that could take the copy is only away for now (Skipped.passing)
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
  const allowed = machines.filter((m) => m.enabled && playtestsHere(rules, m.id));
  const name = String(asked ?? '').trim();
  const hubText = hub ? quoted(hub) : AGENT_TEXT_INSTRUCTIONS_HUB_UNNAMED;
  /** @type {Skipped[]} */
  const skipped = [];
  const refuse = (/** @type {Omit<DecisionInit, 'action'> & {action?: string}} */ init) => ({ candidates: [], skipped, refusal: /** @type {DecisionInit} */ ({ ...init, action: 'refuse' }), ...(skipped.some((s) => s.passing) ? { passing: true } : {}) });

  if (name && !byId.get(name)?.enabled) {
    return refuse({ rule: 'machines.enabled', machine: name, summary: `Refused a test copy on '${name}': no enabled machine has that name`, detail: { machine: name, known: byId.has(name) } });
  }
  if (!allowed.length) {
    return refuse({ rule: 'machines.mode', summary: `Refused a test copy${name ? ` on '${name}'` : ''}: no machine is in Playtests or Both mode`, agentText: PLAYTESTS_NONE_ALLOWED_TEXT, detail: { machine: name } });
  }
  if (name && !allowed.some((m) => m.id === name)) {
    return refuse({
      rule: 'machines.mode', machine: name, summary: `Refused a test copy on '${name}': its Mode does not take playtests`,
      // {where}: v2's "the hub" when the hub was asked for (lib/test-copies.js:260), else the machine.
      detail: { machine: name, allowed: allowed.map((m) => quoted(m.id)).join(', '), where: name === hub ? 'the hub' : quoted(name) },
    });
  }
  /** @type {PickMachine[]} */
  const pool = name ? allowed.filter((m) => m.id === name) : allowed;

  /**
   * Why a machine can't take the copy now, or null.
   * @param {PickMachine} m @returns {Skipped|null}
   */
  const unavailable = (m) => {
    const ctx = { machine: m.id };
    /** @param {{rule: string, agentText?: string}|{constant: string}} why @param {string} reason @param {Record<string, *>} detail */
    const skip = (why, reason, detail) =>
      ({ machine: m.id, reason, decision: /** @type {DecisionInit} */ ({ ...why, action: 'skip', machine: m.id, summary: `Passed over '${m.id}' for a test copy: ${reason}`, detail: { machine: m.id, label: m.label || m.id, hub: hubText, ...detail } }) });
    // TOOLS_MACHINE_ARGUMENT: a machine whose tool switches turn open_test_copy off never takes a copy.
    if (toolOff(m.id)) return skip({ rule: 'tools.disabled' }, `'${m.id}' has open_test_copy turned off`, { tool: COPY_TOOL });
    // Agents may not press Play there (start_stop_play turned off): a copy could never be playtested.
    if (!agentPlay(rules, m.id)) return skip({ rule: 'tools.disabled', agentText: AGENT_TEXT_REFUSALS_COPY_PLAY_DISABLED }, `agents may not press Play on '${m.id}' (${playSetting(rules, m.id)})`, { tool: PLAY_TOOL, where: quoted(m.id), settings: playSetting(rules, m.id) });
    /** @param {Skipped} s @returns {Skipped} */
    const passing = (s) => ({ ...s, passing: true });
    if (m.state !== 'connected') return passing(skip({ rule: 'machines.mode', agentText: PLAYTESTS_MACHINE_DOWN_TEXT }, `'${m.id}' is not connected`, { state: m.state, fault: 'gateway' }));
    // DEVICES_UPDATES_WAIT_FOR_TESTS: its app restarts once what is being tested there ends, so nothing new goes there.
    if (m.updating) return passing(skip({ constant: 'devices.DEVICES_UPDATES_WAIT_FOR_TESTS' }, `'${m.id}' is about to update its app to ${m.updating.version}`, { version: m.updating.version, fault: 'gateway' }));
    // PLAYTESTS_MACHINE_NEEDS_TOOL: connected, but its list lacks the tool every call in a copy needs. An empty list
    // (null) is no Studio open there: the copy itself brings the tools.
    if (m.studioTools === false) return passing(skip({ constant: 'playtests.PLAYTESTS_MACHINE_NEEDS_TOOL' }, `'${m.id}' lists no ${PLAYTESTS_MACHINE_NEEDS_TOOL} yet (its Studio tools are not listed)`, { tool: PLAYTESTS_MACHINE_NEEDS_TOOL }));
    // machines.staleLinkRestart: every call there answers "Client proxy is out of date" until its link restarts.
    if (m.linkStale) return passing(skip({ rule: 'machines.staleLinkRestart' }, `'${m.id}' waits for its Studio link to restart (its Studio updated)`, {}));
    // DEVICES_UNANSWERED_SKIPS_PLAYTESTS: until it answers again, the other machines take the copies.
    if (m.unanswered) return passing(skip({ constant: 'devices.DEVICES_UNANSWERED_SKIPS_PLAYTESTS' }, `'${m.id}' did not answer ${m.unanswered.method} the last time the gateway asked`, { method: m.unanswered.method, at: m.unanswered.at }));
    if (m.signIn === 'signed_out') return skip({ constant: 'signIn.SIGN_IN_REFUSE_LAUNCHES' }, `'${m.id}' is signed out of Studio`, { signedOut: fill(SIGN_IN_ONLY_USER_CLEARS_TEXT, { machine: m.id }) });
    // playtests.takeOutFailingMachines: last of the reasons, so a machine out only for this is told from one that is also away.
    if (m.outOfPool) return passing(skip({ rule: 'playtests.takeOutFailingMachines', ...(m.outOfPool.checking ? { agentText: PLAYTESTS_MACHINE_CHECKING_TEXT } : {}) }, `'${m.id}' ${m.outOfPool.checking ? 'is being checked before it takes more playtests' : 'is out of the playtest pool'}: ${m.outOfPool.why}; ${m.outOfPool.when}`, { why: m.outOfPool.why, when: m.outOfPool.when, fault: 'gateway' }));
    const limit = rules.get('testCopies.maxPerMachine', ctx);
    const open = m.copies ?? 0;
    if (limit !== null && open >= limit) return skip({ rule: 'testCopies.maxPerMachine' }, `'${m.id}' has ${open} of ${limit} test copies open`, { open, limit });
    return null;
  };

  // (playtests.autoPick, which kept a machine out of automatic picks only, was merged into playtests.allowed 2026-12-04,
  // and that into machines.mode 2026-12-19.)
  /** @type {PickMachine[]} */
  const ok = [];
  for (const m of pool) {
    const s = unavailable(m);
    if (s) skipped.push(s); else ok.push(m);
  }
  // playtests.order: with an order set, the first listed machine that can take the copy comes first (fill in order);
  // empty, the fewest open copies first (spread evenly). A machine that lists no tools yet comes after the rest. An
  // overloaded one comes after those in the same place only: the order the user set stands.
  const at = playtestOrder(rules);
  const bare = (/** @type {PickMachine} */ m) => (m.studioTools === null ? 1 : 0);
  const rank = (/** @type {PickMachine} */ a, /** @type {PickMachine} */ b) => bare(a) - bare(b) || at(a.id) - at(b.id) || Number(a.overloaded === true) - Number(b.overloaded === true) || (a.copies ?? 0) - (b.copies ?? 0) || (a.queue ?? 0) - (b.queue ?? 0);
  if (ok.length) return { candidates: ok.sort(rank).map((m) => m.id), skipped };
  // No allowed machine can take it: never another machine (PLAYTESTS_MACHINE_DOWN_TEXT).

  // One machine in play: its own reason, worded as v2 words it.
  if (pool.length === 1) return refuse({ ...skipped[0].decision, summary: `Refused a test copy: ${skipped[0].reason}` });
  const reasons = skipped.map((x) => x.reason).join('; ');
  // Agents' Play is off on every one of them: only the user can change that, so waiting is never the advice.
  if (skipped.every((x) => x.decision.detail?.tool === PLAY_TOOL)) {
    const settings = [...new Set(skipped.map((x) => x.decision.detail?.settings))].join('; ');
    return refuse({
      rule: 'tools.disabled', summary: `Refused a test copy: ${reasons}`, agentText: AGENT_TEXT_REFUSALS_COPY_PLAY_DISABLED,
      detail: { where: skipped.map((x) => quoted(x.machine)).join(', '), settings, reasons },
    });
  }
  // Whose fault: every machine's when they agree (all signed out: the user's), else the gateway had none to give.
  const faults = new Set(skipped.map((x) => refusalFault(x.decision, x.reason)));
  const fault = faults.size === 1 ? [...faults][0] : 'gateway';
  return refuse({
    rule: 'machines.mode', summary: `Refused a test copy: no machine that allows playtests can take one (${reasons})`,
    agentText: AGENT_TEXT_REFUSALS_NO_PLAYTEST_MACHINE_FREE, detail: { reasons, hub: hubText, fault },
  });
}
