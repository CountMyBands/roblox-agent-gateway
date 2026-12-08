// Add project (#/host-rojo/<machine>; once "Host a Rojo project here"): the window behind the
// button in a machine's side panel on Devices. Shaped like T3 Code's "Add
// project" picker (its command palette's add-project browse and clone flows):
// one box that is a search, a path or a git link, and a list under it.
//   - Empty or a name: the machine's Recent projects (the gateway's own there,
//     then ones added before) and the project files Found in its usual
//     folders (GET /api/rojo/picker/<machine>), filtered by the name.
//   - A path (/, ~, C:\): that folder's sub-folders and project files on that
//     machine (GET /api/rojo/picker/<machine>/list?dir=), filtered by what
//     follows the last separator. ".." goes up, a folder opens, Tab completes.
//   - A git link: one row, Clone, into the machine's games folder
//     (POST /api/rojo/picker/<machine>/clone), which then hosts its project file.
// Picking a project adds it on that machine and starts its server at once
// (POST /api/rojo/projects {machine, projectPath, start: true}); the result is
// one line in the footer. The new project shows in that machine's column on
// the next Devices poll. Only the hub adds projects.
import { h, render, icon, rojoMark, svg, humanError, machineName } from '../ui.js';
import { get, post, isHub } from '../api.js';

const CONFLICT = 409; // not-a-rule: HTTP status of an action the gateway does not take now

/** Line icons only this window uses (16×16, drawn like ui.js icon()). */
const GLYPHS = {
  up: 'M6.5 4 3.5 7l3 3M3.5 7H9a3.5 3.5 0 0 1 3.5 3.5V12',
  file: 'M4 2h5l3 3v9H4zM9 2v3h3',
  link: 'M7 9a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4l-.7.7M9 7a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l.7-.7',
};
/** @param {keyof typeof GLYPHS} name */
const glyph = (name) => svg('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: GLYPHS[name] }));

/** What the window posts to add a project. @param {string} machine @param {string} projectPath */
export function hostBody(machine, projectPath) {
  return { machine, projectPath: String(projectPath ?? '').trim(), start: true };
}

/**
 * Adds the project; never throws. @param {{machine: string, projectPath: string, post: (path: string, body: *) => Promise<*>}} o
 * @returns {Promise<{ok: true, project: *, existing: boolean}|{ok: false, status: number|null, error: string}>}
 */
export async function addProject({ machine, projectPath, post: send }) {
  try {
    const r = await send('/rojo/projects', hostBody(machine, projectPath));
    return { ok: true, project: r?.project ?? null, existing: r?.existing === true };
  } catch (e) {
    const err = /** @type {*} */ (e);
    return { ok: false, status: Number.isInteger(err?.status) ? err.status : null, error: humanError(err, 'Could not add project.') };
  }
}

/**
 * The one result line: grey when it worked or the gateway does not take the
 * action now, a red dot only for something to fix (a wrong path, a machine
 * that can't host).
 * @param {Awaited<ReturnType<typeof addProject>>} out
 * @returns {{text: string, name: string|null, tip: string|null, tone: 'done'|'calm'|'bad'}}
 */
export function resultLine(out) {
  if (out.ok) {
    const name = out.project?.name ?? null;
    return { text: out.existing ? 'Already here' : 'Added', name, tip: out.project?.projectPath ?? null, tone: 'done' };
  }
  if (out.status === CONFLICT) return { text: 'Not available', name: null, tip: null, tone: 'calm' };
  return { text: out.error, name: null, tip: out.error, tone: 'bad' };
}

// ------------------------------------------------------------ the box and its list (pure, tested)

/** What the box holds: a git link, a path on the machine, or a search. @param {string} q @returns {'git'|'path'|'search'} */
export function queryKind(q) {
  const t = String(q ?? '').trim();
  if (!/\s/.test(t) && /^(https:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:)/.test(t)) return 'git';
  if (/^(\/|~|[A-Za-z]:([\\/]|$)|\\\\)/.test(t)) return 'path';
  return 'search';
}

/** The folder part of a typed path (through its last separator) and what follows it. @param {string} q */
export function splitPath(q) {
  const i = Math.max(q.lastIndexOf('/'), q.lastIndexOf('\\'));
  if (i < 0) return { dir: /^[A-Za-z]:$/.test(q) ? `${q}\\` : q === '~' ? '~/' : q, leaf: '' };
  return { dir: q.slice(0, i + 1), leaf: q.slice(i + 1) };
}

/** A typed folder with ~ made the machine's home. @param {string} dir @param {string|null} home @param {string} sep */
export function expandHome(dir, home, sep) {
  if (!home || !dir.startsWith('~')) return dir;
  return dir === '~' || dir === '~/' || dir === '~\\' ? `${home}${sep}` : `${home}${dir.slice(1)}`;
}

/** A path shown short: ~ for the home folder. @param {string} p @param {string|null} home @param {string} sep */
export function tildify(p, home, sep) {
  if (!home) return p;
  const fold = (/** @type {string} */ s) => (sep === '\\' ? s.toLowerCase() : s);
  if (fold(p) === fold(home)) return '~';
  return fold(p).startsWith(fold(home + sep)) ? `~${p.slice(home.length)}` : p;
}

/**
 * Folder entries matching the typed leaf: those starting with it first, then
 * those containing it; hidden ones only when the leaf starts with a dot.
 * @param {{name: string, kind: 'dir'|'project'}[]} entries @param {string} leaf
 */
export function filterEntries(entries, leaf) {
  const l = leaf.toLowerCase();
  const visible = entries.filter((e) => l.startsWith('.') || !e.name.startsWith('.'));
  if (!l) return visible;
  const starts = visible.filter((e) => e.name.toLowerCase().startsWith(l));
  return [...starts, ...visible.filter((e) => !starts.includes(e) && e.name.toLowerCase().includes(l))];
}

/**
 * Shell-style Tab: one match completes whole; several extend the leaf to what they share.
 * @param {{name: string, kind: 'dir'|'project'}[]} entries @param {string} leaf
 * @returns {{name: string, kind: 'dir'|'project'|null}|null}
 */
export function tabComplete(entries, leaf) {
  const l = leaf.toLowerCase();
  const m = entries.filter((e) => e.name.toLowerCase().startsWith(l) && (l.startsWith('.') || !e.name.startsWith('.')));
  if (m.length === 1) return { name: m[0].name, kind: m[0].kind };
  if (m.length < 2) return null;
  let common = m[0].name;
  for (const e of m) while (!e.name.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
  return common.length > leaf.length ? { name: common, kind: null } : null;
}

/** The repo's folder name a link clones as (as the gateway decides it). @param {string} url */
export function repoNameOf(url) {
  const last = String(url).trim().replace(/\/+$/, '').split(/[/:]/).pop() ?? '';
  return last.replace(/\.git$/i, '') || null;
}

/**
 * @typedef {{key: string, kind: 'project'|'dir'|'up'|'clone'|'note', title: string, sub?: string|null, path?: string, tip?: string|null}} Row
 * @typedef {{label: string|null, rows: Row[]}} Group
 * @typedef {{home: string, sep: string, cloneFolder: string, recent: *[], found: *[]}} Picker
 * @typedef {{dir: string, parent: string|null, entries: {name: string, kind: 'dir'|'project'}[], missing?: boolean, outside?: boolean, error?: string}} Listing
 */

/** A project row. @param {*} p @param {string|null} home @param {string} sep @param {string} prefix */
function projectRow(p, home, sep, prefix) {
  const file = String(p.projectPath).split(/[\\/]/).pop() ?? '';
  const stem = file.replace(/\.project\.jsonc?$/i, '');
  return {
    key: `${prefix}:${p.projectPath}`, kind: /** @type {const} */ ('project'), title: p.name, path: p.projectPath,
    sub: `${tildify(p.folder ?? p.projectPath.slice(0, -file.length - 1), home, sep)}${stem && stem !== 'default' ? ` · ${stem}` : ''}`,
    tip: p.projectPath,
  };
}

/**
 * The list under the box.
 * @param {{query: string, picker: Picker|null, listing: Listing|null, cloned?: {dir: string, projects: string[]}|null}} s
 * @returns {Group[]}
 */
export function buildGroups({ query, picker, listing, cloned = null }) {
  const home = picker?.home ?? null;
  const sep = picker?.sep ?? (/^[A-Za-z]:|\\/.test(query) ? '\\' : '/');
  const kind = queryKind(query);
  if (kind === 'git') {
    const url = query.trim();
    const name = repoNameOf(url);
    const into = picker?.cloneFolder && name ? tildify(`${picker.cloneFolder}${sep}${name}`, home, sep) : null;
    return [{ label: null, rows: [{ key: 'clone', kind: 'clone', title: `Clone ${name ?? url}`, sub: into, tip: url }] }];
  }
  if (kind === 'path') {
    if (!listing) return [];
    if (listing.outside) return [{ label: null, rows: [{ key: 'note', kind: 'note', title: 'Outside the home folder' }] }];
    const { leaf } = splitPath(query);
    /** @type {Row[]} */
    const rows = [];
    if (listing.parent && !leaf) rows.push({ key: 'up', kind: 'up', title: '..', path: listing.parent });
    const dir = listing.dir.endsWith(sep) ? listing.dir : `${listing.dir}${sep}`;
    for (const e of filterEntries(listing.entries, leaf)) {
      rows.push(e.kind === 'dir'
        ? { key: `dir:${e.name}`, kind: 'dir', title: e.name, path: `${dir}${e.name}` }
        : { key: `file:${e.name}`, kind: 'project', title: e.name, path: `${dir}${e.name}`, tip: `${dir}${e.name}` });
    }
    if (!rows.length) rows.push({ key: 'note', kind: 'note', title: listing.missing ? 'No such folder' : 'Nothing here' });
    return [{ label: null, rows }];
  }
  /** @type {Group[]} */
  const groups = [];
  const t = query.trim().toLowerCase();
  const match = (/** @type {*} */ p) => !t || String(p.name).toLowerCase().includes(t) || String(p.projectPath).toLowerCase().includes(t);
  if (cloned?.projects.length) {
    groups.push({ label: `In ${String(cloned.dir).split(/[\\/]/).pop()}`, rows: cloned.projects.map((f) => ({ name: (f.split(/[\\/]/).pop() ?? f).replace(/\.project\.jsonc?$/i, ''), projectPath: f })).filter(match).map((p) => projectRow(p, home, sep, 'cloned')) });
  }
  if (!picker) return groups;
  const recent = picker.recent.filter(match);
  if (recent.length) groups.push({ label: 'Recent', rows: recent.map((p) => projectRow(p, home, sep, 'recent')) });
  const found = picker.found.filter(match);
  if (found.length) groups.push({ label: 'Found', rows: found.map((p) => projectRow(p, home, sep, 'found')) });
  if (!groups.length) groups.push({ label: null, rows: [{ key: 'note', kind: 'note', title: t ? 'No match' : 'No projects found', sub: 'A project is a folder with a default.project.json. Type its path or paste a git link.' }] });
  return groups;
}

// ------------------------------------------------------------ the window

/** @param {{rest: string[], overlay: () => HTMLElement, closeOverlay: () => void}} ctx */
export async function mount(ctx) {
  const root = ctx.overlay();
  const machineId = decodeURIComponent(ctx.rest?.[0] ?? '');
  const hub = isHub();
  let alive = true;
  /** @type {*} */ let machine = null;
  try {
    const map = await get('/devices-map');
    machine = (map?.machines ?? []).find((/** @type {*} */ m) => m.id === machineId) ?? null;
  } catch { /* the line below says so */ }
  const label = machineName(machine?.label, machineId);
  const mayHost = Boolean(machine?.roles?.includes('rojoHost'));
  const can = hub && mayHost && Boolean(machine);
  const base = `/rojo/picker/${encodeURIComponent(machineId)}`;

  let query = '';
  /** @type {Picker|null} */ let picker = null;
  /** @type {Map<string, Listing>} folder typed (~ expanded) → its listing */
  const listings = new Map();
  /** @type {Set<string>} */
  const asking = new Set();
  /** @type {{dir: string, projects: string[]}|null} */ let cloned = null;
  /** @type {string|null} */ let highlighted = null;
  /** @type {'adding'|'cloning'|null} */ let busy = null;
  /** @type {ReturnType<typeof resultLine>|null} */ let result = null;

  const sepOf = () => picker?.sep ?? (/^[A-Za-z]:|\\/.test(query) ? '\\' : '/');
  const typedDir = () => expandHome(splitPath(query.trim()).dir, picker?.home ?? null, sepOf());
  const listing = () => (queryKind(query) === 'path' ? listings.get(typedDir()) ?? null : null);
  const groups = () => buildGroups({ query, picker, listing: listing(), cloned });
  const rowsNow = () => groups().flatMap((g) => g.rows).filter((r) => r.kind !== 'note');

  /** Lists the typed folder on the machine once; draws when it comes. */
  async function ask() {
    if (!can || queryKind(query) !== 'path') return;
    const dir = typedDir();
    if (listings.has(dir) || asking.has(dir) || dir.startsWith('~')) return;
    asking.add(dir);
    /** @type {Listing} */
    let out;
    try { out = await get(`${base}/list?dir=${encodeURIComponent(dir)}`); } catch (e) {
      const b = /** @type {*} */ (e)?.body;
      out = { dir, parent: null, entries: [], ...(b?.outside ? { outside: true } : { error: humanError(e, 'Could not open folder.') }) };
    }
    asking.delete(dir);
    listings.set(dir, out);
    if (alive) drawList();
  }

  /** @param {string} next */
  function setQuery(next) {
    query = next;
    highlighted = null;
    if (input.value !== next) { input.value = next; input.setSelectionRange(next.length, next.length); }
    void ask();
    drawList(); drawFooter();
  }

  /** @param {string} projectPath */
  async function add(projectPath) {
    if (busy || !can) return;
    busy = 'adding'; result = null; drawAll();
    result = resultLine(await addProject({ machine: machineId, projectPath, post }));
    busy = null;
    if (alive) drawAll();
  }

  /** @param {string} url */
  async function cloneLink(url) {
    if (busy || !can) return;
    busy = 'cloning'; result = null; drawAll();
    /** @type {*} */
    let r = null;
    try { r = await post(`${base}/clone`, { url }); } catch (e) {
      const err = /** @type {*} */ (e);
      const b = err?.body ?? {};
      busy = null;
      if (b.exists && b.dir) { result = { text: 'Already there', name: null, tip: b.dir, tone: 'calm' }; if (alive) { setQuery(`${b.dir}${sepOf()}`); drawAll(); } return; }
      const cloneErr = humanError(err, 'Could not clone repository.');
      result = err?.status === CONFLICT ? { text: 'Not available', name: null, tip: null, tone: 'calm' } : { text: cloneErr, name: null, tip: cloneErr, tone: 'bad' };
      if (alive) drawAll();
      return;
    }
    busy = null;
    if (r?.project) result = { text: r.existing ? 'Already here' : 'Cloned and added', name: r.project.name, tip: r.project.projectPath, tone: 'done' };
    else if (r?.projects?.length) { cloned = { dir: r.cloned, projects: r.projects }; result = { text: 'Cloned · pick one', name: null, tip: r.cloned, tone: 'calm' }; query = ''; input.value = ''; }
    else if (r?.cloned) { result = { text: 'Cloned · no project file', name: null, tip: r.cloned, tone: 'calm' }; setQuery(`${r.cloned}${sepOf()}`); }
    if (alive) drawAll();
  }

  /** What a row does. @param {Row} row */
  function activate(row) {
    if (busy) return;
    if (row.kind === 'project' && row.path) void add(row.path);
    else if (row.kind === 'dir' && row.path) setQuery(`${tildify(row.path, picker?.home ?? null, sepOf())}${sepOf()}`);
    else if (row.kind === 'up' && row.path) setQuery(`${tildify(row.path, picker?.home ?? null, sepOf())}${/[\\/]$/.test(row.path) ? '' : sepOf()}`);
    else if (row.kind === 'clone') void cloneLink(query.trim());
    input.focus();
  }

  /** Enter or the button: the highlighted row, else what the box holds. */
  function submit() {
    if (result?.tone === 'done' && !highlighted) { ctx.closeOverlay(); return; }
    const rows = rowsNow();
    const row = rows.find((r) => r.key === highlighted);
    if (row) { activate(row); return; }
    const kind = queryKind(query);
    if (kind === 'git') { void cloneLink(query.trim()); return; }
    if (kind === 'path' && /\.project\.jsonc?$/i.test(query.trim())) { void add(expandHome(query.trim(), picker?.home ?? null, sepOf())); return; }
    // A folder with one project file in it hosts that one; else the first row.
    const files = rows.filter((r) => r.kind === 'project');
    if (kind === 'path' && files.length === 1 && !splitPath(query).leaf) { activate(files[0]); return; }
    if (rows[0]) activate(rows[0]);
    else input.focus();
  }

  /** @param {KeyboardEvent} e */
  function onKey(e) {
    if (e.isComposing) return;
    const rows = rowsNow();
    const at = rows.findIndex((r) => r.key === highlighted);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return;
      const next = e.key === 'ArrowDown' ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1); // not-a-rule: list positions
      highlighted = rows[next].key;
      drawList();
      root.querySelector('.hr-row.on')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key === 'Enter') { e.preventDefault(); submit(); return; }
    if (e.key === 'Tab' && queryKind(query) === 'path') {
      const row = rows[at];
      if (row?.kind === 'dir' || row?.kind === 'up') { e.preventDefault(); activate(row); return; }
      const l = listing();
      if (!l) { e.preventDefault(); return; }
      const { dir, leaf } = splitPath(query);
      const done = tabComplete(l.entries, leaf);
      if (!done) return;
      e.preventDefault();
      setQuery(`${dir}${done.name}${done.kind === 'dir' ? sepOf() : ''}`);
    }
  }

  const input = /** @type {HTMLInputElement} */ (h('input', {
    type: 'text', class: 'field mono hr-field', autocomplete: 'off', spellcheck: 'false', 'aria-label': `Project on ${label}`,
    placeholder: 'Search, a path or a git link', disabled: !can,
    oninput: (/** @type {*} */ e) => { cloned = null; setQuery(e.target.value); },
    onkeydown: onKey,
  }));
  const list = h('div', { class: 'hr-list', role: 'listbox', 'aria-label': 'Projects' });
  const footer = h('div', { class: 'wdlg-f' });

  /** The one line in the footer. */
  function line() {
    if (!hub) return h('div', { class: 'addm-line' }, 'Only the hub can add projects');
    if (!machine) return h('div', { class: 'addm-line' }, `No machine '${machineId}'`);
    if (!mayHost) return h('div', { class: 'addm-line', 'data-tip': `Settings › ${label} › Machine may host Rojo projects` }, `${label} may not host projects`);
    if (busy) return h('div', { class: 'addm-line', role: 'status' }, h('span', { class: 'ring' }), busy === 'cloning' ? 'Cloning…' : 'Adding…');
    if (!result) return h('div', { class: 'addm-line' });
    const dot = result.tone === 'bad' ? h('span', { class: 'dot bad' }) : result.tone === 'done' ? h('span', { class: 'dot done' }) : null;
    return h('div', { class: 'addm-line', role: result.tone === 'bad' ? 'alert' : 'status', title: result.tip },
      dot, h('span', { class: 't' }, result.text, result.name ? ' ' : null, result.name ? h('b', null, result.name) : null));
  }

  function drawFooter() {
    const finished = result?.tone === 'done' && !highlighted;
    const kind = queryKind(query);
    const word = finished ? 'Done' : busy === 'cloning' ? 'Cloning…' : busy ? 'Adding…' : kind === 'git' ? 'Clone' : 'Add';
    render(footer, line(), h('div', { class: 'r' }, h('button', { type: 'button', class: 'btn primary', disabled: !can || Boolean(busy), onclick: submit }, word)));
  }

  function drawList() {
    if (!can) { render(list); return; }
    const gs = groups();
    const auto = queryKind(query) !== 'path' && !highlighted;
    const first = gs.flatMap((g) => g.rows).find((r) => r.kind !== 'note');
    render(list, gs.map((g) => [
      g.label ? h('div', { class: 'hr-group' }, g.label) : null,
      g.rows.map((r) => (r.kind === 'note'
        ? h('div', { class: 'empty sm' }, r.title, r.sub ? h('span', { class: 'sub' }, r.sub) : null)
        : h('div', {
          class: `hr-row${r.key === highlighted || (auto && r === first) ? ' on' : ''}`, role: 'option', 'aria-selected': String(r.key === highlighted), title: r.tip ?? null, 'aria-disabled': busy ? 'true' : null,
          onmousedown: (/** @type {MouseEvent} */ e) => e.preventDefault(),
          onclick: () => activate(r),
        },
        r.kind === 'dir' ? icon('folder') : r.kind === 'up' ? glyph('up') : r.kind === 'clone' ? glyph('link') : glyph('file'),
        h('span', { class: 'tx' }, h('span', { class: 'nm' }, r.title), r.sub ? h('span', { class: 'sub' }, r.sub) : null)))),
    ]));
  }

  function drawAll() {
    input.disabled = !can || Boolean(busy);
    drawList(); drawFooter();
    if (!busy && can) input.focus();
  }

  render(root, h('div', { class: 'scrim', onclick: (/** @type {*} */ e) => { if (e.target === e.currentTarget) ctx.closeOverlay(); } },
    h('div', { class: 'window dlg wdlg hr', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'hr-t' },
      h('div', { class: 'wdlg-h' }, h('h2', { id: 'hr-t', class: 'hr-title' }, rojoMark(16), 'Add project', h('span', { class: 'hr-on' }, label)),
        h('button', { type: 'button', class: 'wdlg-x', 'aria-label': 'Close', onclick: () => ctx.closeOverlay() }, icon('close'))),
      h('div', { class: 'wdlg-b' }, h('div', { class: 'hr-box' }, icon('search'), input), list),
      footer)));
  drawAll();

  if (can) {
    try { picker = await get(base); } catch { picker = null; /* the box still takes a path or a link */ }
    if (alive) { drawList(); void ask(); }
  }
  return () => { alive = false; };
}
