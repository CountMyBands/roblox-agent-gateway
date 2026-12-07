// @ts-check
// Projects: calm collapsed-by-default rows per machine, grouped by game when a
// game has multiple places (single-place games stay plain rows with no group
// container). Collapsed rows show a small grey "Syncing" only when actively
// syncing (red only when broken). Follow docs/DESIGN.md.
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

/** @param {*} ctx */
/**
 * A project row's refusal: one plain line, and the gateway's own words (with its "(fixed in code: ...)" rule) under
 * Technical, as the Devices panels show them. @param {*} e @param {string} [fallback] @returns {{text: string, technical: string|null}}
 */
export function rowError(e, fallback = 'That did not work.') {
  const { text, technical } = describeError(e, fallback);
  return { text, technical };
}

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
  /** @type {string|null} Only the deep-linked project starts open; normal #/projects starts all collapsed. */
  let openId = ctx.rest?.[0] ? decodeURIComponent(ctx.rest[0]) : null;
  /** @type {Map<string, string>} */ const busyById = new Map();
  /** @type {Set<string>} */ const openingPlaces = new Set();
  /** @type {null|{id: string, kind: 'stop'|'remove'}} */ let ask = null;
  /** @type {Map<string, {text: string, technical: string|null}>} */ const rowErrors = new Map();
  /** @type {Map<string, *>} An open drawer's branch and last sync (GET info), read when it opens. */ const infoById = new Map();
  /** @type {Set<string>} */ const infoLoading = new Set();
  let lastSig = '';
  let alive = true;

  function drawActions() {
    render(ctx.actions(),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Filter projects' },
        h('button', { class: filter === 'all' ? 'on' : null, 'aria-pressed': String(filter === 'all'), onclick: () => { filter = 'all'; lastSig = ''; drawActions(); draw(); } }, 'All'),
        h('button', { class: filter === 'active' ? 'on' : null, 'aria-pressed': String(filter === 'active'), onclick: () => { filter = 'active'; lastSig = ''; drawActions(); draw(); } }, 'Active')));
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

  async function runServer(p, action) {
    busyById.set(p.id, action);
    ask = null;
    rowErrors.delete(p.id);
    lastSig = ''; draw();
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
    lastSig = ''; draw();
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

  async function removeProject(p) {
    busyById.set(p.id, 'remove');
    ask = null;
    rowErrors.delete(p.id);
    lastSig = ''; draw();
    try {
      await del(`/rojo/projects/${encodeURIComponent(p.id)}`);
      showToast(`Removed ${p.name}`);
      notifyShell();
    } catch (e) {
      rowErrors.set(p.id, rowError(e));
    } finally {
      busyById.delete(p.id);
      lastSig = '';
      await refresh();
    }
  }

  /** @param {string} id */
  async function loadInfo(id) {
    if (infoLoading.has(id)) return;
    infoLoading.add(id);
    try { infoById.set(id, await get(`/rojo/projects/${encodeURIComponent(id)}/info`)); } catch { infoById.set(id, null); }
    infoLoading.delete(id);
    if (alive) { lastSig = ''; draw(); }
  }

  /** Open folder: its folder in Explorer or Finder on the machine that hosts it. @param {*} p */
  async function revealFolder(p) {
    busyById.set(p.id, 'reveal');
    rowErrors.delete(p.id);
    lastSig = ''; draw();
    try {
      const res = await post(`/rojo/projects/${encodeURIComponent(p.id)}/reveal`, {});
      showToast(res?.machine && res.machine !== map?.hub ? `Opened on ${machineName(res.machine)}` : 'Opened the folder');
    } catch (e) {
      rowErrors.set(p.id, rowError(e, 'Could not open the folder.'));
    } finally {
      busyById.delete(p.id);
      lastSig = ''; draw();
    }
  }

  async function openPlace(p, pl) {
    const key = `${p.id}:${pl.placeId}`;
    if (openingPlaces.has(key)) return;
    openingPlaces.add(key);
    rowErrors.delete(p.id);
    lastSig = ''; draw();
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

  function draw() {
    if (!list) { render(root, h('div', { class: 'empty' }, error ?? 'Loading…')); return; }
    const model = projectsModel({ list, map, hub });
    const sig = JSON.stringify([
      filter, openId, model.stats,
      model.machines.map((m) => [m.id, m.projects.map((p) => [p.id, p.state, p.holder?.id, p.syncDown?.retrying, p.syncDown?.tries, p.syncDown?.needed, p.places.map((pl) => [pl.placeId, pl.name, pl.open, pl.openOnHub, pl.starting, pl.windows?.[0]?.target_studio_id])])]),
      [...busyById], [...openingPlaces], ask, [...rowErrors], openId ? infoById.get(openId) ?? null : null,
      openId ? Math.floor(Date.now() / 60000) : 0, // the info line's "synced N min ago" moves once a minute
    ]);
    if (openId && !infoById.has(openId)) void loadInfo(openId);
    if (sig === lastSig) return;
    lastSig = sig;

    if (!model.machines.length) {
      render(root, h('div', { class: 'empty' }, 'No Rojo projects yet.'));
      return;
    }

    // Each row says its own state, so no totals; only failures get a line (the user 2026-12-06: no repeated counts).
    const strip = model.stats.failed ? h('div', { class: 'pj-strip' },
      h('span', { class: 'stat crit' }, h('span', { class: 'dot bad' }), h('b', null, String(model.stats.failed)), ' failed')) : null;

    render(root, h('div', { class: 'pj-in' },
      strip,
      h('div', { class: 'pj-grid' }, model.machines.map((m) => {
        let rows = [...m.projects];
        if (filter === 'active') rows = rows.filter((p) => p.state !== 'stopped' && p.state !== 'missing');
        const entries = groupProjects(rows);
        return h('section', { class: 'card pj-machine', 'aria-label': m.label },
          h('div', { class: 'pj-mhead' },
            icon(m.laptop ? 'laptop' : 'monitor'),
            h('h2', null, m.label),
            m.hub ? h('span', { class: 'tag' }, 'Hub') : null,
            h('div', { class: 'm-acts' },
              // "Add project" with a plus (the user 2026-12-06: "make this button add project"), the same words everywhere it shows.
              m.host?.enabled ? h('button', { class: 'btn small', onclick: () => ctx.navigate(m.host.href) }, icon('plus'), 'Add project') : null)),
          entries.length
            ? h('ul', { class: 'pj-list' }, entries.map((entry) => (entry.kind === 'group'
              ? h('li', { class: 'pj-group', 'data-game': entry.game },
                // The game title has no icon; each place inside keeps the folder icon like any project row (the user 2026-12-06).
                h('div', { class: 'pj-ghead' }, h('span', null, entry.game)),
                h('ul', { class: 'pj-glist' }, entry.items.map((it) => projectRow(it.project, { label: it.label, nested: true }))))
              : projectRow(entry.project, { label: entry.label, nested: false }))))
            : h('p', { class: 'muted', style: { margin: '4px 0 0', fontSize: '13px' } }, filter === 'active' ? 'No active projects here.' : 'No projects hosted here yet.'));
      }))));
  }

  function toggleOpen(id) {
    openId = openId === id ? null : id;
    if (openId) infoById.delete(openId); // read its branch fresh each time it opens
    if (ask && ask.id !== openId) ask = null;
    if (!openId && location.hash !== '#/projects') history.replaceState(null, '', '#/projects');
    lastSig = '';
    draw();
  }

  function projectRow(p, { label = p.name, nested = false } = {}) {
    const busy = busyById.get(p.id) ?? null;
    const lc = lifecycle(p);
    const sd = p.syncDown;
    const isOpen = openId === p.id;
    const rowErr = rowErrors.get(p.id) ?? null;
    // A dropped sync is quiet (grey Not syncing) unless syncDownLoud: never red (the user 2026-12-06).
    const isCrit = p.state === 'error';
    const isWarn = !isCrit && Boolean(syncDownLoud(sd));
    const sdWhere = sd ? sd.label || sd.studioId || 'its window' : '';
    const isSyncing = !isCrit && !isWarn && p.state === 'syncing';

    const isAsking = ask && ask.id === p.id;
    const askBar = isAsking ? (ask.kind === 'stop'
      ? h('div', { class: 'inline-ask pj-ask' },
        h('p', null, h('b', null, `Stop ${p.name}?`), p.holder ? ` Syncing into ${p.holder.name}.` : ''),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small warn', onclick: () => void runServer(p, 'stop') }, 'Stop server'),
          h('button', { class: 'btn small', onclick: () => { ask = null; lastSig = ''; draw(); } }, 'Keep running')))
      : h('div', { class: 'inline-ask bad pj-ask' },
        h('p', null, h('b', null, `Remove ${p.name} from RAG?`), ' Its files on disk are not touched.'),
        h('div', { class: 'inline-ask-b' },
          h('button', { class: 'btn small danger', onclick: () => void removeProject(p) }, 'Remove'),
          h('button', { class: 'btn small', onclick: () => { ask = null; lastSig = ''; draw(); } }, 'Cancel')))) : null;

    const drawerDetail = () => {
      if (p.state === 'missing') return null; // the row's own grey "Folder missing" says it; the drawer holds only Remove
      if (p.state === 'error' && p.detail) {
        return h('span', { class: 'pj-state crit' }, p.detail);
      }
      if (sd && isWarn) return h('span', { class: 'pj-state warn' }, syncDownStatus(sd, sdWhere).tip);
      if (sd) {
        return h('span', { class: 'pj-state pj-sync-off' }, sd.retrying ? `Reconnecting to ${sdWhere}…` : `Last in ${sdWhere}`,
          sd.retrying || sd.gone || !hub ? null : h('button', {
            class: 'btn small', type: 'button', disabled: busy === 'reconnect' || p.state !== 'running',
            onclick: () => void reconnect(p, sd.studioId),
          }, busy === 'reconnect' ? 'Reconnecting…' : 'Reconnect'));
      }
      // Syncing into a window this drawer already lists as an open place: that row says Syncing instead.
      if (p.holder && !p.places.some((pl) => pl.windows?.[0]?.target_studio_id === p.holder.id)) {
        return h('button', {
          class: 'pj-sync-btn', type: 'button', title: p.holder.tip,
          onclick: () => ctx.jumpTo(`#/devices/${p.holder.isCopy ? 'copy' : 'window'}/${encodeURIComponent(p.holder.id)}`, { fromLabel: `${p.name} · Projects`, fromHash: '#/projects' }),
        }, rojoMark(12), `→ ${p.holder.name}`);
      }
      return null;
    };

    const detailNode = isOpen ? drawerDetail() : null;
    const placesNode = isOpen && lc.sync && p.places.length
      ? h('ul', { class: 'pj-places' }, p.places.map((pl) => {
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
                  onclick: () => ctx.jumpTo(`#/devices/window/${encodeURIComponent(win.target_studio_id)}`, { fromLabel: `${p.name} · Projects`, fromHash: `#/projects/${encodeURIComponent(p.id)}` }),
                }, 'Window ›'),
              ]
              : isStarting
                ? h('button', { class: 'btn small', type: 'button', disabled: true }, 'Opening…')
                : h('button', {
                  class: 'btn small', type: 'button',
                  disabled: !hub,
                  'data-tip': !hub ? ONLY_HUB : null,
                  onclick: () => void openPlace(p, pl),
                }, 'Open in Studio')));
      }))
      : null;

    const info = isOpen ? infoLine(p, infoById.get(p.id)) : '';
    const drawer = isOpen ? h('div', { class: 'pj-drawer' },
      info ? h('div', { class: 'pj-d-info' }, info) : null,
      detailNode ? h('div', { class: 'pj-d-status' }, detailNode) : null,
      placesNode,
      h('div', { class: 'pj-d-acts' },
        lc.main.map((a) => h('button', {
          class: `btn small${a === 'start' || a === 'retry' ? ' primary' : ''}`,
          disabled: Boolean(busy) || !hub,
          'data-tip': !hub ? ONLY_HUB : null,
          onclick: () => {
            if (a === 'stop' && lc.stopAsks) { ask = { id: p.id, kind: 'stop' }; lastSig = ''; draw(); }
            else void runServer(p, a);
          },
        }, busy === a ? `${WORD[a]}…` : WORD[a])),
        !lc.sync ? null : h('button', {
          class: 'btn small', title: 'Manage sync on Devices',
          onclick: () => ctx.jumpTo(`#/devices/rojo/${encodeURIComponent(p.id)}`, { fromLabel: `${p.name} · Projects`, fromHash: '#/projects' }),
        }, 'Sync ›'),
        p.state === 'missing' ? null : h('button', {
          class: 'btn small', type: 'button', disabled: Boolean(busy) || !hub,
          'data-tip': !hub ? 'Only the hub PC can open project folders' : null,
          title: hub ? p.folderPath || null : null,
          onclick: () => void revealFolder(p),
        }, busy === 'reveal' ? 'Opening…' : 'Open folder'),
        h('button', {
          class: 'btn small', type: 'button',
          onclick: () => { location.hash = `#/rojo-log/${encodeURIComponent(p.id)}`; },
        }, 'Log'),
        hub ? h('button', {
          class: 'btn small ghost pj-rm', disabled: Boolean(busy),
          onclick: () => { ask = { id: p.id, kind: 'remove' }; lastSig = ''; draw(); },
        }, 'Remove') : null),
      askBar,
      rowErr ? h('div', { class: 'pj-err' }, rowErr.text,
        rowErr.technical ? h('details', { class: 'tech-fold' }, h('summary', null, 'Technical ▸'), h('p', { class: 'mono' }, rowErr.technical)) : null) : null) : null;

    const rowBadge = isCrit
      ? h('span', { class: 'pj-row-st crit' }, h('span', { class: 'dot bad' }), 'Failed')
      : isWarn
        ? h('span', { class: 'pj-row-st warn' }, h('span', { class: 'dot warn' }), syncDownStatus(sd, sdWhere).word)
        : sd && p.state !== 'syncing' ? h('span', { class: 'pj-row-st', 'data-tip': syncDownStatus(sd, sdWhere).tip }, syncDownStatus(sd, sdWhere).word)
          : p.connecting && p.state === 'running' ? h('span', { class: 'pj-row-st', 'data-tip': 'Waiting for the window to confirm the sync' }, 'Connecting…')
        // Every row says its state on the title bar, grey (the user: Anvil Game and a Lobby showed nothing while others said "Stopped").
        : h('span', { class: 'pj-row-st' }, isSyncing ? 'Syncing' : p.state === 'starting' ? 'Starting' : p.state === 'running' ? 'Running' : p.state === 'missing' ? 'Folder missing' : 'Stopped');

    return h('li', {
      class: `pj-item${nested ? ' nested' : ''}${p.state === 'stopped' || p.state === 'missing' ? ' stopped' : ''}${isOpen ? ' open' : ''}${isCrit ? ' crit' : isWarn ? ' warn' : ''}`,
      'data-project': p.id,
    },
    h('button', {
      class: 'pj-row', type: 'button', 'aria-expanded': String(isOpen),
      title: p.folderPath || p.projectPath || null,
      onclick: () => toggleOpen(p.id),
    },
    icon('folder'),
    h('span', { class: 'pj-name' }, label),
    rowBadge,
    h('span', { class: 'pj-chev', 'aria-hidden': 'true' }, icon('down'))),
    drawer);
  }

  const onSubroute = (e) => {
    if (e.detail?.tab === 'projects') {
      openId = e.detail.rest?.[0] ? decodeURIComponent(e.detail.rest[0]) : null;
      lastSig = ''; draw();
    }
  };
  window.addEventListener('rag:subroute', onSubroute);

  const stop = poll(refresh, POLL_MS);
  return () => { alive = false; stop(); window.removeEventListener('rag:subroute', onSubroute); render(ctx.actions()); };
}
