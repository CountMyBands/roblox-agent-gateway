// @ts-check
// Projects: every Rojo project, grouped by the machine that hosts it (the user,
// 2026-12-05: "list projects by machine in the projects window"). Devices
// shows only the active ones; this page has them all. Each row: the name, its
// port, and either where it syncs (the Rojo mark, an arrow and the window) or
// its state. Active projects first, the rest quiet below. "Host a Rojo project
// here" under each machine that may host. A click opens the project's picker
// on Devices (#/devices/project/<id>).
import { h, render, icon, rojoMark, poll } from '../ui.js';
import { get, isHub } from '../api.js';
import { buildModel, hostAction, rowTarget } from './devices.js';

const POLL_MS = 3000;

/**
 * The page's model: one entry per machine that hosts projects or may host
 * one, hub first; its projects, active ones first (syncing, then open in a
 * window, then a failed server), each marked active or not.
 * @param {*} map the /api/devices-map answer @param {{hub: boolean, now?: number}} o
 * @returns {{id: string, label: string, hub: boolean, laptop: boolean, host: ReturnType<typeof hostAction>, projects: (* & {active: boolean})[]}[]}
 */
export function projectsModel(map, { hub, now = Date.now() }) {
  const model = buildModel(map, now);
  return model.columns.map((c) => {
    const active = c.groups.filter((g) => g.key === '__projects').flatMap((g) => g.rows).map((r) => ({ ...r, active: true }));
    const rest = (c.hidden ?? []).filter((r) => r.kind === 'rojo').map((r) => ({ ...r, active: false }))
      .sort((a, b) => a.name.localeCompare(b.name));
    active.sort((a, b) => Number(Boolean(b.holder)) - Number(Boolean(a.holder)) || a.name.localeCompare(b.name));
    return { id: c.id, label: c.label, hub: c.hub, laptop: c.laptop, host: hostAction(c, { hub }), projects: [...active, ...rest] };
  }).filter((m) => m.projects.length || m.host?.enabled);
}

/** @param {*} ctx */
export async function mount(ctx) {
  ctx.setTitle('Projects');
  const view = ctx.view();
  const root = h('div', { class: 'pj-page' });
  render(view, root);
  /** @type {*} */ let data = null;
  /** @type {string|null} */ let error = null;
  let lastSig = '';

  async function refresh() {
    try { data = await get('/devices-map'); error = null; } catch (e) { error = e?.status === 401 ? 'Open the dashboard from the app to see your projects.' : 'Could not read the projects.'; }
    draw();
  }

  function draw() {
    const machines = data ? projectsModel(data, { hub: isHub() }) : null;
    const sig = JSON.stringify([error, machines?.map((m) => [m.id, m.label, m.host, m.projects.map((p) => [p.id, p.name, p.port, p.status?.word, p.holderLabel, p.active])])]);
    if (sig === lastSig) return;
    lastSig = sig;
    if (!machines) { render(root, h('div', { class: 'empty' }, error ?? 'Loading…')); return; }
    if (!machines.length) { render(root, h('div', { class: 'empty' }, 'No Rojo projects yet.')); return; }
    render(root, h('div', { class: 'pj-in' }, machines.map((m) => h('section', { class: 'card pj-machine', 'aria-label': m.label },
      h('h2', null, icon(m.laptop ? 'laptop' : 'monitor'), m.label, m.hub ? h('span', { class: 'tag' }, 'Hub') : null),
      m.projects.length ? h('ul', { class: 'pj-list' }, m.projects.map((p) => h('li', { class: p.active ? null : 'quiet' },
        h('button', { class: 'pj-row', onclick: () => { const t = rowTarget(p); if (t) ctx.navigate(`#/devices/project/${encodeURIComponent(t.id)}`); } },
          icon('folder'),
          h('span', { class: 'nm' }, p.name, p.port ? h('span', { class: 'mono muted' }, ` :${p.port}`) : null),
          p.holder
            ? h('span', { class: 'pj-sync' }, rojoMark(12), h('span', { class: 'pj-arrow', 'aria-label': 'syncs to' }, '→'), p.holderLabel)
            : h('span', { class: `r${p.status?.tone === 'crit' ? ' crit' : ''}`, 'data-tip': p.status?.tip || null }, p.status?.word ?? ''))))) : h('p', { class: 'muted pj-none' }, 'No projects here.'),
      m.host ? h('div', { class: 'pj-host' }, m.host.enabled
        ? h('button', { class: 'btn', onclick: () => ctx.navigate(/** @type {*} */ (m.host).href) }, rojoMark(13), 'Host a Rojo project here')
        // The tip sits on a wrapper: a disabled button gets no hover.
        : h('span', { class: 'pj-host-off', tabindex: 0, 'data-tip': m.host.tip }, h('button', { class: 'btn', disabled: true }, rojoMark(13), 'Host a Rojo project here'))) : null))));
  }

  const stop = poll(refresh, POLL_MS);
  return () => stop();
}
