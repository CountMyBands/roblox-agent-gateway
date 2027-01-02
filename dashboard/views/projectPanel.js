// @ts-check
// The project inspector, one for Projects and Devices (the user 2026-12-07: "make it so the side bar is the same when you
// click on a project from the devices menu and when you click it in the projects menu"). Its sections, top to bottom:
// the name and "Windows PC · Syncing"; the sync box (the window with Rojo's R and Window ›, or why not, and the grey
// "branch · synced N min ago" line); Start/Restart/Stop, Open folder, Log and Remove; Synced window (the windows it may
// sync into, Move here / Disconnect / None); Places (one Open each, which lists the machines to open it on: placeMachines);
// Recent log (Full log ›). No Technical fold (the user 2026-12-15: "remove technical stuff"): rojo_projects has it.
// The host page gives it the devices map (and the project list when it has one), shows view() where its panel goes,
// and puts sig() in its own redraw signature. Follow docs/DESIGN.md.
//
// lib (or a promise of it): projects.js's projectsModel, lifecycle, infoLine, logLine, syncedFor, placeTitle, stateWord,
// rowError and devices.js's syncChoices, choiceSub, syncAsk, syncRefusal.
import { h, icon, rojoMark, describeError, showToast, notifyShell, machineName, machineIconName, panelHead, syncedWindowMeta, STATE_ICONS, syncDownLoud, syncDownStatus, problemOf } from '../ui.js';
import { get, post, del } from '../api.js';
// No page module is imported here: a page whose own file failed loads again by a new URL on Retry, and a static import
// of it by its plain URL would keep the broken copy (test/dashboard-resilience.test.mjs). The host hands its helpers in.

const WORD = { start: 'Start', retry: 'Retry', restart: 'Restart', stop: 'Stop' };

/**
 * The machines a place's Open lists (the user 2026-12-13: "an open button that lets you pick which device you wanna open
 * it on", "sorted by recently opened"): the machine where this place was opened last first, then the others by their
 * last open of any place, then the never-used ones in the machines' own order. Each with its name, whether the place is
 * open there now (its window) and whether it can open there (its link is up).
 * @param {{machines?: *[]}|null} map the devices map @param {{placeId: *, windows?: *[]}} place
 * @returns {{id: string, label: string, icon: string, window: string|null, up: boolean}[]}
 */
export function placeMachines(map, place) {
  const pid = String(place.placeId);
  const t = (/** @type {*} */ iso) => (iso ? Date.parse(iso) || 0 : 0);
  return (map?.machines ?? []).map((/** @type {*} */ m, /** @type {number} */ i) => ({
    m, i, here: t(m.placesOpenedAt?.[pid]), any: t(m.lastOpenAt),
  })).sort((a, b) => b.here - a.here || b.any - a.any || a.i - b.i).map(({ m }) => ({
    id: String(m.id),
    label: machineName(m.label, m.id),
    icon: machineIconName(m) === 'laptop' ? 'laptop' : 'monitor',
    window: (place.windows ?? []).find((/** @type {*} */ w) => w.machine === m.id)?.target_studio_id ?? null,
    up: m.state === 'connected',
  }));
}
const routeOf = (/** @type {string} */ a) => (a === 'retry' ? 'start' : a);

/** The inspector's Recent log: this many newest lines; the rest in Log. */
const LOG_LINES = 4;
const INFO_REFRESH_MS = 60_000;
const LOG_REFRESH_MS = 15_000;
/** The windows it may sync into, and (on Devices, which has no list of its own) the project list, read this often. */
const PICKER_REFRESH_MS = 3_000;

// ------------------------------------------------------------ each project's branch and last sync, shared

/** @type {Map<string, {at: number, info: *}>} */ const infoCache = new Map();
/** @type {Set<string>} */ const infoLoading = new Set();
/** @type {Set<(id: string) => void>} */ const infoListeners = new Set();

/** @param {string} id */
async function loadInfo(id) {
  if (infoLoading.has(id)) return;
  infoLoading.add(id);
  let info = null;
  try { info = await get(`/rojo/projects/${encodeURIComponent(id)}/info`); } catch { info = null; }
  infoCache.set(id, { at: Date.now(), info });
  infoLoading.delete(id);
  for (const fn of infoListeners) fn(id);
}

/**
 * A project's branch and last sync (GET /rojo/projects/:id/info), read once a minute: the Projects table's Branch
 * column and the inspector share the answers. Null until it has come.
 * @param {string} id @param {number} [now] @returns {*}
 */
export function projectInfo(id, now = Date.now()) {
  const known = infoCache.get(id);
  if (!known || now - known.at > INFO_REFRESH_MS) void loadInfo(id);
  return known?.info ?? null;
}

/** Called with a project's id whenever its info arrives; returns the unsubscribe. @param {(id: string) => void} fn */
export function onProjectInfo(fn) {
  infoListeners.add(fn);
  return () => { infoListeners.delete(fn); };
}

// ------------------------------------------------------------ the inspector

/**
 * @param {{ctx: *, hub: boolean, lib: *, onChange: () => void, onClose: () => void, onMutate: () => (void|Promise<void>),
 *   back: (p: {id: string, name: string}) => {fromLabel: string, fromHash: string}}} o
 */
export function projectPanel({ ctx, hub, lib: libIn, onChange, onClose, onMutate, back }) {
  /** @type {*} */ let lib = null;
  let libFailed = false;
  Promise.resolve(libIn).then((l) => { lib = l; onChange(); }, () => { libFailed = true; onChange(); });
  /** @type {string|null} */ let id = null;
  /** @type {*[]|null} The host's project list (Projects); null on Devices, which reads its own. */ let hostList = null;
  /** @type {*[]|null} */ let ownList = null;
  let ownListAt = 0;
  /** @type {*} */ let map = null;
  /** @type {string|null} */ let busy = null;
  /** @type {null|{kind: 'stop'|'remove'}|{kind: 'move'|'unsync', body: *, target: *, from: *, why: string}|{kind: 'restart', studioId: string, title: string}} */ let ask = null;
  /** @type {null|{where: 'server'|'sync', text: string, action?: *}} */ let said = null;
  /** @type {*} */ let picker = null;
  let pickerAt = 0;
  let pickerLoading = false;
  /** @type {Map<string, {at: number, lines: string[]}>} */ const logs = new Map();
  /** @type {Set<string>} */ const logsLoading = new Set();
  const offInfo = onProjectInfo((pid) => { if (pid === id) onChange(); });

  const nameOfMachine = (/** @type {string} */ mid) => {
    const m = (map?.machines ?? []).find((/** @type {*} */ x) => x.id === mid);
    return m ? machineName(m.label, mid) : null;
  };

  /** @param {string} pid */
  async function loadPicker(pid) {
    if (pickerLoading) return;
    pickerLoading = true;
    pickerAt = Date.now();
    try {
      const out = await get(`/rojo/projects/${encodeURIComponent(pid)}/windows`);
      if (id === pid) picker = out;
    } catch (e) {
      if (id === pid && !said) { const err = describeError(e, 'Could not load windows.'); said = { where: 'sync', text: err.text }; }
    }
    pickerLoading = false;
    if (id === pid) onChange();
  }

  async function loadList() {
    ownListAt = Date.now();
    try { ownList = (await get('/rojo/projects'))?.projects ?? []; } catch { /* keep the last one */ }
    if (id) onChange();
  }

  /** @param {string} pid */
  async function loadLogs(pid) {
    if (logsLoading.has(pid)) return;
    logsLoading.add(pid);
    let lines = [];
    try { lines = (await get(`/rojo/projects/${encodeURIComponent(pid)}/logs`))?.lines ?? []; } catch { lines = []; }
    logs.set(pid, { at: Date.now(), lines });
    logsLoading.delete(pid);
    if (id === pid) onChange();
  }

  /** After a change: the host reads its data again, and so does the picker. */
  async function after() {
    pickerAt = 0;
    if (!hostList) ownListAt = 0;
    await onMutate();
    onChange();
  }

  /** @param {*} p @param {string} action */
  async function runServer(p, action) {
    busy = action; ask = null; said = null; onChange();
    try {
      await post(`/rojo/projects/${encodeURIComponent(p.id)}/${routeOf(action)}`, {});
      showToast(action === 'stop' ? `Stopped ${p.name}` : action === 'restart' ? `Restarted ${p.name}` : `Started ${p.name}`);
      notifyShell();
    } catch (e) {
      said = { where: 'server', ...lib.rowError(e) };
    }
    busy = null;
    await after();
  }

  /** Move here, Disconnect, None, or Reconnect a dropped sync. @param {*} p @param {*} body */
  async function runSync(p, body) {
    busy = 'sync'; ask = null; said = null; onChange();
    try {
      await post(`/rojo/projects/${encodeURIComponent(p.id)}/sync`, body);
      showToast(body.action === 'move' ? `Syncing ${p.name}` : 'Sync disconnected');
      notifyShell();
    } catch (e) {
      const err = lib.syncRefusal(e, nameOfMachine);
      const target = body.target_studio_id ?? null;
      said = {
        where: 'sync', text: err.text,
        action: err.action === 'restart' && target ? { kind: 'restart-window', studioId: target }
          : err.action === 'install' && target ? { kind: 'install-plugin', studioId: target, machine: String(target).slice(0, Math.max(0, String(target).indexOf(':'))) }
            : null,
      };
    }
    busy = null;
    await after();
  }

  /** "Plugin not installed · Install": the gateway's plugin on that window's machine, then Restart loads it. @param {*} action */
  async function installPlugin(action) {
    busy = 'install'; onChange();
    try {
      await post('/rojo/plugin/install', action.machine ? { machine: action.machine } : {});
      said = { where: 'sync', text: 'Installed · restart the window to load it', action: { kind: 'restart-window', studioId: action.studioId } };
    } catch (e) {
      const err = describeError(e, 'Could not install the plugin.');
      said = { where: 'sync', text: err.text };
    }
    busy = null; onChange();
  }

  /** Restarting throws away unsaved edits, so it asks first, as Devices does. @param {string} studioId @param {string} title */
  function askRestart(studioId, title) { ask = { kind: 'restart', studioId, title }; said = null; onChange(); }

  /** @param {string} studioId @param {{saveFirst?: boolean}} [o] */
  async function restartWindow(studioId, { saveFirst = false } = {}) {
    busy = 'restart-win'; ask = null; said = null; onChange();
    try {
      if (saveFirst) await post('/studio-action', { id: studioId, action: 'save', stop_playtest: true });
      const out = await post('/studio-action', { id: studioId, action: 'restart' });
      said = null;
      showToast(out?.message || 'Studio restarted');
      notifyShell();
    } catch (e) {
      const err = describeError(e, 'Could not restart Studio.');
      said = { where: 'sync', text: err.text };
    }
    busy = null;
    await after();
  }

  /** @param {*} p */
  async function removeProject(p) {
    busy = 'remove'; ask = null; said = null; onChange();
    try {
      await del(`/rojo/projects/${encodeURIComponent(p.id)}`);
      showToast(`Removed ${p.name}`);
      notifyShell();
      busy = null;
      onClose();
    } catch (e) {
      said = { where: 'server', ...lib.rowError(e) };
    }
    busy = null;
    await after();
  }

  /** Open folder: its folder in Explorer or Finder on the machine that hosts it. @param {*} p */
  async function revealFolder(p) {
    busy = 'reveal'; said = null; onChange();
    try {
      const res = await post(`/rojo/projects/${encodeURIComponent(p.id)}/reveal`, {});
      showToast(res?.machine && res.machine !== map?.hub ? `Opened on ${machineName(nameOfMachine(res.machine) ?? res.machine)}` : 'Opened the folder');
    } catch (e) {
      said = { where: 'server', ...lib.rowError(e, 'Could not open the folder.') };
    }
    busy = null; onChange();
  }

  /** @type {Set<string>} */ const openingPlaces = new Set();
  /** The place whose Open list shows ("<project>:<placeId>"), or null. @type {string|null} */ let picking = null;
  /** @param {*} p @param {*} pl @param {string} [machine] the machine picked in its Open list (the hub when none) */
  async function openPlace(p, pl, machine) {
    const key = `${p.id}:${pl.placeId}`;
    if (openingPlaces.has(key)) return;
    openingPlaces.add(key); said = null; picking = null; onChange();
    try {
      const res = await post(`/rojo/projects/${encodeURIComponent(p.id)}/open`, { placeId: pl.placeId, ...(machine ? { machine } : {}) });
      const plName = res?.name || pl.name || `Place ${pl.placeId}`;
      if (res?.outcome === 'already_open' && res.target_studio_id) {
        showToast(`${plName} is already open`);
        ctx.jumpTo(`#/devices/window/${encodeURIComponent(res.target_studio_id)}`, back(p));
      } else {
        showToast(res?.message || `Opening ${plName} in Studio…`);
      }
      notifyShell();
    } catch (e) {
      said = { where: 'server', ...lib.rowError(e, 'Could not open in Studio.') };
    }
    openingPlaces.delete(key);
    await after();
  }

  /** The model row for the open project, from the host's list or its own. */
  function current() {
    const list = hostList ?? ownList;
    if (!id || !list || !lib) return null;
    const model = lib.projectsModel({ list, map, hub });
    for (const m of model.machines) {
      const p = m.projects.find((x) => x.id === id);
      if (p) return { p, machine: m };
    }
    return { p: null, machine: null };
  }

  /** Starts the reads the open project needs, when they are due. @param {number} now */
  function ensureLoads(now) {
    if (!id) return;
    if (!hostList && now - ownListAt > PICKER_REFRESH_MS) void loadList();
    if (now - pickerAt > PICKER_REFRESH_MS) void loadPicker(id);
    const l = logs.get(id);
    if (!l || now - l.at > LOG_REFRESH_MS) void loadLogs(id);
  }

  /** The Synced window section: the windows it may sync into, the one it syncs into ticked. @param {*} p */
  function windowsSection(p) {
    const labelOf = (/** @type {string} */ mid) => nameOfMachine(mid) ?? mid;
    const { choices } = lib.syncChoices(picker, map, labelOf);
    const holderId = picker?.holder?.target_studio_id ?? null;
    // Its window is on a machine that is offline (HEALTH_MAP_WINDOWS_NEED_LINK): one grey line, never a row to move into.
    const downLine = lib.holderDownLine?.(picker?.holder, labelOf) ?? null;
    const holder = choices.find((ch) => ch.holds) ?? null;
    const disabled = Boolean(busy) || !hub;
    /** Ask first when it lands on or pulls the sync from a window an agent works in (syncAsk). */
    const trySync = (/** @type {*} */ body, /** @type {*} */ target) => {
      const q = lib.syncAsk(target, holder);
      if (q) { ask = { ...q, body }; said = null; onChange(); return; }
      void runSync(p, body);
    };
    const syncSaid = said?.where === 'sync' ? said : null;
    return h('section', { class: 'pj-sec' },
      h('h3', { class: 'pj-sec-t' }, 'Synced window'),
      ask && (ask.kind === 'move' || ask.kind === 'unsync') ? h('div', { class: 'inline-ask pj-ask' },
        h('p', null,
          h('b', null, ask.kind === 'move' ? `Sync ${p.name} to ${/** @type {*} */ (ask).target.title}?` : `Stop syncing ${p.name} into ${/** @type {*} */ (ask).from?.title ?? 'its window'}?`), ' ',
          /** @type {*} */ (ask).why),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small warn', onclick: () => void runSync(p, /** @type {*} */ (ask).body) }, ask.kind === 'move' ? 'Move sync' : 'Stop sync'),
          h('button', { class: 'btn small', onclick: () => { ask = null; onChange(); } }, 'Cancel'))) : null,
      ask && ask.kind === 'restart' ? h('div', { class: 'inline-ask bad pj-ask' },
        h('p', null, h('b', null, `Restart '${ask.title}'?`), ' Unsaved changes in Studio will be lost.'),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small', onclick: () => void restartWindow(/** @type {*} */ (ask).studioId, { saveFirst: true }) }, 'Save first'),
          h('button', { class: 'btn small danger', onclick: () => void restartWindow(/** @type {*} */ (ask).studioId) }, 'Restart'),
          h('button', { class: 'btn small', onclick: () => { ask = null; onChange(); } }, 'Cancel'))) : null,
      downLine ? h('p', { class: 'dv-note', 'data-note': 'holderDown' }, downLine) : null,
      !picker ? h('p', { class: 'pj-loading' }, 'Loading windows…')
        : h('div', { class: 'dv-choices' },
          // Studio windows under the Devices cards' heading, None last. Never a test copy (syncChoices).
          choices.flatMap((ch, i) => [
            i === 0 ? h('div', { class: 'dv-choice-head' }, 'Studio windows') : null,
            h('div', { class: `dv-choice${ch.holds ? ' on' : ''}` },
              h('span', { class: `radio${ch.holds ? ' on' : ''}` }),
              h('div', { class: 'ct' },
                h('div', { class: 'ctitle' }, ch.title),
                lib.choiceSub(ch) ? h('div', { class: 'csub' }, lib.choiceSub(ch)) : null),
              ch.holds
                ? h('button', { class: 'btn small', disabled, onclick: () => trySync({ action: 'disconnect' }, null) }, 'Disconnect')
                // Its plugin stopped (pluginNotLoaded): Move here can't sync it, Restart brings the plugin back.
                : ch.stopped ? h('button', { class: 'btn small', disabled, onclick: () => askRestart(ch.id, ch.title) }, 'Restart')
                // The window a dropped sync was in: Reconnect (the panel has no card at the top to hold it any more).
                : h('button', { class: 'btn small', disabled, onclick: () => trySync({ action: 'move', target_studio_id: ch.id }, ch) }, p.syncDown?.studioId === ch.id ? 'Reconnect' : 'Move here')),
          ]),
          h('div', { class: `dv-choice dv-choice-none${!holderId ? ' on' : ''}` },
            h('span', { class: `radio${!holderId ? ' on' : ''}` }),
            h('div', { class: 'ct' }, h('div', { class: 'ctitle' }, 'None')),
            holderId ? h('button', { class: 'btn small', disabled, onclick: () => trySync({ action: 'none' }, null) }, 'Choose') : null)),
      syncSaid ? h('div', { class: 'dv-said-calm' },
        h('p', { class: 'dv-said' }, syncSaid.text),
        syncSaid.action?.kind === 'restart-window' && hub
          ? h('button', { class: 'btn small', disabled: Boolean(busy), onclick: () => askRestart(syncSaid.action.studioId, choices.find((ch) => ch.id === syncSaid.action.studioId)?.title ?? 'Studio') }, busy === 'restart-win' ? 'Restarting…' : 'Restart')
          : syncSaid.action?.kind === 'install-plugin' && hub
            ? h('button', { class: 'btn small', disabled: Boolean(busy), onclick: () => void installPlugin(syncSaid.action) }, busy === 'install' ? 'Installing…' : 'Install')
            : null) : null);
  }

  /** The inspector for the open project, or null when none is open. @param {number} [now] */
  function view(now = Date.now()) {
    if (!id) return null;
    ensureLoads(now);
    const found = lib ? current() : null;
    if (!found || !found.p) {
      return h('div', { class: 'pj-ins', 'data-project': id, role: 'complementary' },
        panelHead({ pic: 'folder', title: libFailed ? 'Could not load this panel' : found ? 'Project not found' : 'Loading…', onClose: () => onClose() }));
    }
    const { p, machine } = found;
    const lc = lib.lifecycle(p);
    const sd = p.syncDown;
    const st = lib.stateWord(p);
    const t = lib.placeTitle(p.name);
    const mLabel = machine?.label ?? machineName(p.machine);
    const to = back(p);

    // No card at the top (the user 2026-12-07: "remove th embed thing at the top"): Synced window and Places below already
    // say which window it syncs into. Only a problem shows here, as one banner, the same as Devices (the user 2026-12-07): red when it doesn't work, amber when the user acts,
    // grey while it fixes itself, with the problem's own icon (ui.js PROBLEMS); its raw text is rojo_projects'.
    const banner = (/** @type {string} */ key, /** @type {string} */ line, /** @type {*} */ button = null) => h('div', { class: `dv-banner lv-${problemOf(key).level} pj-banner` },
      icon(problemOf(key).icon, 'dv-bic'), h('div', { class: 'dv-banner-t' }, h('b', null, line)), button);
    // Also while the gateway keeps retrying by itself; not while it waits for Play to end, as nothing syncs in Play.
    const reconnectBtn = sd && !sd.waitingPlay && !sd.gone && hub ? h('button', {
      class: 'btn small', type: 'button', disabled: busy === 'sync' || p.state !== 'running',
      onclick: () => void runSync(p, { action: 'move', target_studio_id: sd.studioId }),
    }, busy === 'sync' ? 'Reconnecting…' : 'Reconnect') : null;
    /** @type {*} */ let top = null;
    if (p.state === 'missing') {
      top = banner('folderMissing', 'Folder missing');
    } else if (p.state === 'error') {
      top = banner('rojoFailed', 'Rojo failed to start');
    } else if (sd && !p.holder) {
      const where = sd.label || sd.studioId || 'its window';
      top = syncDownLoud(sd) ? banner(syncDownStatus(sd, where).key, `${syncDownStatus(sd, where).word} · ${where}`, reconnectBtn)
        : sd.retrying ? banner(sd.waitingPlay ? 'resumesAfterPlay' : 'reconnecting', sd.waitingPlay ? `Resumes after Play in ${where}` : `Reconnecting to ${where}…`, reconnectBtn)
          : null;
    }

    const serverAsk = ask && ask.kind === 'stop'
      ? h('div', { class: 'inline-ask pj-ask' },
        h('p', null, h('b', null, `Stop ${p.name}?`), p.holder ? ` Syncing into ${p.holder.name}.` : ''),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small warn', onclick: () => void runServer(p, 'stop') }, 'Stop server'),
          h('button', { class: 'btn small', onclick: () => { ask = null; onChange(); } }, 'Keep running')))
      : ask && ask.kind === 'remove'
        ? h('div', { class: 'inline-ask bad pj-ask' },
          h('p', null, h('b', null, `Remove ${p.name} from RAG?`), ' Its files on disk are not touched.'),
          h('div', { class: 'inline-ask-b' },
            h('button', { class: 'btn small danger', onclick: () => void removeProject(p) }, 'Remove'),
            h('button', { class: 'btn small', onclick: () => { ask = null; onChange(); } }, 'Cancel')))
        : null;
    const serverSaid = said?.where === 'server' ? said : null;

    const actions = h('div', { class: 'pj-acts' },
      h('div', { class: 'pj-act-row' },
        lc.main.map((a) => h('button', {
          class: `btn small${a === 'start' || a === 'retry' ? ' primary' : ''}`,
          disabled: Boolean(busy) || !hub,
          onclick: () => {
            if (a === 'stop' && lc.stopAsks) { ask = { kind: 'stop' }; onChange(); }
            else void runServer(p, a);
          },
        }, busy === a ? `${/** @type {*} */ (WORD)[a]}…` : /** @type {*} */ (WORD)[a])),
        p.state === 'missing' ? null : h('button', {
          class: 'btn small', type: 'button', disabled: Boolean(busy) || !hub,
          onclick: () => void revealFolder(p),
        }, busy === 'reveal' ? 'Opening…' : 'Open folder'),
        h('button', { class: 'btn small', type: 'button', onclick: () => { location.hash = `#/rojo-log/${encodeURIComponent(p.id)}`; } }, 'Log'),
        // A real button in the row (the user 2026-12-07: "make remove a button"), red as it confirms first.
        hub ? h('button', {
          class: 'btn small danger pj-rm', type: 'button', disabled: Boolean(busy),
          onclick: () => { ask = { kind: 'remove' }; onChange(); },
        }, 'Remove') : null),
      serverAsk,
      serverSaid ? h('div', { class: 'pj-err' }, serverSaid.text) : null);

    const places = lc.sync && p.places.length ? h('section', { class: 'pj-sec' },
      h('h3', { class: 'pj-sec-t' }, 'Places'),
      h('ul', { class: 'pj-places' }, p.places.map((/** @type {*} */ pl) => {
        const key = `${p.id}:${pl.placeId}`;
        const isStarting = Boolean(pl.starting) || openingPlaces.has(key);
        const plName = pl.name || `Place ${pl.placeId}`;
        const open = picking === key && !isStarting;
        // One Open (the user 2026-12-13: "remove open · <machine> and that window button and replace it with a open button that
        // lets you pick which device"): it lists the machines in place under the row; a machine where the place is open
        // says so in grey and goes to that window; one whose link is down is greyed out and can't be picked.
        const list = open ? h('div', { class: 'pj-pl-pick', role: 'listbox', 'aria-label': `Open ${plName} on` },
          placeMachines(map, pl).map((m) => h('button', {
            class: `pj-pl-m${m.window ? ' is-open' : ''}`, type: 'button', role: 'option', disabled: !m.window && !m.up,
            'data-machine': m.id,
            onclick: () => {
              picking = null;
              if (m.window) ctx.jumpTo(`#/devices/window/${encodeURIComponent(m.window)}`, to);
              else void openPlace(p, pl, m.id);
            },
          }, icon(/** @type {*} */ (m.icon)), h('span', { class: 'pj-pl-mn' }, m.label),
          m.window ? h('span', { class: 'pj-pl-ms' }, 'Open') : !m.up ? h('span', { class: 'pj-pl-ms' }, 'Offline') : null))) : null;
        return h('li', { class: `pj-place-row${open ? ' picking' : ''}`, 'data-place': String(pl.placeId) },
          h('div', { class: 'pj-pl-line' },
            icon('studio'),
            h('span', { class: 'pj-pl-nm' }, plName),
            h('span', { class: 'pj-pl-r' },
              isStarting
                ? h('button', { class: 'btn small', type: 'button', disabled: true }, 'Opening…')
                : h('button', {
                  class: `btn small${open ? ' on' : ''}`, type: 'button', disabled: !hub, 'aria-expanded': String(open),
                  onclick: () => { picking = open ? null : key; onChange(); },
                }, 'Open'))),
          list);
      }))) : null;

    const logLines = (logs.get(p.id)?.lines ?? []).slice(-LOG_LINES).map(lib.logLine);
    const recent = p.state === 'missing' ? null : h('section', { class: 'pj-sec' },
      h('div', { class: 'pj-sec-head' },
        h('h3', { class: 'pj-sec-t' }, 'Recent log'),
        h('a', { class: 'pj-more', href: `#/rojo-log/${encodeURIComponent(p.id)}` }, 'Full log ›')),
      h('div', { class: 'pj-logpeek' }, logLines.length
        ? logLines.map((l) => h('div', { class: `pj-logl${l.bad ? ' bad' : ''}` }, h('span', { class: 'pj-logt' }, l.time), h('span', null, l.text)))
        : h('div', { class: 'pj-logl pj-none' }, logs.has(p.id) ? 'Nothing logged yet' : 'Loading…')));


    return h('div', { class: 'pj-ins', 'data-project': p.id, role: 'complementary', 'aria-label': `${p.name} details` },
      // The same head as every panel (the user 2026-12-08): each fact on its own line with its icon. Its state line shows
      // its problem's icon, else its state's, else the Rojo R (running, nothing to say).
      panelHead({
        pic: 'folder',
        title: [t.title, t.place ? h('span', { class: 'tag' }, t.place) : null],
        meta: [
          { ic: machine?.laptop ? 'laptop' : 'monitor', text: mLabel, label: 'Machine' },
          // Syncing: the window it syncs into, as a link to its panel; any other state its word.
          st.state === 'syncing' && p.holder
            ? syncedWindowMeta(p.holder, (wid, isCopy) => ctx.jumpTo(`#/devices/${isCopy ? 'copy' : 'window'}/${encodeURIComponent(wid)}`, to))
            : { mark: st.key ? icon(problemOf(st.key).icon) : st.state && STATE_ICONS[st.state] ? icon(STATE_ICONS[st.state]) : rojoMark(13), text: st.word, tone: st.tone || null },
        ],
        onClose: () => onClose(),
      }),
      top,
      actions,
      lc.sync ? windowsSection(p) : null,
      places,
      recent);
  }

  return {
    /** Shows a project (the same one again keeps what it showed). @param {string} pid */
    open(pid) {
      if (pid === id) return;
      id = pid; busy = null; ask = null; said = null; picker = null; pickerAt = 0;
      logs.delete(pid); // its log read fresh each time it opens
    },
    close() { id = null; busy = null; ask = null; said = null; picker = null; },
    get id() { return id; },
    /** The host's data: the devices map, and its project list when it has one. @param {{map?: *, list?: *[]|null}} d */
    setData(d) {
      if ('map' in d) map = d.map;
      if ('list' in d) hostList = d.list ?? null;
    },
    view,
    /** The host's poll: starts the reads the open project needs when they are due (its window picker, its log), even when
     * nothing else changed and the host skips its redraw (they ran only on a redraw, about once a minute). @param {number} [now] */
    tick(now = Date.now()) { ensureLoads(now); },
    /** What the inspector shows, for the host's redraw signature. */
    sig() {
      if (!id) return null;
      const p = current()?.p;
      return [id, busy, ask, said, p ? [p.state, p.holder?.id, p.syncDown, p.places] : null, picker?.holder?.target_studio_id ?? null, (picker?.windows ?? []).map((/** @type {*} */ w) => [w.target_studio_id, w.holds, w.allowed]),
        logs.get(id)?.lines ?? null, infoCache.get(id)?.info ?? null, [...openingPlaces], ownList ? ownList.map((x) => [x.id, x.state, x.places?.length]) : null,
        picking, picking ? (map?.machines ?? []).map((/** @type {*} */ m) => [m.id, m.label, m.state, m.lastOpenAt, m.placesOpenedAt]) : null];
    },
    destroy() { offInfo(); },
  };
}
