// @ts-check
// How busy each machine is, for Devices and list_devices: read every HEALTH_STATUS_CHECK_EVERY_MS, the hub's own here and
// each paired machine's through its app (load.read, machines/load.js), and whether it is overloaded: its processor or
// memory past its health.overload.* setting for the whole of health.overload.seconds, until the first reading below it.
// It says so (HEALTH_STATUS_OVERLOADED), and whether someone uses it: its mouse or keyboard was used
// within health.inUse.minutes, or its graphics card is past health.inUse.gpuPercent (a game, a playtest, a render). A
// Blender job goes to a machine that is neither first (features/blender/pick.js).
// A test copy goes to an overloaded one last of the machines playtests.order has in the same place (router.overloaded).
// No playtest or job is held back for it.
import { createLoadMeter } from '../../machines/load.js';
import { HEALTH_LOAD_STALE_MS, HEALTH_SNAPSHOT_LOADS, HEALTH_STATUS_CHECK_EVERY_MS } from '../../constants/health.js';

/** The device-link method an app answers with its load (one from before this has none, so it shows no load). */
export const LOAD_METHOD = 'load.read';
const SECOND = 1000;
const MINUTE_SECONDS = 60;

/**
 * @typedef {import('../../machines/load.js').Load} Load
 * @typedef {{over: boolean, turnedAt: number|null, since: number|null}} Gauge
 *   over: past its setting, as last settled; turnedAt: since when its readings are past it, while not over yet; since: when it went over
 * @typedef {{load: Load, at: number, cpu: Gauge, memory: Gauge}} Reading
 * @typedef {{cpuPercent: number|null, memoryPercent: number|null, freeBytes: number|null, gpuPercent: number|null, at: string, overloaded: {since: string, what: string}|null, inUse: string|null}} Shown  freeBytes: null too from an app that does not say it yet; inUse: by whom or what, or null
 */

/** @returns {Gauge} */
export const gauge = () => ({ over: false, turnedAt: null, since: null });

/**
 * One reading into a gauge: it is over once every reading was past for holdMs, and fine again at the first that is not
 * (the user: "the warning should just go away").
 * @param {Gauge} g @param {boolean} past @param {number} at @param {number} holdMs
 */
export function settle(g, past, at, holdMs) {
  if (!past) { Object.assign(g, gauge()); return; }
  if (g.over) return;
  g.turnedAt ??= at;
  if (at - g.turnedAt < holdMs) return;
  Object.assign(g, { over: true, since: g.turnedAt, turnedAt: null });
}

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
  /** @type {Map<string, {at: string, cpuPercent: number|null, memoryPercent: number|null}[]>} each machine's last readings, oldest first */
  const recent = new Map();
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
    if (load.cpuPercent !== null) settle(r.cpu, load.cpuPercent >= Number(rules.get('health.overload.cpuPercent', { machine })), at, holdMs);
    if (load.memoryPercent !== null) settle(r.memory, load.memoryCritical || load.memoryPercent >= Number(rules.get('health.overload.memoryPercent', { machine })), at, holdMs);
    readings.set(machine, r);
    recent.set(machine, [...(recent.get(machine) ?? []), { at: new Date(at).toISOString(), cpuPercent: load.cpuPercent, memoryPercent: load.memoryPercent }].slice(-HEALTH_SNAPSHOT_LOADS));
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
    /** How busy a machine was lately, oldest first, for the Studio link log (machines/linkLog.js). @param {string} machine */
    recentOf: (machine) => recent.get(machine) ?? [],
    /** A machine's load as last read, or null when it has said nothing lately. @param {string} machine @returns {Shown|null} */
    loadOf(machine) {
      const r = readings.get(machine);
      if (!r || now() - r.at > HEALTH_LOAD_STALE_MS) return null;
      const { cpuPercent, memoryPercent, freeBytes = null, gpuPercent = null, idleSeconds = null } = r.load;
      const inUse = [
        idleSeconds !== null && idleSeconds < Number(rules.get('health.inUse.minutes', { machine })) * MINUTE_SECONDS && 'someone is using it',
        gpuPercent !== null && gpuPercent >= Number(rules.get('health.inUse.gpuPercent', { machine })) && `graphics card ${gpuPercent}%`,
      ].filter(Boolean).join(', ') || null;
      const full = [r.cpu.over && `processor ${cpuPercent}%`, r.memory.over && `memory ${memoryPercent}%`].filter(Boolean);
      const since = Math.min(...[r.cpu, r.memory].filter((g) => g.over).map((g) => g.since ?? r.at));
      return { cpuPercent, memoryPercent, freeBytes, gpuPercent, inUse, at: new Date(r.at).toISOString(), overloaded: full.length ? { since: new Date(since).toISOString(), what: full.join(', ') } : null };
    },
    /** Memory free on a machine (bytes), or null when it has not said lately. @param {string} machine */
    freeMemoryOf(machine) {
      const load = this.loadOf(machine) ? readings.get(machine)?.load : null;
      return load?.memoryBytes && load.memoryPercent !== null ? Math.round(load.memoryBytes * (100 - load.memoryPercent) / 100) : null; // not-a-rule: percent
    },
    /** Whether somebody is at a machine, or might be: it has not said lately. @param {string} machine */
    personAt(machine) {
      const idle = this.loadOf(machine) ? readings.get(machine)?.load.idleSeconds ?? null : null;
      return idle === null || idle < Number(rules.get('health.inUse.minutes', { machine })) * MINUTE_SECONDS;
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
