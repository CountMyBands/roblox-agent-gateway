// @ts-check
// Machines taken out of the playtest pool (playtests.takeOutFailingMachines). A machine that fails twice in a row to
// open and connect a test copy, or to bring up a whole multi-client test, takes no more playtests: each one sent there
// would end untested. It comes back only once a trial passes there (a copy of an empty place opens, connects, plays and
// stops), tried again after growing gaps. The two kinds of failure are counted apart: a machine that opens every copy
// but never gets a test's players up would else look healthy with each copy it opens.
// Only what says something about the machine is counted, by whoever saw it: never a refusal, a cancelled run, a person's
// own launch, a signed-out Studio, the gateway stopping, or a fault in the game or its tests.
// The pool itself is src/core/playtestPick.js; the trial is run_playtest's (index.js).
import path from 'node:path';
import { isJsonObject, readStore, writeFileAtomic } from '../../core/files.js';
import { errorText, fill } from '../../core/text.js';
import { realSleep } from '../launch/launcher.js';
import {
  PLAYTESTS_MACHINE_OUT_AFTER_FAILURES, PLAYTESTS_MACHINE_OUT_WHY_TEXT, PLAYTESTS_MACHINE_TRIAL_FIRST_GAP_MS,
  PLAYTESTS_MACHINE_TRIAL_GAP_GROWTH, PLAYTESTS_MACHINE_TRIAL_MAX_GAP_MS,
} from '../../constants/playtests.js';

const RULE = 'playtests.takeOutFailingMachines';
const FILE = 'playtest-machines.json';
const clockTime = (/** @type {number} */ ms) => `${new Date(ms).toISOString().slice(11, 16)}Z`; // not-a-rule: the time part of an ISO string

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {'copy'|'session'} Kind  what a machine was asked to bring up: a test copy, or a multi-client test's server and players
 * @typedef {{ok: true}|{ok: false, why: string}|{notNow: string}} Trial  notNow: none ran (the machine is away or full, an update waits), which says nothing about the machine
 * @typedef {{why: string, since: number, failedTrials: number, gapMs: number, nextTrialAt: number}} Out  a machine out of the pool, as kept on disk
 * @typedef {{why: string, since: string, failedTrials: number, nextTrialAt: string, trialRunning: boolean, when: string}} OutView  when: the next trial, in words
 */

/**
 * @param {{rules: Registry, activity: Activity, dataDir?: string, now?: () => number, sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   label?: (machine: string) => string, known?: (machine: string) => boolean, trial: (machine: string) => Promise<Trial>, changed?: () => void}} o
 *   known: the machine is still on the list; changed: a machine left the pool or came back
 */
export function createMachineHealth({ rules, activity, dataDir, now = Date.now, sleep = realSleep, label = (m) => m, known = () => true, trial, changed = () => {} }) {
  /** @type {Map<string, Out>} */
  const out = new Map();
  /** @type {Map<string, Record<Kind, number>>} failures in a row */
  const failures = new Map();
  /** @type {Set<string>} machines whose trial runs now */
  const trying = new Set();
  /** @type {Map<string, AbortController>} each machine's wait for its next trial */
  const waits = new Map();
  let stopped = false;
  /** The machines on disk could not be read at start: that file is left alone. */
  let kept = false;
  const file = dataDir ? path.join(dataDir, FILE) : null;
  const on = (/** @type {string} */ machine) => rules.get(RULE, { machine }) !== false;

  function save() {
    if (!file || stopped || kept) return;
    try { writeFileAtomic(file, `${JSON.stringify({ machines: Object.fromEntries(out) }, null, 2)}\n`); } catch (e) {
      activity.event({ type: 'run-playtest', message: `could not save ${FILE}: ${errorText(e)}` });
    }
  }

  /** @param {string} machine @param {string} summary */
  function putBack(machine, summary) {
    if (!out.delete(machine)) return;
    waits.get(machine)?.abort();
    waits.delete(machine);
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
      if (!mine()) return;
      if (!known(machine)) { out.delete(machine); waits.delete(machine); save(); return; }
      trying.add(machine);
      /** @type {Trial} */
      let r;
      try { r = await trial(machine); } catch (e) { r = { ok: false, why: errorText(e) }; } finally { trying.delete(machine); }
      if (!mine()) return;
      if ('ok' in r && r.ok) return putBack(machine, `${label(machine)} takes playtests again: its trial copy opened, connected, played and stopped`);
      if ('ok' in r) {
        entry.failedTrials += 1;
        entry.gapMs = Math.min(entry.gapMs * PLAYTESTS_MACHINE_TRIAL_GAP_GROWTH, PLAYTESTS_MACHINE_TRIAL_MAX_GAP_MS);
      }
      entry.nextTrialAt = now() + entry.gapMs;
      save();
      if ('ok' in r) activity.decide({ rule: RULE, action: 'hold', machine, summary: `${label(machine)} stays out of the playtest pool: its trial failed (${r.why}); the next is at ${clockTime(entry.nextTrialAt)}`, detail: { failedTrials: entry.failedTrials } });
    }
  }

  /**
   * A machine brought up a copy or a whole multi-client test, or failed to. @param {string} machine @param {Kind} kind
   * @param {boolean} ok @param {string} [why] the failure, in a few words
   */
  function note(machine, kind, ok, why = '') {
    // While it is out only its trial counts.
    if (stopped || !machine || out.has(machine)) return;
    if (!on(machine)) { failures.delete(machine); return; }
    const counts = failures.get(machine) ?? { copy: 0, session: 0 };
    counts[kind] = ok ? 0 : counts[kind] + 1;
    failures.set(machine, counts);
    if (counts[kind] < PLAYTESTS_MACHINE_OUT_AFTER_FAILURES) return;
    failures.delete(machine);
    /** @type {Out} */
    const entry = {
      why: fill(PLAYTESTS_MACHINE_OUT_WHY_TEXT[kind], { times: counts[kind], why }), since: now(),
      failedTrials: 0, gapMs: PLAYTESTS_MACHINE_TRIAL_FIRST_GAP_MS, nextTrialAt: now() + PLAYTESTS_MACHINE_TRIAL_FIRST_GAP_MS,
    };
    out.set(machine, entry);
    save();
    activity.decide({
      rule: RULE, action: 'hold', machine, summary: `Took ${label(machine)} out of the playtest pool: ${entry.why}; its first trial is at ${clockTime(entry.nextTrialAt)}`,
      detail: { kind, failures: counts[kind] },
    });
    changed();
    void watch(machine, entry);
  }

  return {
    note,
    /** Why a machine is out of the pool and when its next trial is, or null while it is in. @param {string} machine @returns {OutView|null} */
    outOf(machine) {
      const e = out.get(machine);
      if (!e) return null;
      const trialRunning = trying.has(machine);
      return {
        why: e.why, since: new Date(e.since).toISOString(), failedTrials: e.failedTrials, nextTrialAt: new Date(e.nextTrialAt).toISOString(), trialRunning,
        when: trialRunning ? 'its trial runs now' : `its next trial is at ${clockTime(e.nextTrialAt)}`,
      };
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
        const entry = { why: String(e.why ?? ''), since: e.since, failedTrials: Number(e.failedTrials) || 0, gapMs: e.gapMs, nextTrialAt: e.nextTrialAt };
        out.set(machine, entry);
        void watch(machine, entry);
      }
    },
    stop() {
      stopped = true;
      for (const ac of waits.values()) ac.abort();
    },
  };
}
