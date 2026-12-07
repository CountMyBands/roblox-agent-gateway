// @ts-check
// Each playtest machine's display: asleep or awake, from Studio's own log lines (MACHINES_DISPLAY_ASLEEP_SKIPS), and
// kept on while test copies are open there (MACHINES_DISPLAY_KEEP_AWAKE, rule machines.keepDisplayAwake).
//
// A sleeping display slows Studio's Play (home, 2026-12-07: about 65 Hz instead of 240-300 Hz, characters that never
// moved, screen_capture timeouts that restarted the machine). Every Studio logs "onMonitorOff" / "onMonitorOn" when
// the display changes, and the state when it starts, so the newest such line across the machine's newest logs says
// how it is now. While no Studio runs there nothing logs a change, so an "off" counts only for
// MACHINES_DISPLAY_OFF_HOLDS_MS after it: a machine is never passed over for good because nothing saw it wake.
//
// Keeping it on is a held command on that machine (the host's holdDisplay), started when its first test copy opens
// and ended when its last one closes. A display request does not wake a display that is already asleep (home,
// 2026-12-07), so it is held from the first copy on.
import {
  MACHINES_DISPLAY_ASLEEP_NOTE, MACHINES_DISPLAY_ASLEEP_SKIPS, MACHINES_DISPLAY_CHECK_EVERY_MS, MACHINES_DISPLAY_KEEP_AWAKE,
  MACHINES_DISPLAY_KEEP_AWAKE_CHECK_MS, MACHINES_DISPLAY_KEEP_AWAKE_RETRY_MS, MACHINES_DISPLAY_OFF_HOLDS_MS,
  MACHINES_DISPLAY_PATTERN_OFF, MACHINES_DISPLAY_PATTERN_ON,
} from '../constants/machines.js';
import { SIGN_IN_PATTERNS_LINE_TIME } from '../constants/signIn.js';

/**
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {import('../rules/registry.js').Registry} Registry
 * @typedef {import('./placeHost.js').PlaceHost & {scanDisplay?: () => Promise<string>, holdDisplay?: (signal: AbortSignal) => Promise<{ok: boolean, error: string|null}>}} DisplayHost
 * @typedef {{studios: number|null, last: {at: number, on: boolean}|null}} DisplayScan
 * @typedef {{state: 'asleep'|'awake'|'unknown', at: number|null, since: number, checkedAt: number}} DisplayState
 * @typedef {{controller: AbortController, since: number, done: Promise<void>}} Hold
 */

const OFF = new RegExp(MACHINES_DISPLAY_PATTERN_OFF);
const ON = new RegExp(MACHINES_DISPLAY_PATTERN_ON);
const LINE_TIME = new RegExp(SIGN_IN_PATTERNS_LINE_TIME);
const MINUTE = 60_000; // not-a-rule: ms per minute, for wording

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
   * @param {(machine: string) => boolean} o.copiesOpen  test copies are open or opening there
   * @param {Registry} o.rules
   * @param {Activity} o.activity
   * @param {() => number} [o.now]
   * @param {() => void} [o.changed]           a machine fell asleep or woke (test copy lines may move)
   * @param {boolean} [o.timers]               false: tests call tick() and keepAwake() themselves
   */
  constructor({ hostFor, machines, copiesOpen, rules, activity, now = Date.now, changed = () => {}, timers = true }) {
    this.hostFor = hostFor;
    this.machines = machines;
    this.copiesOpen = copiesOpen;
    this.rules = rules;
    this.activity = activity;
    this.now = now;
    this.changed = changed;
    this.timers = timers;
    /** @type {Map<string, DisplayState>} */
    this.states = new Map();
    /** @type {Map<string, Hold>} */
    this.holds = new Map();
    /** @type {Map<string, number>} machine → no new hold before this time (MACHINES_DISPLAY_KEEP_AWAKE_RETRY_MS) */
    this.retryAt = new Map();
    /** @type {Set<string>} */
    this.checking = new Set();
    /** @type {NodeJS.Timeout[]} */
    this.intervals = [];
    this.stopped = false;
  }

  /** @param {string} machine @returns {DisplayHost|null} */
  #host(machine) {
    const reach = this.hostFor(machine);
    return 'host' in reach ? reach.host : null;
  }

  /** Whether the gateway keeps this machine's display on while copies are open (rule machines.keepDisplayAwake). @param {string} machine */
  keepsAwake(machine) {
    if (!MACHINES_DISPLAY_KEEP_AWAKE) return false;
    const host = this.#host(machine);
    if (!host?.holdDisplay) return false;
    const value = this.rules.get('machines.keepDisplayAwake', { machine });
    return value === 'on' || (value === 'auto' && host.os === 'windows');
  }

  /** Reads one machine's display state now. @param {string} machine @returns {Promise<DisplayState|null>} */
  async check(machine) {
    const host = this.#host(machine);
    if (!host?.scanDisplay || this.checking.has(machine)) return this.states.get(machine) ?? null;
    this.checking.add(machine);
    try {
      const found = displayStateFrom(parseDisplayScan(await host.scanDisplay()), this.now());
      return this.#record(machine, found);
    } catch {
      return this.states.get(machine) ?? null;
    } finally {
      this.checking.delete(machine);
    }
  }

  /** @param {string} machine @param {{state: 'asleep'|'awake'|'unknown', at: number|null}} found */
  #record(machine, found) {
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
        summary: `'${machine}''s display is asleep (Studio logged it at ${new Date(found.at ?? now).toISOString()}): new test copies go to other machines until it wakes`,
        detail: { machine, since: new Date(found.at ?? now).toISOString() },
      });
      this.changed();
    } else if (was && !is) {
      this.activity.event({ type: 'machine', machine, message: next.state === 'awake' ? `'${machine}''s display is on again: it takes test copies again` : `'${machine}''s display state is unknown now (no Studio runs there to see it): it takes test copies again` });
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

  /** One round of display checks. */
  async tick() {
    if (this.stopped) return;
    await Promise.all(this.machines().map((m) => this.check(m)));
  }

  /** Starts or ends each machine's hold to match whether test copies are open there (MACHINES_DISPLAY_KEEP_AWAKE). */
  keepAwake() {
    if (this.stopped) return;
    const watched = new Set(this.machines());
    for (const machine of watched) {
      const wanted = this.copiesOpen(machine) && this.keepsAwake(machine);
      if (wanted && !this.holds.has(machine) && this.now() >= (this.retryAt.get(machine) ?? 0)) this.#hold(machine);
      if (!wanted && this.holds.has(machine)) this.#release(machine, 'its last test copy closed');
    }
    for (const machine of [...this.holds.keys()]) if (!watched.has(machine)) this.#release(machine, 'it is no longer a connected playtest machine');
  }

  /** @param {string} machine */
  #hold(machine) {
    const host = this.#host(machine);
    if (!host?.holdDisplay) return;
    const controller = new AbortController();
    const since = this.now();
    this.activity.decide({ constant: 'machines.MACHINES_DISPLAY_KEEP_AWAKE', action: 'other', machine, summary: `Keeping '${machine}''s display on while its test copies are open`, detail: { machine } });
    const done = host.holdDisplay(controller.signal).then((r) => r, (e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) })).then((r) => {
      if (this.holds.get(machine)?.controller === controller) this.holds.delete(machine);
      if (controller.signal.aborted && r.ok) return;
      // It ended by itself, or the machine refused it: wait before asking again.
      this.retryAt.set(machine, this.now() + MACHINES_DISPLAY_KEEP_AWAKE_RETRY_MS);
      this.activity.decide({
        constant: 'machines.MACHINES_DISPLAY_KEEP_AWAKE', action: 'skip', machine,
        summary: r.ok ? `Keeping '${machine}''s display on stopped by itself; trying again in ${Math.round(MACHINES_DISPLAY_KEEP_AWAKE_RETRY_MS / MINUTE)} min if copies are still open`
          : `Could not keep '${machine}''s display on: ${r.error}. Trying again in ${Math.round(MACHINES_DISPLAY_KEEP_AWAKE_RETRY_MS / MINUTE)} min if copies are still open`,
        detail: { machine, error: r.error ?? null },
      });
    });
    this.holds.set(machine, { controller, since, done });
  }

  /** @param {string} machine @param {string} why */
  #release(machine, why) {
    const hold = this.holds.get(machine);
    if (!hold) return;
    this.holds.delete(machine);
    hold.controller.abort();
    this.activity.event({ type: 'machine', machine, message: `'${machine}''s display may sleep again: ${why}` });
  }

  /** True while the gateway holds this machine's display on. @param {string} machine */
  holding(machine) { return this.holds.has(machine); }

  start() {
    if (!this.timers || this.stopped || this.intervals.length) return;
    const every = (/** @type {() => *} */ f, /** @type {number} */ ms) => { const t = setInterval(() => { void f(); }, ms); t.unref?.(); this.intervals.push(t); };
    every(() => this.tick(), MACHINES_DISPLAY_CHECK_EVERY_MS);
    every(() => this.keepAwake(), MACHINES_DISPLAY_KEEP_AWAKE_CHECK_MS);
  }

  /** Stops the timers and lets every held display sleep again. @returns {Promise<void>} */
  async stop() {
    this.stopped = true;
    for (const t of this.intervals) clearInterval(t);
    this.intervals = [];
    const holds = [...this.holds.values()];
    this.holds.clear();
    for (const h of holds) h.controller.abort();
    await Promise.all(holds.map((h) => h.done));
  }

  /** Per machine, for gateway_status: {display, since, keptOn}. */
  summary() {
    const out = /** @type {Record<string, {display: string, since: string|null, keptOn: boolean}>} */ ({});
    for (const m of new Set([...this.states.keys(), ...this.holds.keys()])) {
      const s = this.states.get(m);
      out[m] = { display: s?.state ?? 'unknown', since: s ? new Date(s.since).toISOString() : null, keptOn: this.holds.has(m) };
    }
    return out;
  }
}
