// @ts-check
// Projects, the Split inspector (the user 2026-12-07 picked direction A): a table per machine (Project, Syncing to, Branch,
// State), grouped by game when a game has multiple places (single-place games stay plain rows), and a docked inspector
// for the project picked in it: its sync, Start / Stop / Sync › / Open folder / Log / Remove, its places, its recent
// log and Technical. Grey when fine; red only when it failed, amber only where the user must act. Follow docs/DESIGN.md.
import { h, render, icon, rojoMark, poll, describeError, showToast, notifyShell, machineName, syncDownLoud, syncDownStatus, ago } from '../ui.js';
import { get, post, del, isHub } from '../api.js';
import { hostAction, linkText, studioName, syncLink } from './devices.js';

const POLL_MS = 3000;
const ONLY_HUB = 'Only the hub PC can manage Rojo servers';

/** syncing, running, starting, failed, stopped: kept for pure model tests. */
export const RANK = { syncing: 0, running: 1, starting: 2, error: 3, stopped: 4, missing: 5 };

/** "~/Games/hollow-game": the home folder shortened. @param {string} p */
export function shortPath(p) {
  return String(p ?? '').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~').replace(/^\/(?:Users|home)\/[^/]+/, '~');
}
/** @param {string} p */
const lastPart = (p) => String(p ?? '').split(/[\\/]/).filter(Boolean).at(-1) ?? '';

/**
 * Pure model from GET /api/rojo/projects and /api/devices-map.
 * Only machines that host projects or may host one (hub first).
 * @param {{list: *[], map: *, hub: boolean}} o
 */
export function projectsModel({ list, map, hub }) {
  const machinesById = new Map((map?.machines ?? []).map((/** @type {*} */ m) => [m.id, m]));
  const labelOf = (/** @type {string} */ id) => machineName(machinesById.get(id)?.label, id);
  const studios = new Map((map?.studios ?? []).map((/** @type {*} */ s) => [s.id, s]));
  const copies = new Map((map?.testCopies ?? []).map((/** @type {*} */ c) => [c.target, c]));
  const projects = (list ?? []).map((/** @type {*} */ p) => {
    const entry = (map?.rojo ?? []).find((/** @type {*} */ r) => r.project === p.id);
    const leaseId = entry?.syncing?.target_studio_id ?? entry?.holder?.studioId ?? entry?.holder?.target_studio_id ?? null;
    // "Syncing" only while a window really is connected (the user 2026-12-06: Hollow read Syncing with no window): not when
    // the holding window is gone, nor while the sync is marked down, nor while its plugin isn't confirming it
    // (syncing.connected, 13ee61e); those read grey Not syncing, and a sync just picked reads Connecting.
    const link = syncLink(entry);
    const holderGone = link === 'gone';
    const holderId = leaseId && link === 'connected' && !entry?.syncDown ? leaseId : null;
    const connecting = Boolean(leaseId && link === 'connecting' && !entry?.syncDown);
    const live = p.state === 'running';
    // missing: its project file on the hub is gone (QA 2026-12-06: ui-lab-sync kept Sync); a server still running keeps its state.
    const state = p.missing && !live && p.state !== 'starting' ? 'missing'
      : p.state === 'error' ? 'error' : p.state === 'starting' ? 'starting' : live && holderId ? 'syncing' : live ? 'running' : 'stopped';
    let holder = null;
    if (holderId && state === 'syncing') {
      const at = holderId.slice(0, holderId.indexOf(':'));
      const isCopy = copies.has(holderId);
      const name = studioName({ target_studio_id: holderId, name: entry?.syncing?.name }, studios.get(holderId), map);
      holder = { id: holderId, isCopy, name: at && at !== p.machine ? `${labelOf(at)} · ${name}` : name, tip: `Syncing to ${labelOf(at)} · ${name}` };
    }
    return {
      id: p.id, name: p.name || p.id, machine: p.machine || map?.hub || 'win', port: p.port ?? null, state, detail: p.detail ?? null,
      folder: shortPath(p.folderPath), folderPath: p.folderPath ?? '', file: lastPart(p.projectPath), projectPath: p.projectPath ?? '',
      pid: p.pid ?? null, version: p.server?.serverVersion ?? null, holder, host: p.host || 'localhost',
      universeId: p.universeId ?? p.universe_id ?? null, gameName: p.gameName ?? p.game_name ?? null,
      places: Array.isArray(p.places) ? p.places : [],
      // A lease whose window is gone reads as a quiet drop too (grey Not syncing), with no Reconnect: nothing to reconnect into.
      connecting,
      syncDown: entry?.syncDown ?? (leaseId && (holderGone || link === 'unconfirmed') ? { studioId: leaseId, label: entry?.syncing?.name ?? entry?.holder?.label ?? null, retrying: false, tries: 0, needed: false, gone: holderGone } : null),
      lastSyncedAt: p.lastSyncedAt ?? entry?.lastSyncedAt ?? null,
      // When the window it syncs into started syncing it ("1 h 35 min" in Syncing to).
      since: holder ? entry?.syncing?.since ?? entry?.holder?.since ?? null : null,
    };
  });
  const order = [...machinesById.keys()].sort((a, b) => Number(b === map?.hub) - Number(a === map?.hub));
  for (const p of projects) if (!order.includes(p.machine)) order.push(p.machine);
  const machines = order.map((id) => {
    const m = machinesById.get(id);
    const mine = projects.filter((p) => p.machine === id)
      .sort((a, b) => /** @type {*} */ (RANK)[a.state] - /** @type {*} */ (RANK)[b.state] || a.name.localeCompare(b.name));
    const n = (/** @type {string} */ s) => mine.filter((p) => p.state === s).length;
    const host = m ? hostAction({ id, label: labelOf(id), machine: m }, { hub }) : null;
    return {
      id, label: labelOf(id), hub: id === map?.hub, laptop: /macbook|laptop/i.test(labelOf(id)),
      link: m?.reach ? linkText(m.reach) : '', offline: Boolean(m) && m.state !== 'connected',
      host, projects: mine,
      counts: { syncing: n('syncing'), running: n('running'), starting: n('starting'), error: n('error'), stopped: n('stopped') },
    };
  }).filter((m) => m.projects.length || m.host?.enabled);
  const all = projects;
  return {
    machines,
    stats: {
      total: all.length, syncing: all.filter((p) => p.state === 'syncing').length,
      running: all.filter((p) => p.state === 'syncing' || p.state === 'running').length,
      failed: all.filter((p) => p.state === 'error').length, version: all.find((p) => p.version)?.version ?? null,
    },
  };
}

/** A machine header's quiet summary. @param {{syncing: number, running: number, starting: number, error: number, stopped: number}} c */
export function machineSummary(c) {
  const parts = [c.syncing && `${c.syncing} syncing`, c.running && `${c.running} running`, c.starting && `${c.starting} starting`].filter(Boolean);
  if (!parts.length && !c.error) return c.stopped ? `${c.stopped} stopped` : '';
  return parts.join(' · ');
}

/**
 * The drawer's server buttons, and whether Sync › and the places show: a project whose folder is gone offers none of
 * them, only Remove.
 * @param {{state: string}} p @returns {{main: ('start'|'retry'|'restart'|'stop')[], stopAsks: boolean, sync: boolean}}
 */
export function lifecycle(p) {
  return { ...serverButtons(p), sync: p.state !== 'missing' };
}

/** @param {{state: string}} p @returns {{main: ('start'|'retry'|'restart'|'stop')[], stopAsks: boolean}} */
function serverButtons(p) {
  if (p.state === 'missing') return { main: [], stopAsks: false };
  if (p.state === 'stopped') return { main: ['start'], stopAsks: false };
  if (p.state === 'error') return { main: ['retry'], stopAsks: false };
  if (p.state === 'starting') return { main: ['stop'], stopAsks: false };
  return { main: ['restart', 'stop'], stopAsks: p.state === 'syncing' };
}
const WORD = { start: 'Start', retry: 'Retry', restart: 'Restart', stop: 'Stop' };
const routeOf = (/** @type {string} */ a) => (a === 'retry' ? 'start' : a);

const normGameKey = (/** @type {string} */ s) => String(s ?? '').toLowerCase().replace(/[\u2018\u2019']/g, "'").replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
const normFolder = (/** @type {string} */ s) => String(s ?? '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
const titleize = (/** @type {string} */ s) => String(s ?? '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).trim();

/** Parse "[Game] Dart Fishin'" → { game: "Dart Fishin'", place: "Game" }, else null. @param {string} name */
function parseBracketName(name) {
  const m = /^\[([^\]]+)\]\s+(.+)$/.exec(String(name ?? '').trim());
  if (!m) return null;
  const place = m[1].trim();
  const game = m[2].trim();
  return place && game ? { game, place } : null;
}

/**
 * Groups a machine's projects by game, recently synced first (syncTime: syncing now, then newest lastSyncedAt, then
 * never synced alphabetically); a group sits by its newest place and sorts its places the same way.
 * Multi-place games (2+ projects sharing a [Place] Game prefix, the same repo
 * folder, or the same universeId) render under one game heading; single-place
 * games render as plain rows with no group container around them.
 * @param {*[]} rows
 */
export function groupProjects(rows) {
  /** @type {Map<string, { game: string, items: { project: *, place: string|null }[] }>} */
  const buckets = new Map();
  const folderCounts = new Map();
  for (const p of rows) {
    const f = normFolder(p.folderPath);
    if (f) folderCounts.set(f, (folderCounts.get(f) ?? 0) + 1);
  }
  const add = (/** @type {string} */ key, /** @type {string} */ game, /** @type {*} */ project, /** @type {string|null} */ place) => {
    let b = buckets.get(key);
    if (!b) { b = { game, items: [] }; buckets.set(key, b); }
    b.items.push({ project, place });
  };
  for (const p of rows) {
    const parsed = parseBracketName(p.name);
    if (parsed) {
      add(`game:${normGameKey(parsed.game)}`, parsed.game, p, parsed.place);
      continue;
    }
    const f = normFolder(p.folderPath);
    if (f && (folderCounts.get(f) ?? 0) >= 2) {
      const folderName = lastPart(p.folderPath).replace(/[-_]+/g, ' ').trim() || p.name;
      const stem = String(p.file ?? '').replace(/\.project\.json$/i, '');
      const place = stem && stem.toLowerCase() !== 'default' ? titleize(stem) : p.name;
      add(`game:${normGameKey(folderName)}`, folderName, p, place);
      continue;
    }
    if (p.universeId) {
      add(`univ:${p.universeId}`, p.gameName || p.name, p, p.name);
      continue;
    }
    add(`single:${p.id}`, p.name, p, null);
  }
  const out = [];
  for (const b of buckets.values()) {
    if (b.items.length >= 2) {
      const items = b.items.map((x) => ({ project: x.project, label: x.place || x.project.name, t: syncTime(x.project) })).sort(bySync);
      out.push({ kind: 'group', sortKey: b.game, t: items[0].t, game: b.game, items: items.map(({ project, label }) => ({ project, label })) });
    } else {
      const only = b.items[0];
      out.push({ kind: 'single', sortKey: b.game, t: syncTime(only.project), project: only.project, label: only.project.name });
    }
  }
  out.sort((a, b) => bySync({ t: a.t, label: a.sortKey }, { t: b.t, label: b.sortKey }));
  return out;
}

/**
 * Recently synced first (the user 2026-12-06: "sort them by recently synced too"): a project syncing now is newest, then
 * its lastSyncedAt (kept by the gateway across restarts), and a project never synced is 0, so those come last.
 * @param {{state?: string, lastSyncedAt?: string|null}} p @returns {number}
 */
export function syncTime(p) {
  return p.state === 'syncing' ? Infinity : Date.parse(p.lastSyncedAt ?? '') || 0;
}

/** Newest sync first, then alphabetical (never-synced ones all tie at 0). @param {{t: number, label: string}} a @param {{t: number, label: string}} b */
function bySync(a, b) {
  return Number(b.t > a.t) - Number(b.t < a.t) || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
}

/**
 * The drawer's one grey line (the user 2026-12-07): its git branch · when it last synced, and its port only when the server
 * failed (that is when the port matters). info is GET /rojo/projects/:id/info; null while it loads.
 * @param {*} p @param {*} info @returns {string}
 */
export function infoLine(p, info) {
  const synced = info?.lastSyncedAt ?? p.lastSyncedAt ?? null;
  const when = synced ? ago(synced) : null;
  const port = info?.port ?? p.port ?? null;
  return [
    info?.branch ?? null,
    p.state === 'syncing' ? null : when ? (when === 'now' ? 'synced just now' : `synced ${when} ago`) : 'never synced',
    p.state === 'error' && port ? `port ${port}` : null,
  ].filter(Boolean).join(' · ');
}

/** A log line "[2026-…T03:10:04.511Z] text". @param {string} line */
export function logLine(line) {
  const m = /^\[(\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)[^\]]*)\]\s?(.*)$/.exec(String(line));
  return m ? { time: m[2], text: m[3], bad: /\b(error|failed|panic)\b/i.test(m[3]) } : { time: '', text: String(line), bad: /\b(error|failed|panic)\b/i.test(String(line)) };
}

/**
 * A project row's refusal: one plain line, and the gateway's own words (with its "(fixed in code: ...)" rule) under
 * Technical, as the Devices panels show them. @param {*} e @param {string} [fallback] @returns {{text: string, technical: string|null}}
 */
export function rowError(e, fallback = 'That did not work.') {
  const { text, technical } = describeError(e, fallback);
  return { text, technical };
}

/**
 * How long a window has synced, short: "1 min", "1 h 35 min", "2 h". since is an ISO time or epoch ms.
 * @param {string|number|null|undefined} since @param {number} [now] @returns {string}
 */
export function syncedFor(since, now = Date.now()) {
  const t = typeof since === 'number' ? since : Date.parse(since ?? '');
  if (!Number.isFinite(t)) return '';
  const min = Math.max(1, Math.round((now - t) / 60000));
  const hours = Math.floor(min / 60);
  const rest = min % 60;
  return hours ? (rest ? `${hours} h ${rest} min` : `${hours} h`) : `${min} min`;
}

/**
 * The inspector's title for a place of a game: "[Game] Dart Fishin'" → { title: "Dart Fishin'", place: "Game" }; a
 * plain project keeps its name. @param {string} name @returns {{title: string, place: string|null}}
 */
export function placeTitle(name) {
  const parsed = parseBracketName(name);
  return parsed ? { title: parsed.game, place: parsed.place } : { title: String(name ?? ''), place: null };
}

/**
 * A row's grey state word, and its tone (colour only where the user must act: red Failed, amber Folder missing or a loud
 * dropped sync). @param {*} p @returns {{word: string, tone: ''|'crit'|'warn', tip: string|null}}
 */
export function stateWord(p) {
  const sd = p.syncDown;
  const where = sd ? sd.label || sd.studioId || 'its window' : '';
  if (p.state === 'error') return { word: 'Failed', tone: 'crit', tip: p.detail ?? null };
  if (sd && syncDownLoud(sd)) return { word: syncDownStatus(sd, where).word, tone: 'warn', tip: syncDownStatus(sd, where).tip };
  if (p.state === 'missing') return { word: 'Folder missing', tone: 'warn', tip: 'Its project file is gone from disk' };
  if (sd && p.state !== 'syncing') return { word: syncDownStatus(sd, where).word, tone: '', tip: syncDownStatus(sd, where).tip };
  if (p.connecting && p.state === 'running') return { word: 'Connecting…', tone: '', tip: 'Waiting for the window to confirm the sync' };
  const WORDS = { syncing: 'Syncing', starting: 'Starting', running: 'Running', stopped: 'Stopped' };
  return { word: /** @type {*} */ (WORDS)[p.state] ?? 'Stopped', tone: '', tip: null };
}

/** The inspector's Recent log: this many newest lines; the rest in Log. */
const INSPECTOR_LOG_LINES = 4;
const INFO_REFRESH_MS = 60_000;
const LOG_REFRESH_MS = 15_000;

/** @param {*} ctx */
export async function mount(ctx) {
  ctx.setTitle('Projects');
  const view = ctx.view();
  const root = h('div', { class: 'pj-page' });
  render(view, root);
  const hub = isHub();

  /** @type {*[]|null} */ let list = null;
  /** @type {*} */ let map = null;
  /** @type {string|null} */ let error = null;
  let filter = 'all';
  /** @type {string|null} The project the inspector shows (#/projects/<id> opens it); none on plain #/projects. */
  let openId = ctx.rest?.[0] ? decodeURIComponent(ctx.rest[0]) : null;
  /** @type {Map<string, string>} */ const busyById = new Map();
  /** @type {Set<string>} */ const openingPlaces = new Set();
  /** @type {null|{id: string, kind: 'stop'|'remove'}} */ let ask = null;
  /** @type {Map<string, {text: string, technical: string|null}>} */ const rowErrors = new Map();
  /** @type {Map<string, {at: number, info: *}>} Each project's branch and last sync (GET info), for the Branch column. */ const infoById = new Map();
  /** @type {Set<string>} */ const infoLoading = new Set();
  /** @type {Map<string, {at: number, lines: string[]}>} The open project's newest server log lines. */ const logsById = new Map();
  /** @type {Set<string>} */ const logsLoading = new Set();
  let lastSig = '';
  let alive = true;

  const redraw = () => { lastSig = ''; draw(); };

  function drawActions() {
    render(ctx.actions(),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Filter projects' },
        h('button', { class: filter === 'all' ? 'on' : null, 'aria-pressed': String(filter === 'all'), onclick: () => { filter = 'all'; drawActions(); redraw(); } }, 'All'),
        h('button', { class: filter === 'active' ? 'on' : null, 'aria-pressed': String(filter === 'active'), onclick: () => { filter = 'active'; drawActions(); redraw(); } }, 'Active')));
  }
  drawActions();

  async function refresh() {
    try {
      const [l, m] = await Promise.all([get('/rojo/projects'), get('/devices-map').catch(() => null)]);
      list = l?.projects ?? []; map = m; error = null;
    } catch (e) {
      error = e?.status === 401 ? 'Open the dashboard from the app to see projects.' : 'Could not read projects.';
    }
    if (alive) draw();
  }

  /** @param {*} p @param {string} action */
  async function runServer(p, action) {
    busyById.set(p.id, action);
    ask = null;
    rowErrors.delete(p.id);
    redraw();
    try {
      await post(`/rojo/projects/${encodeURIComponent(p.id)}/${routeOf(action)}`, {});
      showToast(action === 'stop' ? `Stopped ${p.name}` : action === 'restart' ? `Restarted ${p.name}` : `Started ${p.name}`);
      notifyShell();
    } catch (e) {
      rowErrors.set(p.id, rowError(e));
    } finally {
      busyById.delete(p.id);
      lastSig = '';
      await refresh();
    }
  }

  /** Reconnect a dropped sync into the window it was in (the user 2026-12-06: one click, no warning). @param {*} p @param {string} studioId */
  async function reconnect(p, studioId) {
    busyById.set(p.id, 'reconnect');
    rowErrors.delete(p.id);
    redraw();
    try {
      await post(`/rojo/projects/${encodeURIComponent(p.id)}/sync`, { action: 'move', target_studio_id: studioId });
      showToast(`Syncing ${p.name}`);
      notifyShell();
    } catch (e) {
      rowErrors.set(p.id, rowError(e));
    } finally {
      busyById.delete(p.id);
      lastSig = '';
      await refresh();
    }
  }

  /** @param {*} p */
  async function removeProject(p) {
    busyById.set(p.id, 'remove');
    ask = null;
    rowErrors.delete(p.id);
    redraw();
    try {
      await del(`/rojo/projects/${encodeURIComponent(p.id)}`);
      showToast(`Removed ${p.name}`);
      notifyShell();
      if (openId === p.id) select(null);
    } catch (e) {
      rowErrors.set(p.id, rowError(e));
    } finally {
      busyById.delete(p.id);
      lastSig = '';
      await refresh();
    }
  }

  /** The Branch column and the inspector's grey line: each project's info, read once a minute. @param {string} id */
  async function loadInfo(id) {
    if (infoLoading.has(id)) return;
    infoLoading.add(id);
    let info = null;
    try { info = await get(`/rojo/projects/${encodeURIComponent(id)}/info`); } catch { info = null; }
    infoById.set(id, { at: Date.now(), info });
    infoLoading.delete(id);
    if (alive) redraw();
  }

  /** The inspector's Recent log: the open project's newest server log lines. @param {string} id */
  async function loadLogs(id) {
    if (logsLoading.has(id)) return;
    logsLoading.add(id);
    let lines = [];
    try { lines = (await get(`/rojo/projects/${encodeURIComponent(id)}/logs`))?.lines ?? []; } catch { lines = []; }
    logsById.set(id, { at: Date.now(), lines });
    logsLoading.delete(id);
    if (alive && openId === id) redraw();
  }

  /** Open folder: its folder in Explorer or Finder on the machine that hosts it. @param {*} p */
  async function revealFolder(p) {
    busyById.set(p.id, 'reveal');
    rowErrors.delete(p.id);
    redraw();
    try {
      const res = await post(`/rojo/projects/${encodeURIComponent(p.id)}/reveal`, {});
      showToast(res?.machine && res.machine !== map?.hub ? `Opened on ${machineName(res.machine)}` : 'Opened the folder');
    } catch (e) {
      rowErrors.set(p.id, rowError(e, 'Could not open the folder.'));
    } finally {
      busyById.delete(p.id);
      redraw();
    }
  }

  /** @param {*} p @param {*} pl */
  async function openPlace(p, pl) {
    const key = `${p.id}:${pl.placeId}`;
    if (openingPlaces.has(key)) return;
    openingPlaces.add(key);
    rowErrors.delete(p.id);
    redraw();
    try {
      const res = await post(`/rojo/projects/${encodeURIComponent(p.id)}/open`, { placeId: pl.placeId });
      const plName = res?.name || pl.name || `Place ${pl.placeId}`;
      if (res?.outcome === 'already_open' && res.target_studio_id) {
        showToast(`${plName} is already open`);
        ctx.jumpTo(`#/devices/window/${encodeURIComponent(res.target_studio_id)}`, { fromLabel: `${p.name} · Projects`, fromHash: `#/projects/${encodeURIComponent(p.id)}` });
      } else {
        showToast(res?.message || `Opening ${plName} in Studio…`);
      }
      notifyShell();
    } catch (e) {
      rowErrors.set(p.id, rowError(e, 'Could not open in Studio.'));
    } finally {
      openingPlaces.delete(key);
      lastSig = '';
      await refresh();
    }
  }

  /** Show a project in the inspector (null closes it); the hash follows so a reload keeps it. @param {string|null} id */
  function select(id) {
    openId = id;
    if (ask && ask.id !== openId) ask = null;
    const hash = openId ? `#/projects/${encodeURIComponent(openId)}` : '#/projects';
    if (location.hash !== hash) history.replaceState(null, '', hash);
    if (openId) logsById.delete(openId); // its log read fresh each time it opens
    redraw();
  }

  function draw() {
    if (!list) { render(root, h('div', { class: 'empty' }, error ?? 'Loading…')); return; }
    const model = projectsModel({ list, map, hub });
    const now = Date.now();
    for (const m of model.machines) {
      for (const p of m.projects) {
        const known = infoById.get(p.id);
        if (p.state !== 'missing' && (!known || now - known.at > INFO_REFRESH_MS)) void loadInfo(p.id);
      }
    }
    const open = model.machines.flatMap((m) => m.projects).find((p) => p.id === openId) ?? null;
    if (open) {
      const logs = logsById.get(open.id);
      if (!logs || now - logs.at > LOG_REFRESH_MS) void loadLogs(open.id);
    }
    const sig = JSON.stringify([
      filter, openId, model.stats,
      model.machines.map((m) => [m.id, m.projects.map((p) => [p.id, p.state, p.holder?.id, p.connecting, p.syncDown?.retrying, p.syncDown?.tries, p.syncDown?.needed, p.places.map((pl) => [pl.placeId, pl.name, pl.open, pl.openOnHub, pl.starting, pl.windows?.[0]?.target_studio_id])])]),
      [...busyById], [...openingPlaces], ask, [...rowErrors], [...infoById].map(([id, x]) => [id, x.info?.branch ?? null, x.info?.lastSyncedAt ?? null]),
      open ? logsById.get(open.id)?.lines ?? null : null,
      Math.floor(now / 60000), // "1 h 35 min" and "synced N min ago" move once a minute
    ]);
    if (sig === lastSig) return;
    lastSig = sig;

    if (!model.machines.length) {
      render(root, h('div', { class: 'empty' }, 'No Rojo projects yet.'));
      return;
    }

    // Each row says its own state, so no totals; only failures get a line (the user 2026-12-06: no repeated counts).
    const strip = model.stats.failed ? h('div', { class: 'pj-strip' },
      h('span', { class: 'stat crit' }, h('span', { class: 'dot bad' }), h('b', null, String(model.stats.failed)), ' failed')) : null;

    /** @type {Map<string, {game: string|null, label: string}>} */ const names = new Map();
    const cards = model.machines.map((m) => {
      let rows = [...m.projects];
      if (filter === 'active') rows = rows.filter((p) => p.state !== 'stopped' && p.state !== 'missing');
      const entries = groupProjects(rows);
      for (const e of entries) {
        if (e.kind === 'group') for (const it of e.items) names.set(it.project.id, { game: e.game, label: it.label });
        else names.set(e.project.id, { game: null, label: e.label });
      }
      const addBtn = m.host?.enabled
        // "Add project" with a plus (the user 2026-12-06: "make this button add project"), the same words everywhere it shows.
        ? h('button', { class: `btn small${m.projects.length ? ' primary' : ''}`, onclick: () => ctx.navigate(m.host.href) }, icon('plus'), 'Add project')
        : null;
      if (!entries.length) {
        // A machine with none: one slim card.
        return h('section', { class: 'card pj-machine pj-empty', 'aria-label': m.label },
          icon(m.laptop ? 'laptop' : 'monitor'),
          h('h2', null, m.label),
          h('span', { class: 'muted' }, filter === 'active' && m.projects.length ? 'No active projects here.' : 'No projects hosted here yet.'),
          h('div', { class: 'm-acts' }, addBtn));
      }
      return h('section', { class: 'card pj-machine', 'aria-label': m.label },
        h('div', { class: 'pj-mhead' },
          icon(m.laptop ? 'laptop' : 'monitor'),
          h('h2', null, m.label),
          m.hub ? h('span', { class: 'tag' }, 'Hub') : null,
          h('div', { class: 'm-acts' }, addBtn)),
        h('div', { class: 'pj-cols', 'aria-hidden': 'true' },
          h('span', null, 'Project'), h('span', { class: 'pj-c-sync' }, 'Syncing to'), h('span', { class: 'pj-c-branch' }, 'Branch'), h('span', { class: 'pj-c-state' }, 'State')),
        h('ul', { class: 'pj-list' }, entries.map((entry) => (entry.kind === 'group'
          ? h('li', { class: 'pj-group', 'data-game': entry.game },
            // The game title has no icon; each place inside keeps the folder icon like any project row (the user 2026-12-06).
            h('div', { class: 'pj-ghead' }, h('span', null, entry.game)),
            h('ul', { class: 'pj-glist' }, entry.items.map((it) => listRow(it.project, it.label, now))))
          : listRow(entry.project, entry.label, now)))));
    });

    render(root, h('div', { class: `pj-split${open ? ' has-ins' : ''}` },
      h('div', { class: 'pj-listcol' }, h('div', { class: 'pj-in' }, strip, ...cards)),
      open ? inspector(open, names.get(open.id) ?? null, model, now) : null));
  }

  /** One row of the table: name, the window it syncs to, its branch, its state. A click shows it in the inspector. */
  function listRow(/** @type {*} */ p, /** @type {string} */ label, /** @type {number} */ now) {
    const st = stateWord(p);
    const branch = p.state === 'missing' ? null : infoById.get(p.id)?.info?.branch ?? null;
    const sd = p.syncDown;
    const syncCell = p.holder
      ? [rojoMark(12), h('span', { class: 'pj-win' }, p.holder.name), p.since ? h('span', { class: 'pj-dur' }, `· ${syncedFor(p.since, now)}`) : null]
      : p.connecting ? [h('span', { class: 'pj-none' }, 'Connecting…')]
        : sd && p.state !== 'missing' ? [h('span', { class: 'pj-none' }, `Last in ${sd.label || sd.studioId || 'its window'}`)]
          : [h('span', { class: 'pj-none' }, '—')];
    const isOpen = openId === p.id;
    return h('li', {
      class: `pj-item${p.state === 'stopped' || p.state === 'missing' ? ' stopped' : ''}${p.holder ? ' live' : ''}${isOpen ? ' open' : ''}${st.tone ? ` ${st.tone}` : ''}`,
      'data-project': p.id,
    },
    h('button', {
      class: 'pj-row', type: 'button', 'aria-pressed': String(isOpen),
      title: p.folderPath || p.projectPath || null,
      onclick: () => select(isOpen ? null : p.id),
    },
    h('span', { class: 'pj-c-name' }, icon('folder'), h('span', { class: 'pj-name' }, label)),
    h('span', { class: 'pj-c-sync', title: p.holder?.tip ?? null }, ...syncCell),
    h('span', { class: 'pj-c-branch' }, branch ?? '—'),
    h('span', { class: `pj-c-state pj-row-st${st.tone ? ` ${st.tone}` : ''}`, 'data-tip': st.tip }, st.tone ? h('span', { class: `dot ${st.tone === 'crit' ? 'bad' : 'warn'}` }) : null, st.word)));
  }

  /** The docked inspector: the open project's sync, its buttons, places, recent log and Technical. */
  function inspector(/** @type {*} */ p, /** @type {{game: string|null, label: string}|null} */ named, /** @type {*} */ model, /** @type {number} */ now) {
    const busy = busyById.get(p.id) ?? null;
    const lc = lifecycle(p);
    const sd = p.syncDown;
    const st = stateWord(p);
    const rowErr = rowErrors.get(p.id) ?? null;
    const info = infoById.get(p.id)?.info ?? null;
    const machine = model.machines.find((/** @type {*} */ m) => m.id === p.machine);
    const t = named?.game ? { title: named.game, place: named.label } : placeTitle(p.name);
    const back = { fromLabel: `${p.name} · Projects`, fromHash: `#/projects/${encodeURIComponent(p.id)}` };

    // The sync: the window it syncs into, or why it doesn't, and its one grey line (branch · synced N min ago).
    let top;
    if (p.state === 'missing') {
      top = h('div', { class: 'pj-sb-top' }, h('div', { class: 'pj-sb-meta' }, h('b', null, 'Folder missing'), h('span', null, p.folder || 'Its project file is gone from disk')));
    } else if (p.holder) {
      top = h('div', { class: 'pj-sb-top' }, rojoMark(16),
        h('div', { class: 'pj-sb-meta' }, h('b', null, p.holder.name), h('span', null, [p.holder.isCopy ? 'Test copy' : 'Studio window', p.since ? syncedFor(p.since, now) : null].filter(Boolean).join(' · '))),
        h('button', {
          class: 'btn small', type: 'button', title: p.holder.tip,
          onclick: () => ctx.jumpTo(`#/devices/${p.holder.isCopy ? 'copy' : 'window'}/${encodeURIComponent(p.holder.id)}`, back),
        }, 'Window ›'));
    } else if (p.state === 'error') {
      top = h('div', { class: 'pj-sb-top' }, h('div', { class: 'pj-sb-meta' }, h('b', { class: 'crit' }, 'Rojo failed to start'), p.detail ? h('span', null, p.detail) : null));
    } else if (sd) {
      const loud = syncDownLoud(sd);
      const where = sd.label || sd.studioId || 'its window';
      top = h('div', { class: 'pj-sb-top' },
        h('div', { class: 'pj-sb-meta' }, h('b', { class: loud ? 'warn' : null }, sd.retrying ? `Reconnecting to ${where}…` : `Last in ${where}`), loud ? h('span', null, syncDownStatus(sd, where).tip) : null),
        sd.retrying || sd.gone || !hub ? null : h('button', {
          class: 'btn small', type: 'button', disabled: busy === 'reconnect' || p.state !== 'running',
          onclick: () => void reconnect(p, sd.studioId),
        }, busy === 'reconnect' ? 'Reconnecting…' : 'Reconnect'));
    } else {
      top = h('div', { class: 'pj-sb-top' }, h('div', { class: 'pj-sb-meta' }, h('b', { class: 'quiet' }, p.connecting ? 'Connecting…' : p.state === 'stopped' ? 'Server stopped' : 'No window yet'), h('span', null, p.state === 'stopped' ? 'Start it, then pick a window from Sync ›' : 'Pick one from Sync ›')));
    }
    const line = p.state === 'missing' ? '' : infoLine(p, info);
    const syncBox = h('div', { class: 'pj-sb' }, top, line ? h('div', { class: 'pj-sb-facts pj-d-info' }, line) : null);

    const askBar = ask && ask.id === p.id ? (ask.kind === 'stop'
      ? h('div', { class: 'inline-ask pj-ask' },
        h('p', null, h('b', null, `Stop ${p.name}?`), p.holder ? ` Syncing into ${p.holder.name}.` : ''),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small warn', onclick: () => void runServer(p, 'stop') }, 'Stop server'),
          h('button', { class: 'btn small', onclick: () => { ask = null; redraw(); } }, 'Keep running')))
      : h('div', { class: 'inline-ask bad pj-ask' },
        h('p', null, h('b', null, `Remove ${p.name} from RAG?`), ' Its files on disk are not touched.'),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small danger', onclick: () => void removeProject(p) }, 'Remove'),
          h('button', { class: 'btn small', onclick: () => { ask = null; redraw(); } }, 'Cancel')))) : null;

    const actions = h('div', { class: 'pj-acts' },
      h('div', { class: 'pj-act-row' },
        lc.main.map((a) => h('button', {
          class: `btn small${a === 'start' || a === 'retry' ? ' primary' : ''}`,
          disabled: Boolean(busy) || !hub,
          'data-tip': !hub ? ONLY_HUB : null,
          onclick: () => {
            if (a === 'stop' && lc.stopAsks) { ask = { id: p.id, kind: 'stop' }; redraw(); }
            else void runServer(p, a);
          },
        }, busy === a ? `${WORD[a]}…` : WORD[a])),
        !lc.sync ? null : h('button', {
          class: 'btn small', title: 'Manage sync on Devices',
          onclick: () => ctx.jumpTo(`#/devices/rojo/${encodeURIComponent(p.id)}`, back),
        }, 'Sync ›')),
      h('div', { class: 'pj-act-row' },
        p.state === 'missing' ? null : h('button', {
          class: 'btn small', type: 'button', disabled: Boolean(busy) || !hub,
          'data-tip': !hub ? 'Only the hub PC can open project folders' : null,
          title: hub ? p.folderPath || null : null,
          onclick: () => void revealFolder(p),
        }, busy === 'reveal' ? 'Opening…' : 'Open folder'),
        h('button', { class: 'btn small', type: 'button', onclick: () => { location.hash = `#/rojo-log/${encodeURIComponent(p.id)}`; } }, 'Log'),
        hub ? h('button', {
          class: 'btn small ghost pj-rm', disabled: Boolean(busy),
          onclick: () => { ask = { id: p.id, kind: 'remove' }; redraw(); },
        }, 'Remove') : null),
      askBar,
      rowErr ? h('div', { class: 'pj-err' }, rowErr.text,
        rowErr.technical ? h('details', { class: 'tech-fold' }, h('summary', null, 'Technical ▸'), h('p', { class: 'mono' }, rowErr.technical)) : null) : null);

    const places = lc.sync && p.places.length ? h('section', { class: 'pj-sec' },
      h('h3', { class: 'pj-sec-t' }, 'Places'),
      h('ul', { class: 'pj-places' }, p.places.map((/** @type {*} */ pl) => {
        const win = pl.windows?.[0] ?? null;
        const isOpenPlace = Boolean(pl.openOnHub || (pl.open && win?.target_studio_id));
        const isStarting = Boolean(pl.starting) || openingPlaces.has(`${p.id}:${pl.placeId}`);
        const plName = pl.name || `Place ${pl.placeId}`;
        return h('li', { class: 'pj-place-row', 'data-place': String(pl.placeId) },
          icon('studio'),
          h('span', { class: 'pj-pl-nm' }, plName),
          h('span', { class: 'pj-pl-r' },
            isOpenPlace && win?.target_studio_id
              ? [
                win.target_studio_id === p.holder?.id
                  ? h('span', { class: 'pj-pl-st' }, rojoMark(11), ' Syncing')
                  : h('span', { class: 'pj-pl-st' }, !pl.openOnHub && win.machineLabel ? `Open · ${machineName(win.machineLabel)}` : 'Open'),
                h('button', {
                  class: 'btn small', type: 'button',
                  title: `Jump to ${win.name || plName}${win.machineLabel ? ` on ${machineName(win.machineLabel)}` : ''}`,
                  onclick: () => ctx.jumpTo(`#/devices/window/${encodeURIComponent(win.target_studio_id)}`, back),
                }, 'Window ›'),
              ]
              : isStarting
                ? h('button', { class: 'btn small', type: 'button', disabled: true }, 'Opening…')
                : h('button', {
                  class: 'btn small', type: 'button', disabled: !hub,
                  'data-tip': !hub ? ONLY_HUB : null,
                  onclick: () => void openPlace(p, pl),
                }, 'Open in Studio')));
      }))) : null;

    const logLines = (logsById.get(p.id)?.lines ?? []).slice(-INSPECTOR_LOG_LINES).map(logLine);
    const recent = p.state === 'missing' ? null : h('section', { class: 'pj-sec' },
      h('div', { class: 'pj-sec-head' },
        h('h3', { class: 'pj-sec-t' }, 'Recent log'),
        h('a', { class: 'pj-more', href: `#/rojo-log/${encodeURIComponent(p.id)}` }, 'Full log ›')),
      h('div', { class: 'pj-logpeek' }, logLines.length
        ? logLines.map((l) => h('div', { class: `pj-logl${l.bad ? ' bad' : ''}` }, h('span', { class: 'pj-logt' }, l.time), h('span', null, l.text)))
        : h('div', { class: 'pj-logl pj-none' }, logsById.has(p.id) ? 'Nothing logged yet' : 'Loading…')));

    const tech = [
      ['Folder', p.folderPath], ['Project file', p.projectPath], ['Port', p.port], ['Process', p.pid], ['Rojo', p.version], ['Id', p.id],
    ].filter(([, v]) => v != null && v !== '');

    return h('aside', { class: 'pj-ins', 'data-project': p.id, 'aria-label': `${p.name} details` },
      h('div', { class: 'pj-ins-head' },
        h('div', { class: 'pj-ins-title' },
          h('h2', null, t.title, t.place ? h('span', { class: 'tag' }, t.place) : null),
          h('div', { class: 'pj-ins-sub' }, [machine?.label ?? machineName(p.machine), st.word].join(' · '))),
        h('button', { class: 'pj-ins-x', type: 'button', 'aria-label': 'Close', title: 'Close', onclick: () => select(null) }, icon('close'))),
      syncBox,
      actions,
      places,
      recent,
      tech.length ? h('details', { class: 'tech-fold pj-tech' }, h('summary', null, 'Technical ▸'),
        h('dl', null, tech.map(([k, v]) => [h('dt', null, k), h('dd', { class: 'mono' }, String(v))]))) : null);
  }

  const onSubroute = (/** @type {*} */ e) => {
    if (e.detail?.tab === 'projects') {
      openId = e.detail.rest?.[0] ? decodeURIComponent(e.detail.rest[0]) : null;
      redraw();
    }
  };
  window.addEventListener('rag:subroute', onSubroute);
  const onKey = (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Escape' && openId && !document.querySelector('.wdlg')) select(null); };
  window.addEventListener('keydown', onKey);

  const stop = poll(refresh, POLL_MS);
  return () => { alive = false; stop(); window.removeEventListener('rag:subroute', onSubroute); window.removeEventListener('keydown', onKey); render(ctx.actions()); };
}
