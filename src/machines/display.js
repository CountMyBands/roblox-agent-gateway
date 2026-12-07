// @ts-check
// Each Windows playtest machine's display: asleep or awake, from Windows itself (MACHINES_DISPLAY_FROM_WINDOWS), else
// from Studio's own log lines (MACHINES_DISPLAY_ASLEEP_SKIPS).
// A machine whose display is asleep takes no new test copies, and Devices shows a grey note.
//
// A sleeping display slows Studio's Play (home: about 65 Hz instead of 240-300 Hz, characters that never moved,
// screen_capture timeouts that restarted the machine). Every Studio on Windows logs "onMonitorOff" / "onMonitorOn" when
// the display changes, and the state when it starts, so the newest such line across the machine's newest logs says
// how it is now. With no Studio running nothing logs a change, so Windows' own answer comes first: each real monitor's
// power state (Win32_DesktopMonitor.Availability), read in the same scan. Studio's last line decides only when Windows
// gives neither on nor off.
//
// Fail closed (MACHINES_DISPLAY_UNREAD_TAKES_NONE): a Windows playtest machine not read yet (the gateway just started,
// its link just came back), or whose read failed or timed out, takes no new copies until a read says. A Mac's Studio
// logs no display lines, so a Mac is never held here.
import {
  MACHINES_DISPLAY_ASLEEP_NOTE, MACHINES_DISPLAY_ASLEEP_SKIPS, MACHINES_DISPLAY_AVAILABILITY_OFF, MACHINES_DISPLAY_AVAILABILITY_ON, MACHINES_DISPLAY_FROM_WINDOWS, MACHINES_DISPLAY_CHECK_EVERY_MS, MACHINES_DISPLAY_PATTERN_OFF, MACHINES_DISPLAY_PATTERN_ON,
  MACHINES_DISPLAY_RETRY_MS, MACHINES_DISPLAY_SCAN_TIMEOUT_MS, MACHINES_DISPLAY_UNREAD_NOTE, MACHINES_DISPLAY_UNREAD_TAKES_NONE,
} from '../constants/machines.js';
import { SIGN_IN_PATTERNS_LINE_TIME } from '../constants/signIn.js';

/**
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {import('./placeHost.js').PlaceHost & {scanDisplay?: () => Promise<string>}} DisplayHost
 * @typedef {{studios: number|null, last: {at: number, on: boolean}|null, monitors: {availability: number, id: string}[]}} DisplayScan
 * @typedef {'asleep'|'awake'|'unknown'|'unread'} DisplayWord  unknown: read, but neither Windows nor any Studio there said; unread: the read failed
 * @typedef {{state: DisplayWord, at: number|null, since: number, checkedAt: number, error?: string}} DisplayState
 */

const OFF = new RegExp(MACHINES_DISPLAY_PATTERN_OFF);
const ON = new RegExp(MACHINES_DISPLAY_PATTERN_ON);
const LINE_TIME = new RegExp(SIGN_IN_PATTERNS_LINE_TIME);

/**
 * A host's display scan (`STUDIOS <n>`, `MONITOR <availability> <id>` per real monitor, then `LOG <name>` and its last
 * display line per log) as the Studio count, the monitors and the newest display line across the logs.
 * @param {string} stdout @returns {DisplayScan}
 */
export function parseDisplayScan(stdout) {
  /** @type {number|null} */
  let studios = null;
  /** @type {{at: number, on: boolean}|null} */
  let last = null;
  /** @type {{availability: number, id: string}[]} */
  const monitors = [];
  for (const raw of String(stdout ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    const count = /^STUDIOS\s+(\d+)$/.exec(line);
    if (count) { studios = Number(count[1]); continue; }
    const monitor = /^MONITOR\s+(\d*)\s*(.*)$/.exec(line);
    if (monitor) { if (monitor[1]) monitors.push({ availability: Number(monitor[1]), id: monitor[2] }); continue; }
    const on = ON.test(line);
    if (!on && !OFF.test(line)) continue;
    const at = Date.parse(LINE_TIME.exec(line)?.[1] ?? '');
    if (Number.isFinite(at) && (!last || at > last.at)) last = { at, on };
  }
  return { studios, last, monitors };
}

/**
 * What Windows says (MACHINES_DISPLAY_FROM_WINDOWS): 'awake' when any real monitor is on, 'asleep' when every one is
 * off or in power save, else null (none listed, or a state that says neither).
 * @param {DisplayScan} scan @returns {'asleep'|'awake'|null}
 */
export function windowsSays(scan) {
  if (!MACHINES_DISPLAY_FROM_WINDOWS || !scan.monitors?.length) return null;
  if (scan.monitors.some((m) => MACHINES_DISPLAY_AVAILABILITY_ON.includes(m.availability))) return 'awake';
  if (scan.monitors.every((m) => MACHINES_DISPLAY_AVAILABILITY_OFF.includes(m.availability))) return 'asleep';
  return null;
}

/**
 * What a scan says: Windows' own answer first; else the newest Studio line stands, whether or not a Studio still runs.
 * unknown: neither Windows nor any Studio there said. via: who said it.
 * @param {DisplayScan} scan @returns {{state: 'asleep'|'awake'|'unknown', at: number|null, via: 'windows'|'studio'|null}}
 */
export function displayStateFrom(scan) {
  const windows = windowsSays(scan);
  if (windows) return { state: windows, at: null, via: 'windows' };
  if (!scan.last) return { state: 'unknown', at: null, via: null };
  return { state: scan.last.on ? 'awake' : 'asleep', at: scan.last.at, via: 'studio' };
}

export class Displays {
  /**
   * @param {object} o
   * @param {(machine: string) => {host: DisplayHost, label?: string}|{problem: *}} o.hostFor
   * @param {() => string[]} o.machines        playtest machines to watch now (connected ones)
   * @param {Activity} o.activity
   * @param {() => number} [o.now]
   * @param {() => void} [o.changed]           a machine was held or let go (test copy lines may move)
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
    /** @type {Map<string, Promise<DisplayState|null>>} reads on their way */
    this.checking = new Map();
    /** @type {Map<string, number>} machine → when its last read started (MACHINES_DISPLAY_RETRY_MS) */
    this.triedAt = new Map();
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

  /** Whether this machine's display is watched: a connected Windows playtest machine whose host can be read. @param {string} machine */
  applies(machine) {
    if (!MACHINES_DISPLAY_ASLEEP_SKIPS || this.stopped || !this.machines().includes(machine)) return false;
    const host = this.#host(machine);
    return Boolean(host?.scanDisplay) && host?.os === 'windows';
  }

  /** Reads one machine's display state now (one read at a time per machine). @param {string} machine @returns {Promise<DisplayState|null>} */
  check(machine) {
    const host = this.#host(machine);
    if (!host?.scanDisplay) return Promise.resolve(this.states.get(machine) ?? null);
    const running = this.checking.get(machine);
    if (running) return running;
    this.triedAt.set(machine, this.now());
    const scan = (async () => {
      /** @type {NodeJS.Timeout|undefined} */
      let timer;
      try {
        const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${Math.round(MACHINES_DISPLAY_SCAN_TIMEOUT_MS / 1000)} s`)), MACHINES_DISPLAY_SCAN_TIMEOUT_MS); }); // not-a-rule: ms to s
        const stdout = await Promise.race([/** @type {() => Promise<string>} */ (host.scanDisplay)(), late]);
        return this.#record(machine, displayStateFrom(parseDisplayScan(/** @type {string} */ (stdout))));
      } catch (e) {
        return this.#failed(machine, e instanceof Error ? e.message : String(e));
      } finally {
        clearTimeout(timer);
        this.checking.delete(machine);
      }
    })();
    this.checking.set(machine, scan);
    return scan;
  }

  /**
   * MACHINES_DISPLAY_UNREAD_TAKES_NONE: true while a watched machine's display is not read (never yet, or the last read
   * failed): it takes no new copies. A new read starts when none is on its way and the last began
   * MACHINES_DISPLAY_RETRY_MS ago. @param {string} machine
   */
  pending(machine) {
    if (!MACHINES_DISPLAY_UNREAD_TAKES_NONE || !this.applies(machine)) return false;
    const s = this.states.get(machine);
    if (s && s.state !== 'unread') return false;
    if (!this.checking.has(machine) && this.now() - (this.triedAt.get(machine) ?? 0) >= MACHINES_DISPLAY_RETRY_MS) void this.check(machine);
    return true;
  }

  /**
   * Waits for a read of a machine not read yet, at most waitMs (open_test_copy's pick, before it chooses): a machine
   * already read answers at once. @param {string} machine @param {number} waitMs @returns {Promise<void>}
   */
  async ready(machine, waitMs) {
    if (!this.pending(machine)) return;
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs); });
    await Promise.race([this.check(machine), late]).finally(() => clearTimeout(timer));
  }

  /** A read that failed or timed out: an asleep machine stays asleep, any other is unread (held). @param {string} machine @param {string} error */
  #failed(machine, error) {
    if (this.stopped) return this.states.get(machine) ?? null;
    const previous = this.states.get(machine) ?? null;
    if (previous?.state === 'asleep') return previous;
    const now = this.now();
    /** @type {DisplayState} */
    const next = { state: 'unread', at: null, since: previous?.state === 'unread' ? previous.since : now, checkedAt: now, error };
    this.states.set(machine, next);
    if (previous?.state !== 'unread') {
      this.activity.decide({
        constant: 'machines.MACHINES_DISPLAY_UNREAD_TAKES_NONE', action: 'skip', machine,
        summary: `Could not read '${machine}''s display (${error}): it takes no new test copies until a read says it is awake; trying again every ${Math.round(MACHINES_DISPLAY_RETRY_MS / 1000)} s`, // not-a-rule: ms to s
        detail: { machine, error },
      });
      if (previous) this.changed();
    }
    return next;
  }

  /** @param {string} machine @param {{state: 'asleep'|'awake'|'unknown', at: number|null, via?: 'windows'|'studio'|null}} found */
  #record(machine, found) {
    if (this.stopped) return this.states.get(machine) ?? null;
    const previous = this.states.get(machine) ?? null;
    const now = this.now();
    /** @type {DisplayState} */
    const next = { state: found.state, at: found.at, since: previous?.state === found.state ? previous.since : (found.at ?? now), checkedAt: now };
    this.states.set(machine, next);
    const was = previous?.state === 'asleep';
    const is = next.state === 'asleep';
    if (is && !was && MACHINES_DISPLAY_ASLEEP_SKIPS) {
      this.activity.decide({
        constant: 'machines.MACHINES_DISPLAY_ASLEEP_SKIPS', action: 'skip', machine,
        summary: `'${machine}''s display is asleep (${found.via === 'windows' ? 'Windows says every monitor is off' : `Studio logged it at ${new Date(found.at ?? now).toISOString()}`}): new test copies go to other machines until it wakes`,
        detail: { machine, since: new Date(found.at ?? now).toISOString(), via: found.via ?? 'studio' },
      });
      this.changed();
    } else if (was && !is) {
      this.activity.event({ type: 'machine', machine, message: `'${machine}''s display is on again${found.via === 'windows' ? ' (Windows says a monitor is on)' : ''}: it takes test copies again` });
      this.changed();
    } else if (!previous || previous.state === 'unread') {
      // Read at last: a run waiting in line while it was held looks again.
      this.changed();
    }
    return next;
  }

  /** True while the machine's display is known to be asleep (MACHINES_DISPLAY_ASLEEP_SKIPS). @param {string} machine */
  isAsleep(machine) {
    return this.applies(machine) && this.states.get(machine)?.state === 'asleep';
  }

  /** Devices' grey note while it is passed over (asleep, or its read keeps failing), or null. @param {string} machine */
  noteOf(machine) {
    if (!this.applies(machine)) return null;
    const s = this.states.get(machine);
    if (s?.state === 'asleep') return { ...MACHINES_DISPLAY_ASLEEP_NOTE, since: new Date(s.since).toISOString() };
    if (s?.state === 'unread' && MACHINES_DISPLAY_UNREAD_TAKES_NONE) return { ...MACHINES_DISPLAY_UNREAD_NOTE, since: new Date(s.since).toISOString() };
    return null;
  }

  /** One round of reads; a machine no longer watched drops its state (it is read afresh when it is back). */
  async tick() {
    if (this.stopped) return;
    const watched = this.machines();
    for (const m of [...this.states.keys()]) {
      if (watched.includes(m)) continue;
      this.states.delete(m);
      this.triedAt.delete(m);
    }
    await Promise.all(watched.filter((m) => this.applies(m)).map((m) => this.check(m)));
  }

  start() {
    if (!this.timers || this.stopped || this.interval) return;
    this.interval = setInterval(() => { void this.tick(); }, MACHINES_DISPLAY_CHECK_EVERY_MS);
    this.interval.unref?.();
    // At once too: nothing waits a whole interval for its first read.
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
