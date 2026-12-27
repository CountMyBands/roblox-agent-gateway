// @ts-check
// run_playtest's network option: {incomingReplicationLag: seconds}, Studio's one network emulation setting
// (launches.STUDIO_HOST_REPLICATION_LAG_SETTING), set in the run's own copies and nowhere else
// (PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE).
//
// Studio writes the setting to the machine's settings file the moment a Studio sets it, and every Studio started on
// that machine reads the file as it starts; a running Studio keeps its own value. So each change happens in a window
// per machine in which no Studio starts there (no launch: the launcher's quietWindow; no multi-client test's Studios:
// this module's own lock), and the file's value is put back before the window ends:
//   - solo Play: the copy's own Studio takes the delay, the file is put back at once;
//   - a multi-client test: its server and players read the delay from the file as they start, so the file holds it
//     until they have joined, then is put back.
// After the run the copy's own value goes back and the file is checked, before the copy closes. What a window would
// put back is kept on disk until it is back, so a gateway stopped mid-window puts it back when it starts.
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_HOST_REPLICATION_LAG_SETTING } from '../../constants/launches.js';
import { PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS, PLAYTESTS_SCRIPTED_NETWORK_NO_HOST_TEXT, PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE, PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS } from '../../constants/playtests.js';
import { fill } from '../../core/text.js';
import { readStore, writeFileAtomic } from '../../core/files.js';
import { lagLiteral } from '../../machines/hosts/common.js';

const CONSTANT = 'playtests.PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE';
/** Two delays read back as the same (the file keeps a double's full digits, not the value as typed). */
const SAME = 1e-9; // not-a-rule: float comparison tolerance
/** @param {number|null} a @param {number|null} b */
const same = (a, b) => a !== null && b !== null && Math.abs(a - b) < SAME;
/** @param {*} e */
const errorText = (e) => (e instanceof Error ? e.message : String(e));

/**
 * @typedef {{found: boolean, value: number|null}} LagSwap
 * @typedef {{replicationLag?: (value?: number|null) => Promise<LagSwap>}} LagHost
 * @typedef {(target: string, code: string, dm: 'Edit'|'Server'|'Client', timeoutMs: number) => Promise<{text: string, isError: boolean}>} Luau
 */

/**
 * run_playtest's network argument, checked before any copy opens: {incomingReplicationLag: seconds}, 0 to
 * PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS (0: no delay, today's behaviour).
 * @param {*} value @returns {{lag: number}|{error: string}}
 */
export function parseNetwork(value) {
  const usage = `network takes {"incomingReplicationLag": seconds}, 0 to ${PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS} (Studio has no other network emulation setting)`;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: usage };
  const other = Object.keys(value).filter((k) => k !== 'incomingReplicationLag');
  if (other.length) return { error: `${usage}; not ${other.join(', ')}` };
  const lag = value.incomingReplicationLag;
  if (typeof lag !== 'number' || !Number.isFinite(lag) || lag < 0 || lag > PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS) return { error: `${usage}; not ${JSON.stringify(lag)}` };
  return { lag };
}

/**
 * @param {{
 *   activity: import('../../core/activity.js').Activity,
 *   hostFor: (machine: string) => {host?: LagHost, problem?: *},
 *   quietWindow: <T>(machine: string, task: () => Promise<T>, label?: string, o?: {starts?: boolean}) => Promise<T>,
 *   luau: Luau,
 *   dataDir?: string,
 * }} o
 */
export function createNetwork({ activity, hostFor, quietWindow, luau, dataDir }) {
  // ------------------------------------------------------------ what windows would put back, on disk
  const file = dataDir ? path.join(dataDir, PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE) : null;
  /** @type {Map<string, number>} machine -> the value its settings file is to get back */
  const pending = new Map();
  const loaded = file ? readStore(file, (s) => Object.values(s).every(Number.isFinite)) : null;
  if (loaded?.error) activity.event({ type: 'run-playtest', message: loaded.error.message, serious: loaded.error.serious });
  for (const [machine, value] of Object.entries(loaded?.data ?? {})) pending.set(machine, Number(value));
  const save = () => {
    if (!file || loaded?.error) return;
    try {
      if (!pending.size) { fs.rmSync(file, { force: true }); return; }
      writeFileAtomic(file, `${JSON.stringify(Object.fromEntries(pending), null, 2)}\n`);
    } catch (e) {
      activity.event({ type: 'run-playtest', message: `could not keep ${PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE}: ${errorText(e)}` });
    }
  };

  // ------------------------------------------------------------ machines where a run plays with the delay
  // A copy's Studio may write its settings again mid-run (EDU 2026-12-10: some 35 s into solo Play, the file held the
  // delay for a minute until the post-run check), so while a run plays with the delay on a machine, every Studio start
  // there is preceded by a check of the file (beforeStart: the launcher's beforeLaunch and multi-client tests' starts).
  /** @type {Map<string, {value: number, copies: Set<string>}>} machine -> its file's value and the copies playing with the delay */
  const active = new Map();
  /** @param {string} machine @param {number} value @param {string} copy */
  const activate = (machine, value, copy) => { const a = active.get(machine) ?? { value, copies: new Set() }; a.value = value; a.copies.add(copy); active.set(machine, a); };
  /** @param {string} machine @param {string} copy */
  const deactivate = (machine, copy) => { const a = active.get(machine); if (!a) return; a.copies.delete(copy); if (!a.copies.size) active.delete(machine); };

  // ------------------------------------------------------------ one window per machine; multi-client tests' starts share
  /** @type {Map<string, {spawning: number, window: boolean, waiters: (() => void)[]}>} */
  const locks = new Map();
  const lockOf = (/** @type {string} */ machine) => {
    let l = locks.get(machine);
    if (!l) { l = { spawning: 0, window: false, waiters: [] }; locks.set(machine, l); }
    return l;
  };
  const wake = (/** @type {string} */ machine) => { const l = lockOf(machine); for (const w of l.waiters.splice(0)) w(); };
  /** Until the next wake on machine. @param {string} machine */
  const turn = (machine) => new Promise((resolve) => lockOf(machine).waiters.push(() => resolve(undefined)));
  /**
   * A window: alone on the machine (no other window, no multi-client test starting). starts: task starts a multi-client
   * test's Studios (the launcher counts them as a launch: STUDIO_LAUNCH_GAP_COUNTS_TEST_STARTS).
   * @template T @param {string} machine @param {() => Promise<T>} task @param {string} label @param {{starts?: boolean}} [o]
   */
  async function window(machine, task, label, o = {}) {
    const l = lockOf(machine);
    // Checked and taken with no await between, so two windows never both see the machine free.
    while (l.window || l.spawning > 0) await turn(machine);
    l.window = true;
    try { return await quietWindow(machine, task, label, o); } finally { l.window = false; wake(machine); }
  }
  /**
   * A multi-client test without network delay starting its Studios: never while a window is open on the machine (its
   * Studios would start with another run's delay). @template T @param {string} machine @param {() => Promise<T>} task
   */
  async function starting(machine, task) {
    const l = lockOf(machine);
    while (l.window) await turn(machine);
    l.spawning++;
    try { await beforeStart(machine); return await task(); } finally { l.spawning--; wake(machine); }
  }

  // ------------------------------------------------------------ the machine's settings file
  /** @param {string} machine @returns {Required<LagHost>} */
  function hostOf(machine) {
    const reach = hostFor(machine);
    if (!reach.host) throw new Error(fill(PLAYTESTS_SCRIPTED_NETWORK_NO_HOST_TEXT, { machine, why: String(reach.problem?.summary ?? reach.problem ?? 'it cannot be reached') }));
    if (typeof reach.host.replicationLag !== 'function') throw new Error(fill(PLAYTESTS_SCRIPTED_NETWORK_NO_HOST_TEXT, { machine, why: "its link cannot change Studio's settings file (update the app there)" }));
    return /** @type {Required<LagHost>} */ (reach.host);
  }
  /** What the file holds; throws when it has no such setting. @param {Required<LagHost>} host @param {string} machine */
  async function read(host, machine) {
    const got = await host.replicationLag(null);
    if (!got.found || got.value === null) throw new Error(fill(PLAYTESTS_SCRIPTED_NETWORK_NO_HOST_TEXT, { machine, why: `Studio's settings file there has no ${STUDIO_HOST_REPLICATION_LAG_SETTING} (open Studio there once)` }));
    return got.value;
  }
  /** Puts the file back to value and checks it took. @param {Required<LagHost>} host @param {string} machine @param {number} value */
  async function putBack(host, machine, value) {
    await host.replicationLag(value);
    const now = await read(host, machine);
    if (!same(now, value)) throw new Error(`Studio's settings file on '${machine}' still holds ${STUDIO_HOST_REPLICATION_LAG_SETTING} ${now}, not ${value}`);
    pending.delete(machine);
    save();
  }
  /**
   * The machine's own value: what a run playing with the delay there took as it (a copy's Studio may have written the
   * delay to the file since), else what a window still owes the file, else what the file holds.
   * @param {Required<LagHost>} host @param {string} machine
   */
  async function baseline(host, machine) {
    if (loaded?.error) throw loaded.error;
    return active.get(machine)?.value ?? pending.get(machine) ?? read(host, machine);
  }

  /**
   * Before a Studio starts on machine (no window open there): while a run plays with the delay on it, or a put-back is
   * still owed there, the file is checked and put back if a copy's Studio wrote it since; a Decision. Never throws: the
   * start goes on.
   * @param {string} machine
   */
  async function beforeStart(machine) {
    const want = active.get(machine)?.value ?? pending.get(machine);
    if (want === undefined) return;
    try {
      const host = hostOf(machine);
      const found = await read(host, machine);
      if (same(found, want)) { if (pending.delete(machine)) save(); return; }
      pending.set(machine, want);
      save();
      await putBack(host, machine, want);
      activity.decide({
        constant: CONSTANT, action: 'other', machine,
        summary: `Studio's settings on '${machine}' held ${STUDIO_HOST_REPLICATION_LAG_SETTING} ${found} s (a copy playing with network delay wrote them); put back to ${want} s before a Studio starts there`,
        detail: { machine, found, putBack: want },
      });
    } catch (e) {
      activity.event({ type: 'run-playtest', machine, message: `could not check Studio's settings on '${machine}' before a Studio starts: ${errorText(e)}` });
    }
  }

  /** The copy's own Studio's delay, read back. @param {string} target @param {number} value */
  async function setInCopy(target, value) {
    const set = await luau(target, `settings().Network.${STUDIO_HOST_REPLICATION_LAG_SETTING} = ${lagLiteral(value)}\nreturn tostring(settings().Network.${STUDIO_HOST_REPLICATION_LAG_SETTING})`, 'Edit', PLAYTESTS_SCRIPTED_SEND_TIMEOUT_MS);
    const got = Number(set.text);
    if (set.isError || !Number.isFinite(got)) throw new Error(`could not set ${STUDIO_HOST_REPLICATION_LAG_SETTING} in ${target}: ${set.text.slice(0, 200)}`); // not-a-rule: characters quoted
    return got;
  }

  return {
    /**
     * Whether a copy on this machine can play with network delay: its link changes Studio's settings file there, and the
     * file has the setting. Throws PLAYTESTS_SCRIPTED_NETWORK_NO_HOST_TEXT (a machine fault: the share goes elsewhere).
     * @param {string} machine @returns {Promise<number>} what the file holds now
     */
    async ready(machine) { const host = hostOf(machine); await read(host, machine); return baseline(host, machine); },

    /**
     * Solo Play: the copy's Studio takes the delay; the machine's file keeps its value. Answers that value. Once the copy
     * may hold the delay it is tracked (beforeStart checks the file before every Studio start there) until restore, and an
     * error thrown after that carries machineValue, so the caller still restores it.
     * @param {{target: string, machine: string, lag: number, label: string}} o @returns {Promise<{machineValue: number}>}
     */
    async applySolo({ target, machine, lag, label }) {
      const host = hostOf(machine);
      return window(machine, async () => {
        const machineValue = await baseline(host, machine);
        pending.set(machine, machineValue);
        save();
        activate(machine, machineValue, target);
        try {
          const inCopy = await setInCopy(target, lag);
          // Studio may write the delay to the file a moment after it is put back (run_f095fadb): the copy still plays
          // with it, and the file is checked before every Studio start there and after the run.
          await putBack(host, machine, machineValue).catch((e) => {
            activity.event({ type: 'run-playtest', machine, studio: target, message: `${label}: ${errorText(e)} (Studio wrote it again after it was put back); it is checked before every Studio start on '${machine}' and put back after the run` });
          });
          if (!same(inCopy, lag)) throw new Error(`${target} took ${STUDIO_HOST_REPLICATION_LAG_SETTING} ${inCopy}, not ${lag}`);
        } catch (e) {
          await putBack(host, machine, machineValue).catch(() => {});
          throw Object.assign(e instanceof Error ? e : new Error(String(e)), { machineValue });
        }
        activity.event({ type: 'run-playtest', machine, studio: target, message: `${label}: ${target} plays with ${lag} s of incoming replication lag; Studio's settings on '${machine}' stay at ${machineValue} s` });
        return { machineValue };
      }, label);
    },

    /**
     * A multi-client test's start with the delay: the machine's file holds it while the test's Studios start (spawn),
     * then gets its value back. Answers spawn's answer and the file's value.
     * @template T @param {{machine: string, lag: number, label: string, copy: string}} o  copy: the test's copy
     * @param {() => Promise<T>} spawn
     * @returns {Promise<{value: T, machineValue: number}>}
     */
    async withSpawn({ machine, lag, label, copy }, spawn) {
      const host = hostOf(machine);
      return window(machine, async () => {
        const machineValue = await baseline(host, machine);
        pending.set(machine, machineValue);
        save();
        try {
          await host.replicationLag(lag);
          activate(machine, machineValue, copy);
          activity.event({ type: 'run-playtest', machine, message: `${label}: the multi-client test's Studios on '${machine}' start with ${lag} s of incoming replication lag; Studio's settings there go back to ${machineValue} s once they have joined` });
          return { value: await spawn(), machineValue };
        } finally {
          // The test's Studios hold the delay and may write it again after it is put back: checked before every Studio
          // start there and put back after the run (restore), as for solo Play.
          await putBack(host, machine, machineValue).catch((e) => {
            activity.event({ type: 'run-playtest', machine, message: `${label}: ${errorText(e)} (a Studio wrote it again after it was put back); it is checked before every Studio start on '${machine}' and put back after the run` });
          });
        }
      }, label, { starts: true });
    },

    /** A multi-client test without the delay starting its Studios (never inside another run's window). */
    starting,

    /**
     * After the run, before the copy closes: the copy's own value back (solo), then the machine's file checked and put
     * back if anything wrote it since. Answers what the check saw. When it can't (the machine dropped at the end), the
     * value is kept as still to be put back, for recover and beforeStart, and the error is thrown.
     * @param {{target: string|null, copy: string, machine: string, value: number, label: string, solo: boolean}} o  target:
     *   the copy to set back (null: it went away); copy: the copy's id
     * @returns {Promise<{copy: number|null, file: number, repaired: boolean, held?: number}>} file: what it holds now;
     *   held: what it held after the run, when that was not its value
     */
    async restore({ target, copy, machine, value, label, solo }) {
      try {
        return await restoreNow({ target, machine, value, label, solo });
      } catch (e) {
        pending.set(machine, value);
        save();
        throw e;
      } finally { deactivate(machine, copy); }
    },

    /** Studio is about to start on machine outside run_playtest's windows (the launcher's beforeLaunch). */
    beforeStart,

    /** Machines where a run plays with the delay, and their file's value. */
    active: () => Object.fromEntries([...active].map(([m, a]) => [m, a.value])),

    recover,

    /** Machines whose settings file is still to be put back. */
    pending: () => Object.fromEntries(pending),
  };

  /** @param {{target: string|null, machine: string, value: number, label: string, solo: boolean}} o */
  async function restoreNow({ target, machine, value, label, solo }) {
      const host = hostOf(machine);
      // Inside a window: setting the copy's value writes the machine's file too, which must not land while another run's
      // multi-client test starts its Studios from it.
      const seen = await window(machine, async () => {
        // What the file held through the run, read before the copy's own value goes back (that write lands there too).
        const found = await read(host, machine);
        /** @type {number|null} */
        let copy = null;
        if (solo && target) copy = await setInCopy(target, value).catch(() => null);
        const after = solo && target ? await read(host, machine) : found;
        if (!same(after, value)) {
          pending.set(machine, value);
          save();
          await putBack(host, machine, value);
        }
        return { copy, found };
      }, label);
      const { copy, found: file } = seen;
      if (same(file, value)) return { copy, file, repaired: false };
      activity.decide({
        constant: CONSTANT, action: 'other', machine, ...(target ? { studio: target } : {}),
        summary: `${label}: Studio's settings on '${machine}' held ${STUDIO_HOST_REPLICATION_LAG_SETTING} ${file} s after the run; put back to ${value} s`,
        detail: { machine, found: file, putBack: value },
      });
      return { copy, file: value, repaired: true, held: file };
  }

  /** Puts back what a stopped gateway, or a machine that dropped at a run's end, left (on start, and when machines change). Answers the machines still waiting. */
  async function recover() {
    for (const [machine, value] of [...pending]) {
      let host;
      try { host = hostOf(machine); } catch { continue; }
      try {
        await window(machine, () => putBack(host, machine, value), 'run_playtest');
        activity.decide({
          constant: CONSTANT, action: 'other', machine,
          summary: `Put Studio's ${STUDIO_HOST_REPLICATION_LAG_SETTING} on '${machine}' back to ${value} s: run_playtest's network delay there was not put back at the time (the gateway stopped, or the machine could not be reached)`,
          detail: { machine, putBack: value },
        });
      } catch { /* the machine is down or the file unreadable: tried again later */ }
    }
    return [...pending.keys()];
  }
}
