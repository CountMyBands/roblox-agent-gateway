// @ts-check
// Machines taken out of the playtest pool (playtests.takeOutFailingMachines). A machine that fails twice in a row to
// open and connect a test copy, or to bring up a whole multi-client test, is checked at once: a trial in an empty place
// asks the same of it (its copy opens, connects, plays and stops; or a server and players come up, every one joined), and
// no new copy goes there meanwhile. It passes: the machine is
// fine, stays in, and the failure is put down to that game's place or session, so one broken game never empties the
// pool. It fails: the machine is out, and comes back only once a later trial passes, tried again after growing gaps.
// The two kinds of failure are counted apart: a machine that opens every copy but never gets a test's players up would
// else look healthy with each copy it opens.
// Only what says something about the machine is counted, by whoever saw it: never a refusal, a cancelled run, a person's
// own launch, a signed-out Studio, the gateway stopping, or a fault in the game or its tests.
// The pool itself is src/core/playtestPick.js; the trial is run_playtest's (index.js).
import path from 'node:path';
import { isJsonObject, readStore, writeFileAtomic } from '../../core/files.js';
import { errorText, fill } from '../../core/text.js';
import { realSleep } from '../launch/launcher.js';
import {
  PLAYTESTS_MACHINE_GAME_FAULT_TEXT, PLAYTESTS_MACHINE_OUT_AFTER_FAILURES, PLAYTESTS_MACHINE_OUT_WHY_TEXT, PLAYTESTS_MACHINE_TRIAL_FIRST_GAP_MS,
  PLAYTESTS_MACHINE_TRIAL_CLIENTS, PLAYTESTS_MACHINE_TRIAL_DID_TEXT, PLAYTESTS_MACHINE_TRIAL_GAP_GROWTH, PLAYTESTS_MACHINE_TRIAL_MAX_GAP_MS, PLAYTESTS_MACHINE_TRIAL_WAITED_MAX_GAP_MS, PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS,
} from '../../constants/playtests.js';

const RULE = 'playtests.takeOutFailingMachines';
const FILE = 'playtest-machines.json';
const clockTime = (/** @type {number} */ ms) => `${new Date(ms).toISOString().slice(11, 16)}Z`; // not-a-rule: the time part of an ISO string

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {'copy'|'session'} Kind  what a machine was asked to bring up: a test copy, or a multi-client test's server and players
 * @typedef {{ok: true}|{ok: false, why: string}|{notNow: string, started?: boolean}} Trial  notNow: none ran (the machine is away or full, an update waits), which says nothing about the machine; started: a Studio was started for it all the same
 * @typedef {{kind: Kind, why: string, times?: number, since: number, failedTrials: number, gapMs: number, nextTrialAt: number, checking?: boolean, pending?: string}} Out
 *   a machine out of the pool, as kept on disk. kind: what it failed to bring up, so what every trial asks of it; pending:
 *   why its check's trial could not start at the last try. checking: not out, but held until its first trial says whether it or the
 *   game failed (never kept on disk: after a restart it is in, with nothing counted)
 * @typedef {{why: string, since: string, failedTrials: number, nextTrialAt: string, trialRunning: boolean, checking: boolean, when: string}} OutView  when: the next trial, in words
 * @typedef {'passed'|'failed'|'not now'|null} Verdict  a check's outcome; not now: its trial could not start yet; null: the machine is not being checked
 */

/**
 * @param {{rules: Registry, activity: Activity, dataDir?: string, now?: () => number, sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   label?: (machine: string) => string, known?: (machine: string) => boolean, waited?: () => boolean, copyCause?: (machine: string) => string|null, trial: (machine: string, kind: Kind) => Promise<Trial>, changed?: () => void}} o
 *   known: the machine is still on the list; waited: runs wait for a machine; copyCause: why copies there can't connect, once it is known; changed: a machine left the pool or came back
 */
export function createMachineHealth({ rules, activity, dataDir, now = Date.now, sleep = realSleep, label = (m) => m, known = () => true, waited = () => false, copyCause = () => null, trial, changed = () => {} }) {
  /** @type {Map<string, Out>} */
  const out = new Map();
  /** @type {Map<string, Record<Kind, number>>} failures in a row */
  const failures = new Map();
  /** @type {Set<string>} machines whose trial runs now */
  const trying = new Set();
  /** @type {Map<string, AbortController>} each machine's wait for its next trial */
  const waits = new Map();
  /** @type {Set<string>} machines whose wait was made shorter: it starts again, to its new end */
  const shorter = new Set();
  /** @type {Map<string, ((v: Verdict) => void)[]>} runs that wait to hear how a machine's check went (verdict) */
  const asking = new Map();
  /** @type {Map<string, {v: Verdict, at: number}>} each machine's last check that said something */
  const last = new Map();
  let stopped = false;
  /** The machines on disk could not be read at start: that file is left alone. */
  let kept = false;
  const file = dataDir ? path.join(dataDir, FILE) : null;
  const on = (/** @type {string} */ machine) => rules.get(RULE, { machine }) !== false;

  /** Why a machine is out or checked: the known cause once there is one, else what its failures looked like. @param {string} machine @param {Out} e */
  function whyOut(machine, e) {
    const cause = e.kind === 'copy' && e.times ? copyCause(machine) : null;
    return cause ? fill(PLAYTESTS_MACHINE_OUT_WHY_TEXT.copy, { times: e.times, why: cause }) : e.why;
  }

  function save() {
    if (!file || stopped || kept) return;
    try { writeFileAtomic(file, `${JSON.stringify({ machines: Object.fromEntries([...out].filter(([, e]) => !e.checking)) }, null, 2)}\n`); } catch (e) {
      activity.event({ type: 'run-playtest', message: `could not save ${FILE}: ${errorText(e)}` });
    }
  }

  /** @param {string} machine @param {Verdict} v */
  function tell(machine, v) {
    if (v === 'passed' || v === 'failed') last.set(machine, { v, at: now() });
    const waiting = asking.get(machine) ?? [];
    asking.delete(machine);
    for (const resolve of waiting) resolve(v);
  }

  /** @param {string} machine @param {string} summary @param {Verdict} [v] */
  function putBack(machine, summary, v = null) {
    if (!out.delete(machine)) return;
    waits.get(machine)?.abort();
    waits.delete(machine);
    tell(machine, v);
    save();
    activity.decide({ rule: RULE, action: 'other', machine, summary });
    changed();
  }

  /** Runs a machine's trials until one passes, each after its gap. @param {string} machine @param {Out} entry */
  async function watch(machine, entry) {
    const mine = () => !stopped && out.get(machine) === entry;
    while (mine()) {
      const ac = new AbortController();
      waits.set(machine, ac);
      await sleep(Math.max(0, entry.nextTrialAt - now()), ac.signal);
      const startAgain = shorter.delete(machine);
      if (!mine()) return;
      if (startAgain) continue;
      if (!known(machine)) { out.delete(machine); waits.delete(machine); tell(machine, null); save(); return; }
      trying.add(machine);
      /** @type {Trial} */
      let r;
      try { r = await trial(machine, entry.kind); } catch (e) { r = { ok: false, why: errorText(e) }; } finally { trying.delete(machine); }
      if (!mine()) return;
      const { checking, kind } = entry;
      const did = fill(PLAYTESTS_MACHINE_TRIAL_DID_TEXT[kind], { clients: PLAYTESTS_MACHINE_TRIAL_CLIENTS });
      // Its copy opened as well, so a count of either kind starts again.
      if (kind === 'session' && 'ok' in r && r.ok) failures.delete(machine);
      if (checking && 'ok' in r && r.ok) return putBack(machine, `${label(machine)} stays in the playtest pool: it ${did}, so its last failure is put down to ${PLAYTESTS_MACHINE_GAME_FAULT_TEXT[kind]} (${entry.why})`, 'passed');
      if (checking && 'ok' in r) {
        delete entry.checking;
        delete entry.pending;
        Object.assign(entry, { since: now(), failedTrials: 1, nextTrialAt: now() + entry.gapMs });
        save();
        activity.decide({
          rule: RULE, action: 'hold', machine, summary: `Took ${label(machine)} out of the playtest pool: ${whyOut(machine, entry)}, and an empty place failed there too (${r.why}); its next trial is at ${clockTime(entry.nextTrialAt)}`,
          detail: { kind, failedTrials: 1 },
        });
        tell(machine, 'failed');
        changed();
        continue;
      }
      if (checking) {
        // No trial ran, so nothing is known: soon again (its room frees as the copies there end), but no Studio start after another.
        entry.nextTrialAt = now() + ('started' in r && r.started ? entry.gapMs : PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS);
        if ('notNow' in r) entry.pending = r.notNow;
        tell(machine, 'not now');
        continue;
      }
      if ('ok' in r && r.ok) return putBack(machine, `${label(machine)} takes playtests again: it ${did}`);
      if ('notNow' in r) {
        // None ran (an update waited, no room, the machine away) and nothing was started: it runs as soon as it can.
        entry.nextTrialAt = now() + (r.started ? entry.gapMs : PLAYTESTS_SCRIPTED_MACHINE_RECHECK_MS);
        continue;
      }
      entry.failedTrials += 1;
      const cause = entry.kind === 'copy' ? copyCause(machine) : null;
      entry.gapMs = Math.min(entry.gapMs * PLAYTESTS_MACHINE_TRIAL_GAP_GROWTH, waited() ? PLAYTESTS_MACHINE_TRIAL_WAITED_MAX_GAP_MS : PLAYTESTS_MACHINE_TRIAL_MAX_GAP_MS);
      entry.nextTrialAt = now() + entry.gapMs;
      save();
      activity.decide({ rule: RULE, action: 'hold', machine, summary: `${label(machine)} stays out of the playtest pool: its trial failed (${r.why})${cause ? `; known cause: ${cause}` : ''}; the next is at ${clockTime(entry.nextTrialAt)}`, detail: { failedTrials: entry.failedTrials } });
    }
  }

  /**
   * A machine brought up a copy or a whole multi-client test, or failed to. @param {string} machine @param {Kind} kind
   * @param {boolean} ok @param {string} [why] the failure, in a few words
   */
  function note(machine, kind, ok, why = '') {
    // While it is out or being checked only its trial counts.
    if (stopped || !machine || out.has(machine)) return;
    if (!on(machine)) { failures.delete(machine); return; }
    const counts = failures.get(machine) ?? { copy: 0, session: 0 };
    counts[kind] = ok ? 0 : counts[kind] + 1;
    failures.set(machine, counts);
    if (counts[kind] < PLAYTESTS_MACHINE_OUT_AFTER_FAILURES) return;
    const times = counts[kind];
    // Only this kind's: a copy's trial says nothing about a multi-client test that failed before it.
    counts[kind] = 0;
    /** @type {Out} */
    const entry = {
      kind, times, why: fill(PLAYTESTS_MACHINE_OUT_WHY_TEXT[kind], { times, why }), since: now(),
      failedTrials: 0, gapMs: PLAYTESTS_MACHINE_TRIAL_FIRST_GAP_MS, nextTrialAt: now(), checking: true,
    };
    out.set(machine, entry);
    activity.decide({
      rule: RULE, action: 'hold', machine, summary: `Checking ${label(machine)} with an empty place before it takes more playtests: ${entry.why}`,
      detail: { kind, failures: times },
    });
    changed();
    void watch(machine, entry);
  }

  return {
    note,
    /** Whether one more failure of this kind sets off a check of the machine. @param {string} machine @param {Kind} kind */
    nearCheck: (machine, kind) => !stopped && on(machine) && !out.has(machine) && (failures.get(machine)?.[kind] ?? 0) + 1 >= PLAYTESTS_MACHINE_OUT_AFTER_FAILURES,
    /**
     * How the check of a machine goes, for a run whose failure there it is about: the outcome of the trial that runs now
     * or, with none running, of one tried at once. The run asks once its own copy has closed, so a trial that found no
     * room beside that copy is tried once more. A check already over by then counts when it ended after the failure.
     * @param {string} machine @param {number} since when the failure was @returns {Promise<Verdict>}
     */
    async verdict(machine, since) {
      for (let again = true; ; again = false) {
        const over = last.get(machine);
        if (over && over.at >= since) return over.v;
        if (stopped || !out.get(machine)?.checking) return null;
        const running = trying.has(machine);
        const heard = new Promise((/** @type {(v: Verdict) => void} */ resolve) => { asking.set(machine, [...(asking.get(machine) ?? []), resolve]); });
        if (!running) waits.get(machine)?.abort();
        const v = await heard;
        if (v !== 'not now' || !running || !again) return v;
      }
    },
    /** Why a machine takes no new copy (out of the pool, or being checked) and when its next trial is, or null while it does. @param {string} machine @returns {OutView|null} */
    outOf(machine) {
      const e = out.get(machine);
      if (!e) return null;
      const trialRunning = trying.has(machine);
      return {
        why: whyOut(machine, e), since: new Date(e.since).toISOString(), failedTrials: e.failedTrials, nextTrialAt: new Date(e.nextTrialAt).toISOString(), trialRunning, checking: Boolean(e.checking),
        when: trialRunning ? 'its trial runs now' : e.checking ? (e.pending ? `its trial is pending: ${e.pending}` : 'its trial starts now') : `its next trial is at ${clockTime(e.nextTrialAt)}`,
      };
    },
    /** Runs wait for a machine: none that is out waits longer than PLAYTESTS_MACHINE_TRIAL_WAITED_MAX_GAP_MS after its last trial. */
    runsWait() {
      for (const [machine, e] of out) {
        if (stopped || e.checking || trying.has(machine) || e.gapMs <= PLAYTESTS_MACHINE_TRIAL_WAITED_MAX_GAP_MS) continue;
        e.nextTrialAt -= e.gapMs - PLAYTESTS_MACHINE_TRIAL_WAITED_MAX_GAP_MS;
        e.gapMs = PLAYTESTS_MACHINE_TRIAL_WAITED_MAX_GAP_MS;
        save();
        shorter.add(machine);
        waits.get(machine)?.abort();
      }
    },
    /** The setting changed: a machine it is off for goes straight back. */
    settingsChanged() {
      for (const machine of [...out.keys()]) if (!on(machine)) putBack(machine, `${label(machine)} takes playtests again: taking failing machines out was turned off`);
    },
    /** The machines a gateway before this one had out stay out until their trial, a restart being no proof they work. */
    start() {
      if (!file) return;
      const { data, error } = readStore(file, (s) => isJsonObject(s.machines) && Object.values(s.machines).every(isJsonObject));
      if (error) {
        kept = true;
        activity.event({ type: 'run-playtest', message: error.message, serious: error.serious });
      }
      for (const [machine, e] of Object.entries(data?.machines ?? {})) {
        if (!on(machine) || out.has(machine) || ![e.since, e.gapMs, e.nextTrialAt].every(Number.isFinite)) continue;
        /** @type {Out} */
        const entry = { kind: e.kind === 'session' ? 'session' : 'copy', why: String(e.why ?? ''), ...(Number(e.times) > 0 ? { times: Number(e.times) } : {}), since: e.since, failedTrials: Number(e.failedTrials) || 0, gapMs: e.gapMs, nextTrialAt: e.nextTrialAt };
        out.set(machine, entry);
        void watch(machine, entry);
      }
    },
    stop() {
      stopped = true;
      for (const ac of waits.values()) ac.abort();
      for (const machine of [...asking.keys()]) tell(machine, null);
    },
  };
}
