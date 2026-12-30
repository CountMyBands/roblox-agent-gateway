// @ts-check
// How busy each machine is, for Devices and list_devices: read every HEALTH_STATUS_CHECK_EVERY_MS, the hub's own here and
// each paired machine's through its app (load.read, machines/load.js), and whether it is overloaded: its processor or
// memory past its health.overload.* setting for the whole of health.overload.seconds, until it has been below for as long.
// It only says so (HEALTH_STATUS_OVERLOADED): no pick, launch or job reads it.
import { createLoadMeter } from '../../machines/load.js';
import { HEALTH_LOAD_STALE_MS, HEALTH_STATUS_CHECK_EVERY_MS } from '../../constants/health.js';

/** The device-link method an app answers with its load (one from before this has none, so it shows no load). */
export const LOAD_METHOD = 'load.read';
const SECOND = 1000;

/**
 * @typedef {import('../../machines/load.js').Load} Load
 * @typedef {{over: boolean, turnedAt: number|null, since: number|null, peak: number|null}} Gauge
 *   over: past its setting, as last settled; turnedAt: since when its readings say the opposite; since: when it went over;
 *   peak: its highest reading past the setting since it began to fill
 * @typedef {{load: Load, at: number, cpu: Gauge, memory: Gauge}} Reading
 * @typedef {{cpuPercent: number|null, memoryPercent: number|null, at: string, overloaded: {since: string, what: string}|null}} Shown
 */

/** @returns {Gauge} */
export const gauge = () => ({ over: false, turnedAt: null, since: null, peak: null });

/**
 * One reading into a gauge: it turns over (or back) once every reading has said so for holdMs.
 * @param {Gauge} g @param {boolean} past @param {number} at @param {number} holdMs
 */
export function settle(g, past, at, holdMs) {
  if (past === g.over) { g.turnedAt = null; return; }
  g.turnedAt ??= at;
  if (at - g.turnedAt < holdMs) return;
  g.over = past;
  g.since = past ? g.turnedAt : null;
  g.turnedAt = null;
}

/**
 * What fills a machine, in words: its reading now, or while that is back under its setting (over still, until it has been
 * for the whole time) the highest it was: "memory 33%" beside "Overloaded" read as a mistake.
 * @param {string} name @param {Gauge} g @param {number|null} percent
 */
const says = (name, g, percent) => (g.turnedAt === null || g.peak === null ? `${name} ${percent}%` : `${name} hit ${g.peak}%`);

/**
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, router: *, now?: () => number,
 *   deps: {devices: Pick<import('../../machines/deviceLink.js').DeviceLink, 'call'|'offers'>, meter?: import('../../machines/load.js').LoadMeter},
 * }} ctx  deps.meter: the hub's own reading (tests pass a fake)
 */
export function createFeature({ rules, router, now = Date.now, deps }) {
  const meter = deps.meter ?? createLoadMeter();
  /** @type {Map<string, Reading>} */
  const readings = new Map();
  /** @type {Set<string>} machines asked and not answered yet: an overloaded one is slow, and is not asked twice at once */
  const asking = new Set();
  /** @type {NodeJS.Timeout|null} */
  let timer = null;

  /** @param {string} machine @param {Load} load */
  function note(machine, load) {
    const at = now();
    const was = readings.get(machine);
    // Back after a silence: what it said before does not count toward "for this long".
    const fresh = was && at - was.at <= HEALTH_LOAD_STALE_MS ? was : null;
    const r = { load, at, cpu: fresh?.cpu ?? gauge(), memory: fresh?.memory ?? gauge() };
    const holdMs = Number(rules.get('health.overload.seconds', { machine })) * SECOND;
    const read = (/** @type {Gauge} */ g, /** @type {number} */ percent, /** @type {boolean} */ past) => {
      settle(g, past, at, holdMs);
      if (past) g.peak = Math.max(g.peak ?? 0, percent);
      else if (!g.over) g.peak = null;
    };
    if (load.cpuPercent !== null) read(r.cpu, load.cpuPercent, load.cpuPercent >= Number(rules.get('health.overload.cpuPercent', { machine })));
    if (load.memoryPercent !== null) read(r.memory, load.memoryPercent, load.memoryCritical || load.memoryPercent >= Number(rules.get('health.overload.memoryPercent', { machine })));
    readings.set(machine, r);
  }

  /** @param {{id: string, remote?: boolean}} b */
  async function readOne(b) {
    if (asking.has(b.id) || (b.remote && !deps.devices.offers(b.id, LOAD_METHOD).ok)) return;
    asking.add(b.id);
    try {
      note(b.id, b.remote ? await deps.devices.call(b.id, LOAD_METHOD, {}, { quiet: true }) : await meter.read());
    } catch { /* not connected, or too busy to answer: its last reading goes stale */ } finally { asking.delete(b.id); }
  }

  /** Reads every machine once. */
  const readAll = () => Promise.all(router.enabled().map(readOne));

  return {
    name: 'deviceLoad',
    tools: [],
    readAll,
    /** A machine's load as last read, or null when it has said nothing lately. @param {string} machine @returns {Shown|null} */
    loadOf(machine) {
      const r = readings.get(machine);
      if (!r || now() - r.at > HEALTH_LOAD_STALE_MS) return null;
      const { cpuPercent, memoryPercent } = r.load;
      const full = [r.cpu.over && says('processor', r.cpu, cpuPercent), r.memory.over && says('memory', r.memory, memoryPercent)].filter(Boolean);
      const since = Math.min(...[r.cpu, r.memory].filter((g) => g.over).map((g) => g.since ?? r.at));
      return { cpuPercent, memoryPercent, at: new Date(r.at).toISOString(), overloaded: full.length ? { since: new Date(since).toISOString(), what: full.join(', ') } : null };
    },
    start() {
      if (timer) return;
      void readAll();
      timer = setInterval(() => { void readAll(); }, HEALTH_STATUS_CHECK_EVERY_MS);
      timer.unref?.();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

/** @typedef {ReturnType<typeof createFeature>} DeviceLoad */
