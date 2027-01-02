// @ts-check
// Projects, the Split inspector (the user 2026-12-07 picked direction A): a table per machine (Project, Syncing to, Branch,
// State), grouped by game when a game has multiple places (single-place games stay plain rows), and a docked inspector
// for the project picked in it, the same inspector Devices opens (projectPanel.js). Grey when fine; red only when it failed, amber only where the user must act. Follow docs/DESIGN.md.
import { h, render, icon, rojoMark, poll, describeError, machineName, machineIconName, segmented, showToast, syncDownLoud, syncDownStatus, ago, problemIcon, problemOf, panelRoute, localClock, localizeTimes } from '../ui.js';
import { get, getShared, peekShared, post, can } from '../api.js';
import { hostAction, linkText, studioName, syncLink, syncChoices, choiceSub, syncAsk, syncRefusal, holderDownLine } from './devices.js';
import { projectPanel, projectInfo, onProjectInfo } from './projectPanel.js';

const POLL_MS = 3000;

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
    // "Syncing" only while a window really is connected (the user 2026-12-06: Hollow Game read Syncing with no window): not when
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
      holder = { id: holderId, isCopy, name: at && at !== p.machine ? `${labelOf(at)} · ${name}` : name, where: at ? `${labelOf(at)} · ${name}` : name, tip: `Syncing to ${labelOf(at)} · ${name}` };
    }
    return {
      id: p.id, name: p.name || p.id, machine: p.machine || map?.hub || '', port: p.port ?? null, state, detail: p.detail ?? null,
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
      id, label: labelOf(id), hub: id === map?.hub, laptop: machineIconName((map?.machines ?? []).find((/** @type {*} */ x) => x.id === id)) === 'laptop',
      link: m?.reach ? linkText(m.reach) : '', known: Boolean(m), offline: Boolean(m) && m.state !== 'connected',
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
 * The inspector's server buttons, and whether Synced window and the places show: a project whose folder is gone offers none of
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

/** A log line "[2026-…T03:10:04.511Z] text", its time in the viewer's own time (ui.js localClock). @param {string} line */
export function logLine(line) {
  const m = /^\[(\d{4}-\d\d-\d\dT[^\]]*)\]\s?(.*)$/.exec(String(line));
  const text = m ? localizeTimes(m[2], m[1]) : String(line);
  return { time: m ? localClock(m[1]) : '', text, bad: /\b(error|failed|panic)\b/i.test(text) };
}

/**
 * A project row's refusal: one plain line. The gateway's own words (with its "(fixed in code: ...)" rule) are never
 * shown (the user 2026-12-15: "remove technical stuff"). @param {*} e @param {string} [fallback] @returns {{text: string}}
 */
export function rowError(e, fallback = 'That did not work.') {
  return { text: describeError(e, fallback).text };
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
 * A row's state word, its problem (key, ui.js PROBLEMS) and level, the same as Devices (the user 2026-12-07: "the error
 * icons on everything should describe the error a bit and be unique to each error"): critical (red: Failed, Folder
 * missing), needs (amber: a loud dropped sync), fixing (grey: reconnecting, or paused for Play), else fine. Its sentence
 * (tip) shows in the side panel, never on hover. tone stays for callers that colour a word.
 * @param {*} p @returns {{word: string, state?: string, tone: ''|'warn'|'crit', key: string|null, level: 'fine'|'fixing'|'needs'|'critical', tip: string|null}}
 */
export function stateWord(p) {
  const sd = p.syncDown;
  const where = sd ? sd.label || sd.studioId || 'its window' : '';
  const of = (/** @type {string} */ key) => ({ key, level: /** @type {'fixing'|'needs'|'critical'} */ (problemOf(key).level) });
  if (p.state === 'error') return { word: 'Failed', tone: 'crit', ...of('rojoFailed'), tip: p.detail ?? null };
  if (sd && syncDownLoud(sd)) { const s = syncDownStatus(sd, where); return { word: s.word, tone: 'warn', ...of(s.key), tip: s.tip }; }
  if (p.state === 'missing') return { word: 'Folder missing', tone: 'crit', ...of('folderMissing'), tip: 'Its project file is gone from disk' };
  if (sd && p.state !== 'syncing') {
    const s = syncDownStatus(sd, where);
    return sd.retrying ? { word: s.word, tone: '', ...of(s.key), tip: s.tip } : { word: s.word, state: 'notSyncing', tone: '', key: null, level: 'fine', tip: s.tip };
  }
  if (p.connecting && p.state === 'running') return { word: 'Connecting…', state: 'connecting', tone: '', key: null, level: 'fine', tip: 'Waiting for the window to confirm the sync' };
  const WORDS = { syncing: 'Syncing', starting: 'Starting', running: 'Not syncing', stopped: 'Stopped' };
  return { word: /** @type {*} */ (WORDS)[p.state] ?? 'Stopped', state: /** @type {*} */ (WORDS)[p.state] ? p.state : 'stopped', tone: '', key: null, level: 'fine', tip: null };
}

/** @param {*} ctx */
export async function mount(ctx) {
  ctx.setTitle('Projects');
  const view = ctx.view();
  const root = h('div', { class: 'pj-page' });
  render(view, root);
  const hub = can('devices.canManageRojo'); // the hub, or a device it gave this

  /** @type {*[]|null} */ let list = null;
  /** @type {*} */ let map = null;
  /** @type {string|null} */ let error = null;
  let filter = 'all';
  let alive = true;
  let lastListSig = '';
  let lastPanelSig = '';
  let infoRaf = 0;
  /** @type {HTMLElement|null} */ let splitEl = null;
  /** @type {HTMLElement|null} */ let listInEl = null;
  /** @type {HTMLElement|null} */ let insSlotEl = null;
  /** O(1) row index so opening/closing a project inspector never scans all .pj-item nodes. @type {Map<string, {li: HTMLElement, btn: HTMLElement}>} */
  const rowElById = new Map();
  /** @type {string|null} */ let activeOpenId = null;

  const redraw = () => { lastPanelSig = ''; draw(); };
  const redrawAll = () => { lastListSig = ''; lastPanelSig = ''; draw(); };
  // The inspector, shared with Devices (projectPanel.js): #/projects/<id> opens it; none on plain #/projects.
  const panel = projectPanel({
    ctx, hub,
    lib: { projectsModel, lifecycle, infoLine, logLine, syncedFor, placeTitle, stateWord, rowError, syncChoices, choiceSub, syncAsk, syncRefusal, holderDownLine },
    onChange: () => { if (alive) redraw(); },
    onClose: () => select(null),
    onMutate: () => refresh(),
    back: (p) => ({ fromLabel: `${p.name} · Projects`, fromHash: `#/projects/${encodeURIComponent(p.id)}` }),
  });
  if (ctx.rest?.[0]) panel.open(decodeURIComponent(ctx.rest[0]));
  const offInfo = onProjectInfo(() => {
    if (!alive || infoRaf) return;
    infoRaf = requestAnimationFrame(() => { infoRaf = 0; if (alive) draw(); });
  });

  /** The machines the Studio plugin is being installed on, and what went wrong on each. */
  const installing = new Set();
  const installFailed = /** @type {Map<string, string>} */ (new Map());

  /** "Install Studio plugin" on a machine's card: where every "install the plugin from the Projects page" message leads. @param {*} m */
  async function installPlugin(m) {
    installing.add(m.id); installFailed.delete(m.id); redrawAll();
    try {
      await post('/rojo/plugin/install', { machine: m.id });
      showToast(`Studio plugin installed on ${m.label}. Restart Studio there to load it.`);
    } catch (e) { installFailed.set(m.id, `Studio plugin not installed: ${describeError(e, 'Could not install the plugin.').text}`); }
    installing.delete(m.id);
    if (alive) redrawAll();
  }
  const installButton = (/** @type {*} */ m) => (hub && m.known && !m.offline
    ? h('button', { class: 'btn small', disabled: installing.has(m.id), onclick: () => void installPlugin(m) }, installing.has(m.id) ? 'Installing…' : 'Install Studio plugin') : null);
  const installError = (/** @type {*} */ m) => (installFailed.has(m.id) ? h('div', { class: 'pj-err pj-merr', role: 'alert' }, installFailed.get(m.id)) : null);

  function drawActions() {
    render(ctx.actions(),
      segmented([{ id: 'all', label: 'All' }, { id: 'active', label: 'Active' }], filter, (id) => { filter = /** @type {*} */ (id); drawActions(); redrawAll(); }, { label: 'Filter projects' }));
  }
  drawActions();

  async function refresh() {
    try {
      // A map that can't be read this once keeps the last one: the machines and windows it named stay.
      const [l, m] = await Promise.all([getShared('/rojo/projects'), getShared('/devices-map').catch(() => null)]);
      list = l?.projects ?? []; map = m ?? map; error = null;
      ctx.read?.(Boolean(m));
    } catch (e) {
      error = e?.status === 401 ? 'Open the dashboard from the app to see projects.' : 'Could not read projects.';
      ctx.read?.(false);
    }
    if (!alive) return;
    if (list) { panel.setData({ list, map }); panel.tick(); }
    draw();
  }

  /** Show a project in the inspector (null closes it); the hash follows so a reload keeps it. @param {string|null} id */
  function select(id) {
    if (id) panel.open(id); else panel.close();
    const hash = id ? `#/projects/${encodeURIComponent(id)}` : '#/projects';
    panelRoute(hash, { open: Boolean(id) });
    redraw();
  }

  function syncOpenRows() {
    const nextId = panel.id ?? null;
    if (activeOpenId === nextId) return;
    if (activeOpenId) {
      const prev = rowElById.get(activeOpenId);
      if (prev) { prev.li.classList.remove('open'); prev.btn.setAttribute('aria-pressed', 'false'); }
    }
    activeOpenId = nextId;
    if (nextId) {
      const cur = rowElById.get(nextId);
      if (cur) { cur.li.classList.add('open'); cur.btn.setAttribute('aria-pressed', 'true'); }
    }
  }

  function draw() {
    if (!list) { splitEl = null; listInEl = null; insSlotEl = null; render(root, h('div', { class: 'empty' }, error ?? 'Loading…')); return; }
    panel.setData({ list, map });
    const model = projectsModel({ list, map, hub });
    const now = Date.now();
    const branches = model.machines.flatMap((m) => m.projects).map((p) => [p.id, p.state === 'missing' ? null : projectInfo(p.id, now)?.branch ?? null]);
    const listSig = JSON.stringify([
      filter, model.stats,
      model.machines.map((m) => [
        m.id, m.label, m.hub, m.laptop, m.offline, Boolean(m.host?.enabled),
        m.projects.map((p) => [p.id, p.name, p.state, p.holder?.id, p.holder?.name, p.since, p.connecting, p.syncDown?.retrying, p.syncDown?.tries, p.syncDown?.needed, p.syncDown?.label, p.syncDown?.waitingPlay]),
      ]),
      branches,
      Math.floor(now / 60000), // "1 h 35 min" and "synced N min ago" move once a minute
    ]);
    const panelSig = JSON.stringify([listSig, panel.sig()]);
    if (listSig === lastListSig && panelSig === lastPanelSig) return;
    const listChanged = listSig !== lastListSig || !splitEl?.isConnected;
    lastListSig = listSig;
    lastPanelSig = panelSig;

    if (!model.machines.length) {
      splitEl = null; listInEl = null; insSlotEl = null;
      render(root, h('div', { class: 'empty' }, 'No Rojo projects yet.'));
      return;
    }

    if (!splitEl?.isConnected) {
      listInEl = h('div', { class: 'pj-in' });
      insSlotEl = h('div', { style: { display: 'contents' } });
      splitEl = h('div', { class: 'pj-split' }, h('div', { class: 'pj-listcol' }, listInEl), insSlotEl);
      render(root, splitEl);
    }

    if (listChanged && listInEl) {
      rowElById.clear();
      activeOpenId = panel.id ?? null;
      const cards = model.machines.map((m) => {
        let rows = [...m.projects];
        if (filter === 'active') rows = rows.filter((p) => p.state !== 'stopped' && p.state !== 'missing');
        const entries = groupProjects(rows);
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
            h('div', { class: 'm-acts' }, installButton(m), addBtn),
            installError(m));
        }
        return h('section', { class: 'card pj-machine', 'aria-label': m.label },
          h('div', { class: 'pj-mhead' },
            icon(m.laptop ? 'laptop' : 'monitor'),
            h('h2', null, m.label),
            m.hub ? h('span', { class: 'tag' }, 'Hub') : null,
            h('div', { class: 'm-acts' }, installButton(m), addBtn)),
          installError(m),
          h('div', { class: `pj-cols${branched(m) ? '' : ' no-branch'}`, 'aria-hidden': 'true' },
            h('span', null, 'Project'), h('span', { class: 'pj-c-sync' }, 'Syncing to'), h('span', { class: 'pj-c-branch' }, 'Branch'), h('span', { class: 'pj-c-state' }, 'State')),
          h('ul', { class: `pj-list${branched(m) ? '' : ' no-branch'}` }, entries.map((entry) => (entry.kind === 'group'
            ? h('li', { class: 'pj-group', 'data-game': entry.game },
              // The game title has no icon; each place inside keeps the folder icon like any project row (the user 2026-12-06).
              h('div', { class: 'pj-ghead' }, h('span', null, entry.game)),
              h('ul', { class: 'pj-glist' }, entry.items.map((it) => listRow(it.project, it.label, now))))
            : listRow(entry.project, entry.label, now)))));
      });
      render(listInEl, ...cards);
    } else {
      syncOpenRows();
    }

    const ins = panel.view(now);
    splitEl.classList.toggle('has-ins', Boolean(ins));
    if (insSlotEl) render(insSlotEl, ins);
  }

  /** Whether any of a machine's projects has a branch to show; without one the column is not there. @param {*} m */
  const branched = (m) => m.projects.some((/** @type {*} */ p) => p.state !== 'missing' && projectInfo(p.id, Date.now())?.branch);

  /** One row of the table: name, the window it syncs to, its branch, its state. A click shows it in the inspector. */
  function listRow(/** @type {*} */ p, /** @type {string} */ label, /** @type {number} */ now) {
    const st = stateWord(p);
    const branch = p.state === 'missing' ? null : projectInfo(p.id, now)?.branch ?? null;
    const sd = p.syncDown;
    const syncCell = p.holder
      ? [rojoMark(12), h('span', { class: 'pj-win' }, p.holder.name), p.since ? h('span', { class: 'pj-dur' }, `· ${syncedFor(p.since, now)}`) : null]
      : p.connecting ? [h('span', { class: 'pj-none' }, 'Connecting…')]
        : sd && p.state !== 'missing' ? [h('span', { class: 'pj-none' }, `Last in ${sd.label || sd.studioId || 'its window'}`)]
          : [h('span', { class: 'pj-none' }, '—')];
    const isOpen = panel.id === p.id;
    const btn = h('button', {
      class: 'pj-row', type: 'button', 'aria-pressed': String(isOpen),
      onclick: () => select(panel.id === p.id ? null : p.id),
    },
    h('span', { class: 'pj-c-name' }, icon('folder'), h('span', { class: 'pj-name' }, label)),
    h('span', { class: 'pj-c-sync' }, ...syncCell),
    h('span', { class: 'pj-c-branch' }, branch ?? '—'),
    // Its problem's own icon (red when it doesn't work, amber when the user acts) before a plain word; the why is in the
    // side panel, not on hover.
    h('span', { class: `pj-c-state pj-row-st lv-${st.level}` }, st.key ? problemIcon(st.key, st.level) : null, st.word));
    const li = h('li', {
      class: `pj-item${p.state === 'stopped' || p.state === 'missing' ? ' stopped' : ''}${p.holder ? ' live' : ''}${isOpen ? ' open' : ''}${st.level === 'needs' || st.level === 'critical' ? ` ${st.level}` : ''}`,
      'data-project': p.id,
    }, btn);
    rowElById.set(p.id, { li, btn });
    return li;
  }

  const onSubroute = (/** @type {*} */ e) => {
    if (e.detail?.tab === 'projects') {
      const id = e.detail.rest?.[0] ? decodeURIComponent(e.detail.rest[0]) : null;
      if (id) panel.open(id); else panel.close();
      redraw();
    }
  };
  window.addEventListener('rag:subroute', onSubroute);
  const onKey = (/** @type {KeyboardEvent} */ e) => { if (root.isConnected && e.key === 'Escape' && panel.id && !document.querySelector('.wdlg')) select(null); };
  window.addEventListener('keydown', onKey);

  const cachedList = peekShared('/rojo/projects');
  const cachedMap = peekShared('/devices-map');
  if (cachedList) {
    list = cachedList.projects ?? [];
    map = cachedMap;
    panel.setData({ list, map });
    draw();
  }
  const stop = poll(refresh, POLL_MS, { active: () => root.isConnected });
  return () => {
    alive = false; if (infoRaf) { cancelAnimationFrame(infoRaf); infoRaf = 0; } stop(); offInfo(); panel.destroy();
    window.removeEventListener('rag:subroute', onSubroute); window.removeEventListener('keydown', onKey); render(ctx.actions());
  };
}
