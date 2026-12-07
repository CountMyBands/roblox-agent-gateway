// @ts-check
// Each playtest machine's display: asleep or awake, from Studio's own log lines (MACHINES_DISPLAY_ASLEEP_SKIPS). A
// machine whose display is asleep takes no new test copies, and Devices shows a grey note.
//
// A sleeping display slows Studio's Play (home: about 65 Hz instead of 240-300 Hz, characters that never moved,
// screen_capture timeouts that restarted the machine). Every Studio logs "onMonitorOff" / "onMonitorOn" when the
// display changes, and the state when it starts, so the newest such line across the machine's newest logs says how it
// is now. While no Studio runs there nothing logs a change, so an "off" counts only for MACHINES_DISPLAY_OFF_HOLDS_MS
// after it: a machine is never passed over for good because nothing saw it wake.
import {
  MACHINES_DISPLAY_ASLEEP_NOTE, MACHINES_DISPLAY_ASLEEP_SKIPS, MACHINES_DISPLAY_CHECK_EVERY_MS, MACHINES_DISPLAY_FIRST_SCAN_WAIT_MS, MACHINES_DISPLAY_OFF_HOLDS_MS,
  MACHINES_DISPLAY_PATTERN_OFF, MACHINES_DISPLAY_PATTERN_ON,
} from '../constants/machines.js';
import { SIGN_IN_PATTERNS_LINE_TIME } from '../constants/signIn.js';

/**
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {import('./placeHost.js').PlaceHost & {scanDisplay?: () => Promise<string>}} DisplayHost
 * @typedef {{studios: number|null, last: {at: number, on: boolean}|null}} DisplayScan
 * @typedef {{state: 'asleep'|'awake'|'unknown', at: number|null, since: number, checkedAt: number}} DisplayState
 */

const OFF = new RegExp(MACHINES_DISPLAY_PATTERN_OFF);
const ON = new RegExp(MACHINES_DISPLAY_PATTERN_ON);
const LINE_TIME = new RegExp(SIGN_IN_PATTERNS_LINE_TIME);

/**
 * A host's display scan (`STUDIOS <n>`, then `LOG <name>` and its last display line per log) as the Studio count and
 * the newest display line across the logs.
 * @param {string} stdout @returns {DisplayScan}
 */
export function parseDisplayScan(stdout) {
  /** @type {number|null} */
  let studios = null;
  /** @type {{at: number, on: boolean}|null} */
  let last = null;
  for (const raw of String(stdout ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    const count = /^STUDIOS\s+(\d+)$/.exec(line);
    if (count) { studios = Number(count[1]); continue; }
    const on = ON.test(line);
    if (!on && !OFF.test(line)) continue;
    const at = Date.parse(LINE_TIME.exec(line)?.[1] ?? '');
    if (Number.isFinite(at) && (!last || at > last.at)) last = { at, on };
  }
  return { studios, last };
}

/**
 * What a scan says now: the newest line, an "off" only while a Studio runs or for MACHINES_DISPLAY_OFF_HOLDS_MS after it.
 * @param {DisplayScan} scan @param {number} now @returns {{state: 'asleep'|'awake'|'unknown', at: number|null}}
 */
export function displayStateFrom(scan, now) {
  if (!scan.last) return { state: 'unknown', at: null };
  if (scan.last.on) return { state: 'awake', at: scan.last.at };
  const running = (scan.studios ?? 0) > 0;
  if (!running && now - scan.last.at > MACHINES_DISPLAY_OFF_HOLDS_MS) return { state: 'unknown', at: scan.last.at };
  return { state: 'asleep', at: scan.last.at };
}

export class Displays {
  /**
   * @param {object} o
   * @param {(machine: string) => {host: DisplayHost, label?: string}|{problem: *}} o.hostFor
   * @param {() => string[]} o.machines        playtest machines to watch now (connected ones)
   * @param {Activity} o.activity
   * @param {() => number} [o.now]
   * @param {() => void} [o.changed]           a machine fell asleep or woke (test copy lines may move)
   * @param {boolean} [o.timers]               false: tests call tick() themselves
   */
  constructor({ hostFor, machines, activity, now = Date.now, changed = () => {}, timers = true }) {
    this.hostFor = hostFor;
    this.machines = machines;
    this.activity = activity;
    this.now = now;
    this.changed = changed;
    this.timers = timers;
    /** @type {Map<string, DisplayState>} */
    this.states = new Map();
    /** @type {Map<string, Promise<DisplayState|null>>} scans on their way */
    this.checking = new Map();
    /** @type {Map<string, number>} machine → when it was first asked about with no scan yet (MACHINES_DISPLAY_FIRST_SCAN_WAIT_MS) */
    this.firstAsked = new Map();
    /** @type {NodeJS.Timeout|null} */
    this.interval = null;
    this.stopped = false;
  }

  /** @param {string} machine @returns {DisplayHost|null} */
  #host(machine) {
    try {
      const reach = this.hostFor(machine);
      return reach && 'host' in reach ? reach.host : null;
    } catch {
      return null;
    }
  }

  /** Reads one machine's display state now. @param {string} machine @returns {Promise<DisplayState|null>} */
  check(machine) {
    const host = this.#host(machine);
    if (!host?.scanDisplay) return Promise.resolve(this.states.get(machine) ?? null);
    const running = this.checking.get(machine);
    if (running) return running;
    const scan = (async () => {
      try {
        const found = displayStateFrom(parseDisplayScan(await /** @type {() => Promise<string>} */ (host.scanDisplay)()), this.now());
        return this.#record(machine, found);
      } catch {
        return this.states.get(machine) ?? null;
      } finally {
        this.checking.delete(machine);
      }
    })();
    this.checking.set(machine, scan);
    return scan;
  }

  /**
   * MACHINES_DISPLAY_FIRST_SCAN_WAIT_MS: a playtest machine not scanned yet (the gateway just started, or its link just
   * came back) whose host can be scanned; its first scan is started. True for at most that long after it is first asked.
   * @param {string} machine
   */
  pending(machine) {
    if (!MACHINES_DISPLAY_ASLEEP_SKIPS || this.stopped || this.states.has(machine)) return false;
    if (!this.machines().includes(machine) || !this.#host(machine)?.scanDisplay) return false;
    const t = this.now();
    if (!this.firstAsked.has(machine)) this.firstAsked.set(machine, t);
    if (t - /** @type {number} */ (this.firstAsked.get(machine)) >= MACHINES_DISPLAY_FIRST_SCAN_WAIT_MS) return false;
    void this.check(machine);
    return true;
  }

  /**
   * Waits for the machine's first scan, at most waitMs (open_test_copy's pick, before it chooses): a machine already
   * scanned answers at once. @param {string} machine @param {number} waitMs @returns {Promise<void>}
   */
  async ready(machine, waitMs) {
    if (this.states.has(machine) || !this.pending(machine)) return;
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs); });
    await Promise.race([this.check(machine), late]).finally(() => clearTimeout(timer));
  }

  /** @param {string} machine @param {{state: 'asleep'|'awake'|'unknown', at: number|null}} found */
  #record(machine, found) {
    if (this.stopped) return this.states.get(machine) ?? null;
    const previous = this.states.get(machine) ?? null;
    const now = this.now();
    /** @type {DisplayState} */
    const next = { state: found.state, at: found.at, since: previous?.state === found.state ? previous.since : (found.at ?? now), checkedAt: now };
    this.states.set(machine, next);
    this.firstAsked.delete(machine);
    const was = previous?.state === 'asleep';
    const is = next.state === 'asleep';
    if (is && !was && MACHINES_DISPLAY_ASLEEP_SKIPS) {
      this.activity.decide({
        constant: 'machines.MACHINES_DISPLAY_ASLEEP_SKIPS', action: 'skip', machine,
        summary: `'${machine}''s display is asleep (Studio logged it at ${new Date(found.at ?? now).toISOString()}): new test copies go to other machines until it wakes`,
        detail: { machine, since: new Date(found.at ?? now).toISOString() },
      });
      this.changed();
    } else if (was && !is) {
      this.activity.event({ type: 'machine', machine, message: next.state === 'awake' ? `'${machine}''s display is on again: it takes test copies again` : `'${machine}''s display state is unknown now (no Studio runs there to see it): it takes test copies again` });
      this.changed();
    } else if (!previous) {
      // Its first scan: a run waiting in line while it was pending looks again.
      this.changed();
    }
    return next;
  }

  /** True while the machine's display is known to be asleep (MACHINES_DISPLAY_ASLEEP_SKIPS). @param {string} machine */
  isAsleep(machine) {
    return MACHINES_DISPLAY_ASLEEP_SKIPS && this.states.get(machine)?.state === 'asleep';
  }

  /** Devices' grey note while it is passed over, or null. @param {string} machine */
  noteOf(machine) {
    if (!this.isAsleep(machine)) return null;
    const s = /** @type {DisplayState} */ (this.states.get(machine));
    return { ...MACHINES_DISPLAY_ASLEEP_NOTE, since: new Date(s.since).toISOString() };
  }

  /** One round of display checks; a machine no longer watched drops its state. */
  async tick() {
    if (this.stopped) return;
    const watched = this.machines();
    for (const m of [...this.states.keys()]) {
      if (watched.includes(m)) continue;
      const wasAsleep = this.isAsleep(m);
      this.states.delete(m);
      this.firstAsked.delete(m);
      if (wasAsleep) this.changed();
    }
    await Promise.all(watched.map((m) => this.check(m)));
  }

  start() {
    if (!this.timers || this.stopped || this.interval) return;
    this.interval = setInterval(() => { void this.tick(); }, MACHINES_DISPLAY_CHECK_EVERY_MS);
    this.interval.unref?.();
    // At once too: a restart must not hand out copies on a sleeping display for the first interval.
    void this.tick();
  }

  stop() {
    this.stopped = true;
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
  }

  /** Per machine, for gateway_status: {display, since}. */
  summary() {
    const out = /** @type {Record<string, {display: string, since: string}>} */ ({});
    for (const [m, s] of this.states) out[m] = { display: s.state, since: new Date(s.since).toISOString() };
    return out;
  }
}
