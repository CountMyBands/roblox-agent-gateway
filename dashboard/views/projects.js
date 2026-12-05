// @ts-check
// Projects: every Rojo project, by the machine that hosts it, with its controls
// in place (the user, 2026-12-05: "I need to be able to start/stop projects like
// before", "clicking one of the projects shouldn't bring me to the Devices
// page. It should have its own drop-down", "re-lay everything out"). Layout by
// Gemini 4 Neon (attachments/projects-design/projects-layout.md):
//   - one quiet strip: how many sync, run, failed;
//   - one card per machine: Start all / Stop all / Host project, then its
//     projects active first (syncing, running, starting, failed), the stopped
//     ones after a quiet divider;
//   - a row's actions show on hover; a click opens it in place: Start / Restart
//     / Stop / Remove, the window it syncs into (the shared picker), its folder,
//     server and log.
// Grey when fine; a small green dot for a live server; red only for a failed
// one; Rojo's own red only for the sync. No blinking: a hollow ring while
// waiting. #/projects/<id> opens that project (Devices' "View in Projects").
import { h, render, icon, rojoMark, poll } from '../ui.js';
import { get, post, del, isHub } from '../api.js';
import { hostAction, linkText, studioName, syncChoices } from './devices.js';

const POLL_MS = 3000;
/** Start all asks first above this many projects; Stop all asks when it stops at least this many, or any that syncs. */
const START_ALL_ASK_ABOVE = 3;
const STOP_ALL_ASK_FROM = 2;
const COPIED_MS = 1500;
/** A log that scrolled within this many pixels of its end follows new lines. */
const LOG_STICK_PX = 30;

/** syncing, running, starting, failed, stopped: the order rows sort in. */
export const RANK = { syncing: 0, running: 1, starting: 2, error: 3, stopped: 4 };
const ONLY_HUB = 'Only the hub PC can manage Rojo servers';

/** "~/Games/hollow-game": the home folder shortened. @param {string} p */
export function shortPath(p) {
  return String(p ?? '').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~').replace(/^\/(?:Users|home)\/[^/]+/, '~');
}
/** @param {string} p */
const lastPart = (p) => String(p ?? '').split(/[\\/]/).filter(Boolean).at(-1) ?? '';

/**
 * The page's model from GET /api/rojo/projects and /api/devices-map: the
 * strip's counts, and one entry per machine that hosts projects or may host
 * one (hub first), its projects in RANK order, then by name.
 * @param {{list: *[], map: *, hub: boolean}} o
 */
export function projectsModel({ list, map, hub }) {
  const machinesById = new Map((map?.machines ?? []).map((/** @type {*} */ m) => [m.id, m]));
  const labelOf = (/** @type {string} */ id) => machinesById.get(id)?.label || id;
  const studios = new Map((map?.studios ?? []).map((/** @type {*} */ s) => [s.id, s]));
  const projects = (list ?? []).map((/** @type {*} */ p) => {
    const entry = (map?.rojo ?? []).find((/** @type {*} */ r) => r.project === p.id);
    const holderId = entry?.syncing?.target_studio_id ?? entry?.holder?.studioId ?? entry?.holder?.target_studio_id ?? null;
    const live = p.state === 'running';
    const state = p.state === 'error' ? 'error' : p.state === 'starting' ? 'starting' : live && holderId ? 'syncing' : live ? 'running' : 'stopped';
    let holder = null;
    if (holderId && state === 'syncing') {
      const at = holderId.slice(0, holderId.indexOf(':'));
      const name = studioName({ target_studio_id: holderId, name: entry?.syncing?.name }, studios.get(holderId));
      holder = { id: holderId, name: at && at !== p.machine ? `${labelOf(at)} · ${name}` : name, tip: `Syncing to ${labelOf(at)} · ${name}` };
    }
    return {
      id: p.id, name: p.name || p.id, machine: p.machine || map?.hub || 'win', port: p.port ?? null, state, detail: p.detail ?? null,
      folder: shortPath(p.folderPath), folderPath: p.folderPath ?? '', file: lastPart(p.projectPath), projectPath: p.projectPath ?? '',
      pid: p.pid ?? null, version: p.server?.serverVersion ?? null, holder, host: p.host || 'localhost',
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

/** A machine header's quiet summary: "1 syncing · 2 running", or "3 stopped". @param {{syncing: number, running: number, starting: number, error: number, stopped: number}} c */
export function machineSummary(c) {
  const parts = [c.syncing && `${c.syncing} syncing`, c.running && `${c.running} running`, c.starting && `${c.starting} starting`].filter(Boolean);
  if (!parts.length && !c.error) return c.stopped ? `${c.stopped} stopped` : '';
  return parts.join(' · ');
}

/**
 * Which buttons a project has in its state: the main ones, and whether Stop asks first (it syncs into a window).
 * @param {{state: string}} p
 * @returns {{main: ('start'|'retry'|'restart'|'stop')[], stopAsks: boolean}}
 */
export function lifecycle(p) {
  if (p.state === 'stopped') return { main: ['start'], stopAsks: false };
  if (p.state === 'error') return { main: ['retry'], stopAsks: false };
  if (p.state === 'starting') return { main: ['stop'], stopAsks: false };
  return { main: ['restart', 'stop'], stopAsks: p.state === 'syncing' };
}
const WORD = { start: 'Start', retry: 'Retry', restart: 'Restart', stop: 'Stop' };
/** The route a button calls: Retry starts again. @param {string} a */
const routeOf = (a) => (a === 'retry' ? 'start' : a);

/** A log line "[2026-…T03:10:04.511Z] text": the time, dim, then the text. @param {string} line */
export function logLine(line) {
  const m = /^\[(\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)[^\]]*)\]\s?(.*)$/.exec(String(line));
  return m ? { time: m[2], text: m[3], bad: /\b(error|failed|panic)\b/i.test(m[3]) } : { time: '', text: String(line), bad: /\b(error|failed|panic)\b/i.test(String(line)) };
}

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
  /** The open project: its picker and log, what is under way, a confirm, and one line of answer. */
  /** @type {{id: string, windows: *, logs: *, busy: string|null, ask: 'stop'|'remove'|'clear'|null, said: {text: string, bad: boolean}|null, copied: boolean}|null} */
  let open = null;
  /** A machine's Start all / Stop all confirm, and its busy state. */
  /** @type {Record<string, {ask: 'start'|'stop'|null, busy: boolean}>} */
  const machineAsk = {};
  /** The project to bring into view once it is drawn (a deep link). */
  /** @type {string|null} */ let scrollTo = null;
  let lastSig = '';

  const deep = ctx.rest?.[0] ? decodeURIComponent(ctx.rest[0]) : null;
  if (deep) { open = fresh(deep); scrollTo = deep; }

  /** @param {string} id */
  function fresh(id) { return { id, windows: null, logs: null, busy: null, ask: null, said: null, copied: false }; }

  /** The URL follows the open project, without a new history entry. */
  function syncUrl() {
    const want = open ? `#/projects/${encodeURIComponent(open.id)}` : '#/projects';
    if (location.hash !== want) history.replaceState(null, '', want);
  }

  async function refresh() {
    try {
      const [l, m] = await Promise.all([get('/rojo/projects'), get('/devices-map').catch(() => null)]);
      list = l?.projects ?? []; map = m; error = null;
    } catch (e) {
      error = e?.status === 401 ? 'Open the dashboard from the app to see your projects.' : 'Could not read the projects.';
    }
    if (open && !open.busy) await loadOpen(open.id);
    draw();
  }

  /** The open project's picker and log. @param {string} id */
  async function loadOpen(id) {
    const [w, lg] = await Promise.all([
      get(`/rojo/projects/${encodeURIComponent(id)}/windows`).catch(() => null),
      get(`/rojo/projects/${encodeURIComponent(id)}/logs`).catch(() => null),
    ]);
    if (open?.id === id) { open.windows = w; open.logs = lg; }
  }

  /** Runs one action on the open project, then reads everything again. @param {string} busy @param {() => Promise<*>} fn @param {string} [done] */
  async function act(busy, fn, done) {
    if (!open) return;
    const o = open;
    o.busy = busy; o.ask = null; o.said = null; draw(true);
    try { await fn(); if (done) o.said = { text: done, bad: false }; } catch (e) { o.said = { text: String(e?.message || e).replace(/ \(fixed in code.*$/, ''), bad: true }; }
    o.busy = null;
    await refresh();
  }

  /** A row's quick action (on hover), without opening it. Stop on a syncing project opens it to ask. @param {*} p @param {string} a */
  async function quick(p, a) {
    if (a === 'stop' && lifecycle(p).stopAsks) { open = { ...fresh(p.id), ask: 'stop' }; syncUrl(); draw(true); void loadOpen(p.id).then(() => draw(true)); return; }
    try { await post(`/rojo/projects/${encodeURIComponent(p.id)}/${routeOf(a)}`); } catch (e) { open = { ...fresh(p.id), said: { text: String(e?.message || e), bad: true } }; syncUrl(); }
    await refresh();
  }

  /** @param {*} m @param {'start'|'stop'} what @param {boolean} [confirmed] */
  async function batch(m, what, confirmed = false) {
    const items = m.projects.filter((/** @type {*} */ p) => (what === 'start' ? ['stopped', 'error'] : ['running', 'syncing', 'starting']).includes(p.state));
    const ask = what === 'start' ? items.length > START_ALL_ASK_ABOVE : items.length >= STOP_ALL_ASK_FROM || items.some((/** @type {*} */ p) => p.state === 'syncing');
    const st = (machineAsk[m.id] ??= { ask: null, busy: false });
    if (ask && !confirmed) { st.ask = what; draw(true); return; }
    st.ask = null; st.busy = true; draw(true);
    await Promise.all(items.map((/** @type {*} */ p) => post(`/rojo/projects/${encodeURIComponent(p.id)}/${what}`).catch(() => null)));
    st.busy = false;
    await refresh();
  }

  /** @param {string} id */
  function toggle(id) {
    open = open?.id === id ? null : fresh(id);
    syncUrl();
    draw(true);
    if (open) void loadOpen(id).then(() => draw(true));
  }

  // ---------------------------------------------------------- top bar: All | Active
  function drawActions() {
    render(ctx.actions(), h('div', { class: 'seg', role: 'group', 'aria-label': 'Show' },
      ...[['all', 'All'], ['active', 'Active']].map(([k, label]) => h('button', {
        class: filter === k ? 'on' : null, 'aria-pressed': String(filter === k), onclick: () => { filter = k; drawActions(); draw(true); },
      }, label))));
  }
  drawActions();

  // ---------------------------------------------------------- pieces
  /** @param {*} p */
  const indicator = (p) => (p.state === 'starting'
    ? h('span', { class: 'pj-ring', 'aria-hidden': 'true' })
    : h('span', { class: `pj-dot ${p.state === 'error' ? 'bad' : p.state === 'stopped' ? 'off' : 'live'}`, 'aria-hidden': 'true' }));

  /** @param {*} p */
  function statusCell(p) {
    if (p.state === 'syncing' && p.holder) {
      return h('span', { class: 'pj-sync-pill', 'data-tip': p.holder.tip }, rojoMark(12),
        h('span', { class: 'pj-wire', 'aria-hidden': 'true' }), h('span', { class: 'nm' }, p.holder.name));
    }
    if (p.state === 'running') return h('span', { 'data-tip': `Serving on :${p.port}, no Studio window synced` }, h('span', { class: 'pj-st-run' }, 'Running'), h('span', { class: 'muted' }, ' · No window'));
    if (p.state === 'starting') return h('span', { class: 'muted', 'data-tip': 'The Rojo server is starting' }, 'Starting…');
    if (p.state === 'error') return h('span', { class: 'pj-st-err', 'data-tip': p.detail || 'The Rojo server stopped with an error' }, 'Failed');
    return h('span', { class: 'muted' }, 'Stopped');
  }

  /** @param {*} p @param {boolean} isOpen */
  function row(p, isOpen) {
    const lc = lifecycle(p);
    const sub = p.state === 'error' && p.detail
      ? h('span', { class: 'pj-sub err', 'data-tip': `${p.projectPath} · ${p.detail}` }, p.detail)
      : h('span', { class: 'pj-sub mono', title: p.projectPath }, p.folder, h('span', { class: 'sep' }, ' · '), p.file);
    return h('li', { class: `pj-item${isOpen ? ' open' : ''}${p.state === 'error' ? ' is-error' : ''}${p.state === 'stopped' ? ' quiet' : ''}`, 'data-project': p.id },
      h('div', {
        class: 'pj-row', role: 'button', tabindex: 0, 'aria-expanded': String(isOpen),
        onclick: () => toggle(p.id),
        onkeydown: (/** @type {KeyboardEvent} */ e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); toggle(p.id); } },
      },
      h('span', { class: 'pj-lead' }, h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'), indicator(p)),
      h('span', { class: 'pj-ident' }, h('span', { class: 'pj-name' }, p.name), sub),
      h('span', { class: 'pj-port mono', 'data-tip': p.port ? `${p.host}:${p.port}` : null }, p.port ? `:${p.port}` : ''),
      h('span', { class: 'pj-status' }, statusCell(p)),
      h('span', { class: 'pj-qacts' }, hub && !isOpen ? lc.main.map((a) => h('button', {
        class: 'btn small', onclick: (/** @type {MouseEvent} */ e) => { e.stopPropagation(); void quick(p, a); },
      }, WORD[a])) : null)),
      isOpen ? drawer(p) : null);
  }

  /** The open row's drawer. @param {*} p */
  function drawer(p) {
    const o = /** @type {NonNullable<typeof open>} */ (open);
    const lc = lifecycle(p);
    const off = !hub;
    const busy = Boolean(o.busy);
    const id = encodeURIComponent(p.id);
    let bar;
    if (o.ask === 'stop' || o.ask === 'remove') {
      const removing = o.ask === 'remove';
      const live = p.state !== 'stopped' && p.state !== 'error';
      bar = h('div', { class: 'pj-ask' },
        h('p', null, removing
          ? [live ? 'Stop and remove ' : 'Remove ', h('b', null, p.name), ' from RAG? Its files on disk are not touched.']
          : ['Stop ', h('b', null, p.name), '? It is syncing into ', h('b', null, p.holder?.name ?? 'a window'), '.']),
        h('div', { class: 'pj-ask-b' },
          h('button', { class: `btn small${removing ? ' pj-danger on' : ''}`, onclick: () => void (removing
            ? act('remove', async () => { await del(`/rojo/projects/${id}`); open = null; syncUrl(); })
            : act('stop', () => post(`/rojo/projects/${id}/stop`))) }, removing ? (live ? 'Stop & remove' : 'Remove') : 'Stop server'),
          h('button', { class: 'btn small', onclick: () => { o.ask = null; draw(true); } }, 'Cancel')));
    } else {
      bar = h('div', { class: 'pj-dbar' },
        lc.main.map((a) => h('button', {
          class: `btn small${a === 'start' || a === 'retry' ? ' primary' : ''}`, disabled: off || busy, 'data-tip': off ? ONLY_HUB : null,
          onclick: () => { if (a === 'stop' && lc.stopAsks) { o.ask = 'stop'; draw(true); } else void act(a, () => post(`/rojo/projects/${id}/${routeOf(a)}`)); },
        }, WORD[a])),
        busy ? h('span', { class: 'pj-wait' }, h('span', { class: 'pj-ring' }), `${o.busy === 'stop' ? 'Stopping' : o.busy === 'remove' ? 'Removing' : o.busy === 'sync' ? 'Moving the sync' : o.busy === 'restart' ? 'Restarting' : 'Starting'}…`) : null,
        h('span', { class: 'r' }, h('button', { class: 'btn small pj-danger', disabled: off || busy, 'data-tip': off ? ONLY_HUB : null, onclick: () => { o.ask = 'remove'; draw(true); } }, 'Remove')));
    }
    return h('div', { class: 'pj-drawer' },
      bar,
      o.said ? h('p', { class: `pj-said${o.said.bad ? ' bad' : ''}`, role: o.said.bad ? 'alert' : null }, o.said.bad ? h('span', { class: 'dot bad' }) : null, o.said.text) : null,
      p.state === 'error' && p.detail ? h('div', { class: 'dv-err pj-derr' }, h('span', { class: 'dot bad' }), h('span', null, p.detail)) : null,
      h('div', { class: 'pj-dcols' },
        h('section', { class: 'pj-sync-sec', 'aria-label': 'Synced window' }, syncSection(p, o)),
        h('section', { class: 'pj-info-sec', 'aria-label': 'Details' }, details(p), logBox(p, o))));
  }

  /** @param {*} p @param {*} o */
  function syncSection(p, o) {
    const head = h('div', { class: 'pj-sec-h' }, h('h3', null, 'Synced window'), h('span', { class: 'muted' }, '1 at a time'));
    if (p.state === 'stopped' || p.state === 'error') return [head, h('div', { class: 'dv-choices pj-ph' }, 'Start the server to sync it into a Studio window.')];
    if (p.state === 'starting') return [head, h('div', { class: 'dv-choices pj-ph' }, h('span', { class: 'pj-ring' }), `Waiting for the Rojo server on :${p.port}…`)];
    if (!o.windows) return [head, h('div', { class: 'dv-choices pj-ph' }, 'Loading…')];
    const labelOf = (/** @type {string} */ mid) => (map?.machines ?? []).find((/** @type {*} */ m) => m.id === mid)?.label || mid;
    const { choices, refused } = syncChoices(o.windows, map, labelOf);
    const holderId = o.windows.holder?.target_studio_id ?? null;
    const disabled = !hub || Boolean(o.busy);
    const tip = hub ? null : 'Only the hub PC can move a sync';
    const pick = (/** @type {*} */ body) => act('sync', () => post(`/rojo/projects/${encodeURIComponent(p.id)}/sync`, body));
    const choice = (/** @type {*} */ c) => h('div', { class: `dv-choice${c.on ? ' on pj-holder' : ''}` },
      h('span', { class: `radio${c.on ? ' on' : ''}`, 'aria-hidden': 'true' }),
      h('div', { class: 'ct' }, h('div', { class: 'ctitle' }, c.title), h('div', { class: 'csub' }, c.on && c.rojo ? rojoMark(11) : null, c.sub)),
      c.button);
    return [head,
      h('div', { class: 'dv-choices' },
        choices.length ? null : h('div', { class: 'pj-ph in' }, 'No Studio window it can sync to is open.'),
        choices.map((c) => (c.holds
          ? choice({ on: true, rojo: true, title: c.title, sub: `Syncing · ${c.kind}`, button: h('button', { class: 'btn small', disabled, 'data-tip': tip, onclick: () => void pick({ action: 'disconnect' }) }, 'Disconnect') })
          : choice({ title: c.title, sub: `${c.kind}${c.working ? ' · agent working' : ''}`,
            button: h('button', { class: `btn small${c.placeMatches ? ' primary' : ''}`, disabled, 'data-tip': tip, onclick: () => void pick({ action: 'move', target_studio_id: c.id }) }, holderId ? 'Move here' : 'Sync here') }))),
        choice({ on: !holderId, title: 'None', sub: 'Keep serving, sync no window',
          button: holderId ? h('button', { class: 'btn small', disabled, 'data-tip': tip, onclick: () => void pick({ action: 'none' }) }, 'Choose') : null })),
      refused.length ? h('details', { class: 'dv-refused' },
        h('summary', null, `${refused.length} other${refused.length === 1 ? '' : 's'} can't sync`),
        h('ul', null, refused.map((r) => h('li', { 'data-tip': r.why, tabindex: 0 }, r.title)))) : null];
  }

  /** @param {*} p */
  function details(p) {
    const live = p.state === 'running' || p.state === 'syncing';
    return [
      h('div', { class: 'pj-sec-h' }, h('h3', null, 'Details'), p.version ? h('span', { class: 'mono muted' }, `Rojo ${p.version}`) : null),
      h('dl', { class: 'pj-facts' },
        h('dt', null, 'Folder'), h('dd', { class: 'mono', title: p.folderPath }, p.folder),
        h('dt', null, 'Project'), h('dd', { class: 'mono', title: p.projectPath }, p.file),
        h('dt', null, 'Server'), h('dd', null, h('span', { class: 'mono' }, `${p.host}:${p.port}`),
          h('span', { class: 'muted' }, live ? (p.pid ? ` · PID ${p.pid}` : '') : ' · Stopped'))),
    ];
  }

  /** @param {*} p @param {*} o */
  function logBox(p, o) {
    const lines = o.logs?.lines ?? null;
    const asking = o.ask === 'clear';
    return h('div', { class: 'pj-log' },
      h('div', { class: 'pj-sec-h pj-log-h' }, h('h3', null, 'Logs'),
        o.logs?.logPath ? h('span', { class: 'mono muted pj-logname', title: o.logs.logPath }, lastPart(o.logs.logPath)) : null,
        h('span', { class: 'r' }, asking
          ? [h('span', { class: 'muted' }, 'Clear the saved log?'),
            h('button', { class: 'btn small', onclick: () => void act('clear', () => del(`/rojo/projects/${encodeURIComponent(p.id)}/logs`)) }, 'Clear'),
            h('button', { class: 'btn small', onclick: () => { o.ask = null; draw(true); } }, 'Cancel')]
          : [h('button', { class: 'btn small', disabled: !lines?.length, onclick: async () => {
            try { await navigator.clipboard.writeText((lines ?? []).join('\n')); o.copied = true; draw(true); setTimeout(() => { o.copied = false; draw(true); }, COPIED_MS); } catch { o.said = { text: 'Could not copy the log.', bad: true }; draw(true); }
          } }, o.copied ? 'Copied' : 'Copy'),
          hub ? h('button', { class: 'btn small', disabled: !lines?.length, onclick: () => { o.ask = 'clear'; draw(true); } }, 'Clear') : null])),
      h('pre', { class: 'pj-log-pre' }, lines === null ? h('span', { class: 'muted' }, 'Loading…')
        : lines.length ? lines.map((l) => { const x = logLine(l); return h('span', { class: `ln${x.bad ? ' bad' : ''}` }, x.time ? h('span', { class: 't' }, `${x.time} `) : null, x.text, '\n'); })
          : h('span', { class: 'muted' }, 'No log entries')));
  }

  /** @param {*} m */
  function machineCard(m) {
    const st = machineAsk[m.id] ?? { ask: null, busy: false };
    const canStart = m.projects.some((/** @type {*} */ p) => p.state === 'stopped' || p.state === 'error');
    const canStop = m.projects.some((/** @type {*} */ p) => ['running', 'syncing', 'starting'].includes(p.state));
    const summary = machineSummary(m.counts);
    let acts;
    if (st.ask) {
      const n = m.projects.filter((/** @type {*} */ p) => (st.ask === 'start' ? ['stopped', 'error'] : ['running', 'syncing', 'starting']).includes(p.state)).length;
      const syncs = st.ask === 'stop' && m.counts.syncing ? ' Their syncs disconnect.' : '';
      acts = h('div', { class: 'pj-macts pj-ask-inline' },
        h('span', null, `${st.ask === 'start' ? 'Start' : 'Stop'} ${n} project${n === 1 ? '' : 's'} on ${m.label}?${syncs}`),
        h('button', { class: 'btn small', onclick: () => void batch(m, /** @type {*} */ (st.ask), true) }, st.ask === 'start' ? 'Start all' : 'Stop all'),
        h('button', { class: 'btn small', onclick: () => { st.ask = null; draw(true); } }, 'Cancel'));
    } else {
      acts = h('div', { class: 'pj-macts' },
        st.busy ? h('span', { class: 'pj-wait' }, h('span', { class: 'pj-ring' }), 'Working…') : null,
        hub && canStart && m.projects.length > 1 ? h('button', { class: 'btn small pj-ghost', disabled: st.busy, onclick: () => void batch(m, 'start') }, 'Start all') : null,
        hub && canStop && m.projects.length > 1 ? h('button', { class: 'btn small pj-ghost', disabled: st.busy, onclick: () => void batch(m, 'stop') }, 'Stop all') : null,
        m.host ? (m.host.enabled
          ? h('button', { class: 'btn small', onclick: () => ctx.navigate(/** @type {*} */ (m.host).href) }, rojoMark(12), 'Host project')
          : h('span', { class: 'pj-host-off', tabindex: 0, 'data-tip': m.host.tip }, h('button', { class: 'btn small', disabled: true }, rojoMark(12), 'Host project'))) : null);
    }
    const shown = filter === 'active' ? m.projects.filter((/** @type {*} */ p) => p.state !== 'stopped') : m.projects;
    const active = shown.filter((/** @type {*} */ p) => p.state !== 'stopped');
    const stopped = shown.filter((/** @type {*} */ p) => p.state === 'stopped');
    return h('section', { class: 'card pj-machine', 'aria-label': m.label },
      h('div', { class: 'pj-mhead' },
        icon(m.laptop ? 'laptop' : 'monitor'),
        h('span', { class: 'pj-mname' }, m.label),
        m.hub ? h('span', { class: 'tag' }, 'Hub') : m.link ? h('span', { class: 'muted pj-mlink' }, m.link) : null,
        m.offline ? h('span', { class: 'pj-moff', 'data-tip': 'The gateway cannot reach this machine' }, h('span', { class: 'dot bad' }), 'Unreachable') : null,
        summary || m.counts.error ? h('span', { class: 'pj-mmeta' }, summary,
          m.counts.error ? h('span', { class: 'bad' }, `${summary ? ' · ' : ''}`, h('span', { class: 'dot bad' }), `${m.counts.error} failed`) : null) : null,
        acts),
      shown.length ? [
        h('div', { class: 'pj-cols-head', 'aria-hidden': 'true' }, h('span'), h('span', null, 'Project'), h('span', null, 'Port'), h('span', null, 'Sync / status'), h('span')),
        h('ul', { class: 'pj-list' },
          active.map((p) => row(p, open?.id === p.id)),
          active.length && stopped.length ? h('li', { class: 'pj-divider', 'aria-hidden': 'true' }, `Stopped · ${stopped.length}`) : null,
          stopped.map((p) => row(p, open?.id === p.id))),
      ] : h('p', { class: 'pj-none' }, m.projects.length ? 'Nothing active here.' : 'No projects hosted on this machine.'));
  }

  /** @param {boolean} [force] */
  function draw(force = false) {
    const model = list ? projectsModel({ list, map, hub }) : null;
    const sig = JSON.stringify([error, model, filter, open, machineAsk]);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    // Keep the log's scroll where it was, or at its end when it was there.
    const pre = /** @type {HTMLElement|null} */ (root.querySelector('.pj-log-pre'));
    const stick = !pre || pre.scrollTop + pre.clientHeight >= pre.scrollHeight - LOG_STICK_PX;
    const top = pre?.scrollTop ?? 0;
    const pageTop = root.scrollTop;
    if (!model) { render(root, h('div', { class: 'empty' }, error ?? 'Loading…')); return; }
    if (open && !list?.some((p) => p.id === /** @type {*} */ (open).id)) { open = null; syncUrl(); }
    if (!model.machines.length) {
      render(root, h('div', { class: 'card pj-empty' }, rojoMark(28), h('h2', null, 'No Rojo projects yet'),
        h('p', { class: 'muted' }, 'Host a project file on a machine to serve it and sync it into Studio.'),
        hub ? h('button', { class: 'btn', onclick: () => ctx.navigate('#/settings') }, 'Allow a machine to host Rojo projects') : null));
      return;
    }
    const s = model.stats;
    render(root, h('div', { class: 'pj-in' },
      h('div', { class: 'card pj-overview' },
        h('span', { class: 'pj-stat' }, s.syncing ? rojoMark(13) : null, h('b', { class: s.syncing ? null : 'muted' }, String(s.syncing)), h('span', { class: 'muted' }, 'Syncing')),
        h('span', { class: 'pj-stat' }, s.running ? h('span', { class: 'pj-dot live' }) : null, h('b', { class: s.running ? null : 'muted' }, String(s.running)), h('span', { class: 'muted' }, `of ${s.total} running`)),
        s.failed ? h('span', { class: 'pj-stat bad' }, h('span', { class: 'dot bad' }), h('b', null, String(s.failed)), h('span', null, 'Failed')) : null,
        s.version ? h('span', { class: 'pj-overview-r mono muted' }, `Rojo ${s.version}`) : null),
      filter === 'active' && !model.machines.some((m) => m.projects.some((/** @type {*} */ p) => p.state !== 'stopped'))
        ? h('div', { class: 'empty' }, 'No active projects right now. ', h('button', { class: 'btn small', onclick: () => { filter = 'all'; drawActions(); draw(true); } }, 'Show all'))
        : model.machines.map(machineCard)));
    root.scrollTop = pageTop;
    const pre2 = /** @type {HTMLElement|null} */ (root.querySelector('.pj-log-pre'));
    if (pre2) pre2.scrollTop = stick ? pre2.scrollHeight : top;
    if (scrollTo) {
      const li = /** @type {HTMLElement|null} */ (root.querySelector(`[data-project="${CSS.escape(scrollTo)}"]`));
      if (li) {
        li.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        /** @type {HTMLElement|null} */ (li.querySelector('.pj-row'))?.focus({ preventScroll: true });
        scrollTo = null;
      } else if (list) scrollTo = null; // gone: the overview, quietly
    }
  }

  const onKey = (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Escape' && open && !open.ask) { open = null; syncUrl(); draw(true); } };
  document.addEventListener('keydown', onKey);
  const stop = poll(refresh, POLL_MS);
  return () => { stop(); document.removeEventListener('keydown', onKey); render(ctx.actions()); };
}
