// @ts-check
// Keeping every machine's Studio plugin current (ROJO_GATEWAY_PLUGIN_AUTO_UPDATE,
// The user 2026-12-04 Q14 b). The plugin reports its version and build id on every
// report (pluginApi.js); one older than this gateway's is out of date:
//
//   install   the first out-of-date report from a machine starts the install
//             there; so does a connected machine that has no copy of this
//             build at all (no install record, no report of it: after the
//             cut-over every machine still has Rojo Multiplex, which never
//             reports). Both go through installPlugin (this PC, a Mac or Windows machine
//             over SSH, a machine paired by code). At most once per machine and
//             build, kept in ROJO_GATEWAY_PLUGIN_UPDATES_FILE across restarts,
//             so an install Studio never loads can't loop. Not while the
//             gateway only watches (router.mode). Each install is a Decision.
//   swap      a plugin with the loader (it reports swap: <loader version>)
//             is told swap: <build> and swaps the new code in by itself, no
//             restart (ROJO_GATEWAY_PLUGIN_SWAP, plugin/src/Loader.lua); a
//             swap that failed (swapFailed: the build it could not load) is
//             tagged as below.
//   reload    Studio reloads a plugin whose file changed when its "Reload
//             plugins on file changed" setting is on: a window that reports
//             the new build within ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS
//             needs nothing more.
//   restart   a window still on the old build after that (or, after a first
//             install, a window open since before it that never reported the
//             new build: it runs no plugin or an older one) is never restarted
//             by the gateway (the user, 2026-12-08): it shows
//             ROJO_GATEWAY_PLUGIN_RESTART_TEXT, in its plugin's footer and on
//             Devices, until the person restarts it.
import fs from 'node:fs';
import path from 'node:path';
import {
  ROJO_GATEWAY_PLUGIN_AUTO_UPDATE, ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS, ROJO_GATEWAY_PLUGIN_RESTART_TEXT,
  ROJO_GATEWAY_PLUGIN_SWAP, ROJO_GATEWAY_PLUGIN_UPDATES_FILE, ROJO_GATEWAY_PLUGIN_VERSION,
} from '../../constants/rojo.js';
import { writeFileAtomic } from '../../core/files.js';
import { errorText } from '../../core/text.js';

const SECOND = 1000;
const SCHEMA_VERSION = 1; // not-a-rule: this file's own format

/**
 * @typedef {{build: string|null, version: number, at: number, ok: boolean, error?: string}} MachineRecord  the last install there
 * @typedef {{machine: string, build: string, version: number, lastSeen: number, swapping?: boolean}} OldWindow
 *   a window last seen on an older plugin; swapping: it was told to swap the new code in
 */

/**
 * @param {{
 *   activity: import('../../core/activity.js').Activity, router: *, dataDir: string, now: () => number,
 *   currentBuild: () => string|null,
 *   install: (machine: string) => Promise<{error: string}|{installed: string}>,
 *   isListed?: (fullId: string) => boolean,
 *   windows?: () => {target_studio_id: string, machine: string, listedSince?: string}[],
 *   installMissing?: boolean,
 * }} o  windows: every listed Studio (sync.snapshot); installMissing: install on connected machines with no copy (default true)
 */
export function createPluginUpdates(o) {
  const { activity, router, dataDir, now, currentBuild, install } = o;
  const isListed = o.isListed ?? (() => true);
  const listedWindows = o.windows ?? (() => []);
  const installMissing = o.installMissing !== false;
  const file = path.join(dataDir, ROJO_GATEWAY_PLUGIN_UPDATES_FILE);

  /** @type {Map<string, MachineRecord>} */
  const machines = new Map();
  /** @type {Map<string, Promise<void>>} installs running, per machine */
  const installing = new Map();
  /** @type {Map<string, OldWindow>} */
  const windows = new Map();
  /** Windows that reported the current build. @type {Set<string>} */
  const fresh = new Set();
  /** When this module first saw each listed window (when the studios list gives no listedSince). @type {Map<string, number>} */
  const firstSeen = new Map();
  /** @type {Set<Promise<*>>} */
  const running = new Set();
  let ticking = false;

  load();

  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw?.schemaVersion !== SCHEMA_VERSION || !raw.machines || typeof raw.machines !== 'object') return;
      for (const [machine, r] of Object.entries(raw.machines)) {
        if (r && typeof r === 'object') machines.set(machine, { build: typeof r.build === 'string' ? r.build : null, version: Number(r.version) || 0, at: Number(r.at) || 0, ok: r.ok === true, ...(r.error ? { error: String(r.error) } : {}) });
      }
    } catch { /* none yet, or unreadable: one more install per machine at worst */ }
  }

  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const text = `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, machines: Object.fromEntries(machines) }, null, 2)}\n`;
      writeFileAtomic(file, text);
    } catch (e) {
      activity.event({ type: 'rojo', message: `could not save ${ROJO_GATEWAY_PLUGIN_UPDATES_FILE}: ${e instanceof Error ? e.message : e}` });
    }
  }

  /** @param {Promise<*>} p */
  const track = (p) => { running.add(p); void p.finally(() => running.delete(p)); return p; };
  const full = () => (router?.mode ?? 'full') === 'full';
  const build = () => { try { return currentBuild(); } catch { return null; } };

  /**
   * A copy is out of date: an older version, or (when both are known) another build.
   * A copy that reports no build is judged by its version alone.
   * @param {{version?: *, build?: *}} r
   */
  function outdated({ version, build: reported }) {
    if (Number(version) < ROJO_GATEWAY_PLUGIN_VERSION) return true;
    const current = build();
    return Boolean(current && typeof reported === 'string' && reported && reported !== current);
  }

  /** The current build is on this machine (installed by hand or by itself). @param {string} machine */
  function current(machine) {
    const r = machines.get(machine);
    return Boolean(r?.ok && r.version === ROJO_GATEWAY_PLUGIN_VERSION && r.build === build());
  }

  /**
   * An install of the current build finished on a machine (installPlugin
   * calls this for every install, the Projects page's too).
   * @param {string} machine @param {{ok: boolean, error?: string}} [o]
   */
  function recordInstall(machine, { ok, error } = { ok: true }) {
    machines.set(machine, { build: build(), version: ROJO_GATEWAY_PLUGIN_VERSION, at: now(), ok, ...(error ? { error } : {}) });
    save();
  }

  /**
   * The automatic install on one machine, once per build.
   * @param {string} machine @param {{version: number, build: string, recorded?: boolean}|null} from  what a window reported, or (recorded) the
   *   last install this gateway made there, kept across restarts; null: no install record and no report (it had none from this gateway)
   */
  function autoInstall(machine, from) {
    if (installing.has(machine)) return;
    const r = machines.get(machine);
    const target = build();
    if (r && r.build === target && r.version === ROJO_GATEWAY_PLUGIN_VERSION) return; // tried this build there already (ok or not)
    const job = (async () => {
      /** @type {{error: string}|{installed: string}} */
      let out;
      try { out = await install(machine); } catch (e) { out = { error: errorText(e) }; }
      const failed = 'error' in out ? out.error : null;
      // installPlugin records a success itself; a failure is recorded here, so it is not tried again for this build.
      if (failed) recordInstall(machine, { ok: false, error: failed });
      activity.decide({
        constant: 'rojo.ROJO_GATEWAY_PLUGIN_AUTO_UPDATE', action: failed ? 'skip' : 'other', machine,
        summary: failed
          ? `Could not update the Studio plugin on '${machine}': ${failed}. Install it from the Projects page.`
          : from?.recorded ? `Updated the Studio plugin on '${machine}' to this gateway's new build (its last install was version ${from.version}${from.build ? `, build ${from.build}` : ''}; now ${ROJO_GATEWAY_PLUGIN_VERSION}${target ? `, build ${target}` : ''})`
          : from ? `Updated the Studio plugin on '${machine}' (it ran version ${from.version}${from.build ? `, build ${from.build}` : ''}; now ${ROJO_GATEWAY_PLUGIN_VERSION}${target ? `, build ${target}` : ''})`
            : `Installed the gateway's Studio plugin on '${machine}' (version ${ROJO_GATEWAY_PLUGIN_VERSION}${target ? `, build ${target}` : ''}); it had none from this gateway`,
        detail: { machine, fromVersion: from?.version ?? 'none', fromBuild: from?.build || 'none', toVersion: ROJO_GATEWAY_PLUGIN_VERSION, toBuild: target ?? 'none', ...(failed ? { error: failed } : {}) },
      });
    })().finally(() => installing.delete(machine));
    installing.set(machine, job);
    track(job);
  }

  /**
   * One plugin report. machine: the machine its secret names (pinned), else
   * null (nothing is installed for an unpinned request); fullId: its window
   * when the gateway can name it. Answers what the plugin is told: update
   * (out of date), swap (the build to swap in by itself: a plugin with the loader, ROJO_GATEWAY_PLUGIN_SWAP), restart
   * (the new copy is on the machine; this window must restart to load it) and the text.
   * @param {{machine: string|null, fullId: string|null, version: *, build: *, swap?: *, swapFailed?: *, oldId?: string}} r  swap: the
   *   plugin's loader version (absent: a plugin from before it); swapFailed: a build it tried to swap in and could not;
   *   oldId: the machine's old id, which the plugin still says (pluginApi's named)
   * @returns {{update: boolean, swap?: string, restart?: true, message?: string}}
   */
  function seen({ machine, fullId, version, build: reported, swap, swapFailed, oldId }) {
    if (!outdated({ version, build: reported })) {
      if (fullId) { windows.delete(fullId); fresh.add(fullId); }
      if (oldId) {
        // It still says its machine's old id (MACHINES_RENAME_REINSTALLS_PLUGIN): the id is the one its Studio loaded at
        // start, and a swap keeps it (Loader.lua's MACHINE_KEYS), so swapping can never change it; telling it to swap
        // looped every report, each swap dropping the window's Rojo sync. Only the copy on disk carries the new id, for
        // Studio's next start; the secret already names the machine, so nothing else needs the new id now.
        if (machine && ROJO_GATEWAY_PLUGIN_AUTO_UPDATE && full() && build() && router?.backends?.has?.(machine) && !current(machine)) {
          autoInstall(machine, { version: Number(version) || 0, build: `old id ${oldId}` });
        }
        return { update: false };
      }
      // Its machine has the current copy (installed by hand, say): nothing to install there.
      if (machine && !current(machine) && typeof reported === 'string' && reported && reported === build() && router?.backends?.has?.(machine)) recordInstall(machine);
      return { update: false };
    }
    const from = { version: Number(version) || 0, build: typeof reported === 'string' ? reported : '' };
    if (machine && ROJO_GATEWAY_PLUGIN_AUTO_UPDATE && full() && build() && router?.backends?.has?.(machine) && !current(machine)) {
      autoInstall(machine, from);
    }
    // A plugin with the loader swaps the gateway's build in itself, whatever is installed on disk (that is for the next start).
    const target = build();
    const swapping = Boolean(ROJO_GATEWAY_PLUGIN_SWAP && machine && target && full() && Number(swap) > 0 && swapFailed !== target);
    if (fullId && machine) {
      const w = windows.get(fullId);
      if (w) Object.assign(w, { machine, build: from.build, version: from.version, lastSeen: now(), swapping });
      else windows.set(fullId, { machine, build: from.build, version: from.version, lastSeen: now(), swapping });
    }
    if (swapping) return { update: true, swap: /** @type {string} */ (target) };
    if (machine && current(machine) && !installing.has(machine)) return { update: true, restart: true, message: ROJO_GATEWAY_PLUGIN_RESTART_TEXT };
    return { update: true };
  }

  /** This window still runs an older plugin than the one on its machine (Devices' window row). @param {string} fullId */
  function restartNeeded(fullId) {
    const w = windows.get(fullId);
    return Boolean(w && !w.swapping && current(w.machine) && !installing.has(w.machine) && isListed(fullId));
  }

  /** Every polling pass, and after a report: installs where missing, and notes windows open since before an install. */
  function tick() {
    if (ticking) return;
    ticking = true;
    try {
      installWhereMissing();
      noteOldWindows();
      for (const fullId of [...windows.keys()]) if (!isListed(fullId)) windows.delete(fullId);
    } finally {
      ticking = false;
    }
  }

  /** May the gateway install by itself now? */
  const mayInstall = () => ROJO_GATEWAY_PLUGIN_AUTO_UPDATE && full() && Boolean(build());

  /**
   * Every enabled, connected machine with no install record for this
   * version and build (and no window there that reported it) gets one
   * install, once (the record keeps it across restarts).
   */
  function installWhereMissing() {
    if (!installMissing || !mayInstall()) return;
    const target = build();
    for (const b of router?.backends?.values?.() ?? []) {
      if (!b?.id || b.enabled === false || b.state !== 'connected' || installing.has(b.id)) continue;
      const r = machines.get(b.id);
      if (r && r.build === target && r.version === ROJO_GATEWAY_PLUGIN_VERSION) continue; // installed, or tried, already
      // A machine with an earlier install on record gets the new build as an update, never as "it had none".
      autoInstall(b.id, r?.ok ? { version: r.version, build: r.build ?? '', recorded: true } : null);
    }
  }

  /**
   * After an install, the windows on that machine listed since before it that
   * never reported the new build (they run an older copy or none) are old
   * windows too, once ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS has passed:
   * tagged like the ones that report.
   */
  function noteOldWindows() {
    const rows = listedWindows();
    const listed = new Set(rows.map((r) => r.target_studio_id));
    for (const id of [...firstSeen.keys()]) if (!listed.has(id)) { firstSeen.delete(id); fresh.delete(id); }
    for (const row of rows) {
      const id = row.target_studio_id;
      if (!firstSeen.has(id)) firstSeen.set(id, now());
      if (fresh.has(id) || windows.has(id) || !current(row.machine) || installing.has(row.machine)) continue;
      const installedAt = /** @type {MachineRecord} */ (machines.get(row.machine)).at;
      if (now() - installedAt < ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS * SECOND) continue;
      const since = Date.parse(row.listedSince ?? '') || /** @type {number} */ (firstSeen.get(id));
      if (since > installedAt) continue; // opened after the install: it loaded the new copy
      windows.set(id, { machine: row.machine, build: '', version: 0, lastSeen: now() });
    }
  }

  return {
    outdated, seen, recordInstall, restartNeeded, tick,
    /** The gateway has installed its plugin on this machine (any build) (ROJO_PLUGIN_NOT_LOADED). @param {string} machine */
    installedOn: (machine) => Boolean(machines.get(machine)?.ok),
    /** Every machine's last install. */
    machines: () => Object.fromEntries(machines),
    /** Tests: waits for the installs running now. */
    async settle() { while (running.size) await Promise.allSettled([...running]); },
  };
}

/** @typedef {ReturnType<typeof createPluginUpdates>} PluginUpdates */
