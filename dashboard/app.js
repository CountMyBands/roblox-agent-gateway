// The dashboard shell: permanent 216px sidebar, hash routing, fixed-slot topbar
// Triage Pill + Ctrl+K Jump bar, Return chip, and pop-up overlays (Settings,
// Connect, Add machine, Host Rojo). Follow docs/DESIGN.md.
//
// Never a blank page (the user, 2026-12-05: "i clicked on uploads and the app
// broke"). The title and sidebar follow the click at once. A page whose code or
// data can't be fetched because the gateway is restarting shows a quiet
// "Gateway restarting… reconnecting" and mounts again by itself when the
// gateway answers. A page that throws shows "This page hit an error" with Retry
// (the error goes to the console), and the sidebar keeps working.
import { h, render, navIcon, icon, poll, onPollError, clearToast, humanError, machineName, syncDownLoud, syncDownStatus, problemOf, problemTodo, windowProblemKey, localTime, trapDialogTab } from './ui.js';
import { get, getShared, signedIn, reachable, isHub, can, loadPermissions } from './api.js';
import { settingsJumpRows } from './jump.js';
import { studioName, copyTitle } from './names.js';

/** A page's code that hasn't arrived after this long: the gateway is asked whether it still answers. It does: keep waiting, the PC is only busy. */
const VIEW_LOAD_TIMEOUT_MS = 8000;
/** Reconnect checks while the gateway is down: 1 s, 2 s, 4 s, then every 8 s. */
const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000];
/** How long a restart may take before the quiet line becomes the red alert (agents can't reach Studio). */
const DOWN_ALERT_AFTER_MS = 60000;
const SHELL_POLL_MS = 4000;

/** @param {string} file the view's file name in ./views/ */
const loader = (file) => (/** @type {number} */ attempt) => import(`./views/${file}${attempt ? `?retry=${attempt}` : ''}`);
const TABS = [
  { id: 'devices', label: 'Devices', icon: 'devices', load: loader('devices.js') },
  { id: 'projects', label: 'Projects', icon: 'projects', load: loader('projects.js') },
  { id: 'uploads', label: 'Uploads', icon: 'uploads', load: loader('uploads.js') },
  { id: 'keys', label: 'Keys', icon: 'keys', load: loader('keys.js') },
  { id: 'activity', label: 'Activity', icon: 'activity', load: loader('activity.js') },
];
const OVERLAYS = {
  settings: loader('settings.js'),
  connect: loader('connect.js'),
  'add-machine': loader('addMachine.js'),
  'host-rojo': loader('hostRojo.js'),
  'rojo-log': loader('rojoLog.js'),
};

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
let cleanupView = null; let cleanupOverlay = null; let currentTab = null; let currentSig = '';
let currentOverlay = null; let currentOverlaySig = ''; let overlayMounted = false;
let overlaySeq = 0;
/** Loaded view/overlay modules keyed by `${key}@${attempts}` so revisits skip import() + Loading flash while Retry still refetches fresh. @type {Map<string, *>} */
const moduleCache = new Map();
/** Keep-alive detached tab panes so tab switches swap live DOM in <0.2ms with zero rebuilds or fetches. @type {Map<string, {pane: HTMLElement, actions: HTMLElement, cleanup: (() => void)|null, attempt: number, scrollTop: number, sig: string}>} */
const tabPanes = new Map();

function evictTab(tabId) {
  const entry = tabPanes.get(tabId);
  if (!entry) return;
  tabPanes.delete(tabId);
  try { entry.cleanup?.(); } catch (e) { console.error('[dashboard] a page failed to clean up', e); }
}
function evictAllTabs() {
  for (const id of [...tabPanes.keys()]) evictTab(id);
}
let uploadsWaiting = 0;
let keysAlerts = 0; let keysCritical = false;
let devicesBroken = 0; let devicesCritical = false;
let downSince = null;
let gatewayVersion = null;
let doorwayDown = null;
let viewState = 'loading';
let viewProblem = null;
/** Each page's own reads (ctx.read): when one last worked, and whether the newest one failed. @type {Map<string, {at: number|null, failed: boolean}>} */
const pageReads = new Map();
let mountSeq = 0;
let attempts = 0;

/** Latest shell snapshot for Triage Pill + Ctrl+K Jump Bar. */
let shellData = { map: null, keys: null };
/** Return trail for cross-tab jumps: { label, hash } | null. */
let returnTrail = null;
/** @type {{label: string, sub: string, hash: string, kind: string}[]} */
const recents = [];
let jumpOpen = false;
let jumpQuery = '';
let jumpIdx = 0;

/** A route's signature, to tell a changed one. @param {{tab: string, rest: string[], query: URLSearchParams}} r */
const routeSig = (r) => `${r.tab}|${r.rest.join('/')}|${r.query.toString()}`;

/** @returns {{tab: string, overlay: string|null, rest: string[], query: URLSearchParams}} */
function parse(rawHash = location.hash) {
  const cleaned = rawHash.replace(/^#\/?/, '');
  const qAt = cleaned.indexOf('?');
  const pathPart = qAt >= 0 ? cleaned.slice(0, qAt) : cleaned;
  const query = new URLSearchParams(qAt >= 0 ? cleaned.slice(qAt + 1) : '');
  const parts = pathPart.split('/').filter(Boolean);
  if (parts[0] && OVERLAYS[parts[0]]) return { tab: currentTab ?? 'devices', overlay: parts[0], rest: parts.slice(1), query };
  const tab = TABS.some((t) => t.id === parts[0]) ? parts[0] : 'devices';
  return { tab, overlay: null, rest: parts.slice(1), query };
}

function recordRecent(label, sub, hash, kind) {
  if (!label || !hash) return;
  const i = recents.findIndex((x) => x.hash === hash);
  if (i >= 0) recents.splice(i, 1);
  recents.unshift({ label, sub, hash, kind });
  if (recents.length > 6) recents.length = 6;
}

function jumpTo(targetHash, { fromLabel = '', fromHash = location.hash } = {}) {
  if (fromLabel && fromHash) returnTrail = { label: fromLabel, hash: fromHash };
  location.hash = targetHash;
}

function clearReturn() {
  returnTrail = null;
  drawReturn();
}

let lastReturnSig = null;
function drawReturn() {
  const slot = $('return-slot');
  if (!slot) return;
  const sig = returnTrail ? `${returnTrail.label}|${returnTrail.hash}` : '';
  if (sig === lastReturnSig) return;
  lastReturnSig = sig;
  if (!returnTrail) { render(slot); return; }
  const { label, hash } = returnTrail;
  render(slot, h('button', {
    class: 'return-chip', type: 'button',
    onclick: () => { returnTrail = null; location.hash = hash; },
  }, `← ${label}`));
}

const SEEN_HOLDS_KEY = 'rag.seenHeldKeys';
const holdToken = (k) => `${k.id}:${k.held?.at ?? 'held'}`;
const isModeratedHold = (k) => Boolean(k && (k.status === 'moderated' || k.held) && k.held?.source !== 'manual' && k.status !== 'held');
let seenHoldsRaw = undefined;
/** @type {Set<string>} */
let seenHoldsCache = new Set();
function readSeenHolds() {
  try {
    const raw = localStorage.getItem(SEEN_HOLDS_KEY) || '[]';
    if (raw === seenHoldsRaw) return seenHoldsCache;
    seenHoldsRaw = raw;
    seenHoldsCache = new Set(JSON.parse(raw));
    return seenHoldsCache;
  } catch { return new Set(); }
}
function markHoldsSeen(keys) {
  const held = (keys ?? []).filter(isModeratedHold);
  if (!held.length) return false;
  const current = readSeenHolds();
  /** @type {Set<string>|null} */
  let next = null;
  for (const k of held) {
    const tok = holdToken(k);
    if (!current.has(tok)) {
      if (!next) next = new Set(current);
      next.add(tok);
    }
  }
  if (next) {
    try {
      const raw = JSON.stringify([...next]);
      localStorage.setItem(SEEN_HOLDS_KEY, raw);
      seenHoldsRaw = raw;
      seenHoldsCache = next;
      return true;
    } catch { return false; }
  }
  return false;
}

/** @typedef {{sev: 'crit'|'warn', label: string, sub: string, hash: string, icon: string, count?: number}} NeedsItem */

/** A problem's own icon and level (ui.js PROBLEMS), the same as on its page: red when it stops working. @param {string} key @returns {{sev: 'crit'|'warn', icon: string}} */
const lookOf = (key) => { const p = problemOf(key); return { sev: p.level === 'critical' ? 'crit' : 'warn', icon: p.icon }; };

/**
 * What needs you on Keys, one item per key to look at however many slots it signs (one thing to do is one row): the
 * sidebar's badge and the pill both count these, so they agree.
 * @returns {NeedsItem[]}
 */
function keysNeedYou() {
  const { keys = [], slots = [], cookie = null } = shellData.keys ?? {};
  const seen = readSeenHolds();
  /** @type {Map<string, *>} the slot that says what is wrong with each key: a failed check before a missing scope */
  const bad = new Map();
  for (const s of slots) {
    if (s.use === 'openCloud' || s.generic || s.fallback || (s.status !== 'missing' && s.status !== 'failed')) continue;
    const id = s.keyId ?? s.use;
    if (!bad.has(id) || s.status === 'failed') bad.set(id, s);
  }
  return [
    ...keys.filter((/** @type {*} */ k) => isModeratedHold(k) && !seen.has(holdToken(k)))
      .map((/** @type {*} */ k) => ({ ...lookOf('keyHeld'), label: `Key ${k.label || k.id} is held`, sub: 'Keys', hash: `#/keys?key=${encodeURIComponent(k.id)}` })),
    ...[...bad.values()].map((s) => ({ ...lookOf(s.status === 'missing' ? 'scopeMissing' : 'keyCheckFailed'), label: `Key ${s.keyLabel || s.label} ${s.status === 'missing' ? 'is missing a permission' : 'needs a check'}`, sub: 'Keys', hash: `#/keys?focus=${encodeURIComponent(s.use)}` })),
    ...(cookie?.set && cookie.valid === false ? [{ ...lookOf('cookieInvalid'), label: 'Roblox cookie invalid', sub: 'Keys', hash: '#/keys' }] : []),
  ];
}
/** The sidebar's Keys badge from that list. */
function countKeys() {
  const items = keysNeedYou();
  keysAlerts = items.length;
  keysCritical = items.some((it) => it.sev === 'crit');
}

/**
 * Everything that needs you: one item per red or amber icon on Devices and Projects (a machine's worst problem, each
 * window's, each project's; 2026-12-07: the count must match the icons), then Uploads / Keys.
 * A machine that is offline or fixing itself is not here: nothing for the user to do (Devices shows it dimmed or grey).
 */
function needsYouItems() {
  /** @type {NeedsItem[]} */
  const items = [];
  const IN = { inline: true };
  const machines = shellData.map?.machines ?? [];
  /** @type {Map<string, *>} */
  const machineById = new Map();
  for (const m of machines) {
    machineById.set(m.id, m);
    if (m.enabled === false) continue;
    const name = machineName(m.label, m.id);
    const at = `#/devices/machine/${encodeURIComponent(m.id)}`;
    /** @type {string|null} */ let what = null;
    /** @type {string} */ let key = '';
    // The machine's worst problem, from the gateway's one list (machines[].problems), as Devices shows it.
    const top = Array.isArray(m.problems) ? m.problems[0] : null;
    if (m.state !== 'connected') {
      if (m.reason === 'pairingRejected' || m.reason === 'pairingMissing') { what = problemTodo('pair', IN); key = 'pair'; }
      else if (m.problems?.some((/** @type {*} */ p) => p?.key === 'appTooOld')) { what = problemTodo('appTooOld', IN); key = 'appTooOld'; }
    } else if (top?.key) { what = problemTodo(top.key, IN) ?? 'needs you'; key = top.key; }
    if (what) { items.push({ ...lookOf(key), label: `${name}: ${what}`, sub: 'Devices', hash: at }); }
  }
  // Every window with a red or amber icon on the map is its own item (the user 2026-12-07: "it says 1 needs you but theres
  // 2 errors"): someone counting icons sees the same number. The same order as Devices' windowStatus: a window of
  // yours not answering, its health, an old plugin. A test copy not answering is grey (the gateway closes it): not here.
  for (const s of shellData.map?.studios ?? []) {
    const m = machineById.get(s.machine);
    if (!m || m.enabled === false || m.state !== 'connected') continue;
    const reason = windowProblemKey(s);
    if (!reason || problemOf(reason).level === 'fixing') continue;
    const what = problemTodo(reason, IN) ?? 'needs you';
    items.push({ ...lookOf(reason), label: `${studioName({ target_studio_id: s.id }, s, shellData.map)}: ${what}`, sub: machineName(m.label, m.id), hash: `#/devices/window/${encodeURIComponent(s.id)}` });
  }
  // A restart of yours that didn't reopen: its red row on the map.
  for (const rs of shellData.map?.restarting ?? []) {
    if (!rs?.error) continue;
    items.push({ ...lookOf('didntReopen'), label: `${rs.name || rs.id}: ${problemTodo('didntReopen', IN)}`, sub: machineName(machineById.get(rs.machine)?.label, rs.machine), hash: `#/devices/machine/${encodeURIComponent(rs.machine)}` });
  }
  for (const r of shellData.map?.rojo ?? []) {
    if (r.missing && r.state !== 'running' && r.state !== 'starting') {
      items.push({ ...lookOf('folderMissing'), label: `${r.name || r.project}: ${problemTodo('folderMissing', IN)}`, sub: 'Projects', hash: `#/projects/${encodeURIComponent(r.project)}` });
    } else if (r.state === 'error') {
      items.push({ ...lookOf('rojoFailed'), label: `${r.name || r.project}: ${problemTodo('rojoFailed', IN)}`, sub: 'Projects', hash: `#/projects/${encodeURIComponent(r.project)}` });
    } else if (syncDownLoud(r.syncDown)) {
      // A dropped sync is quiet unless the gateway's reconnects keep failing or a run needs it (the user 2026-12-06).
      const key = syncDownStatus(r.syncDown, r.name || r.project).key;
      items.push({ ...lookOf(key), label: `${r.name || r.project}: ${problemTodo(key, IN) ?? 'sync needed'}`, sub: `Devices · ${r.syncDown.label || r.syncDown.studioId}`, hash: `#/devices/rojo/${encodeURIComponent(r.project)}` });
    }
  }
  if (uploadsWaiting > 0) {
    items.push({ sev: 'warn', label: `${uploadsWaiting} ${uploadsWaiting === 1 ? 'upload' : 'uploads'} waiting`, sub: 'Uploads', hash: '#/uploads', icon: 'uploads', count: uploadsWaiting });
  }
  items.push(...keysNeedYou());
  items.sort((a, b) => Number(a.sev !== 'crit') - Number(b.sev !== 'crit'));
  return items;
}

// The pill is one button patched in place: the shell redraws every few seconds, and a rebuilt button loses a click whose
// press and release straddle the redraw (QA 2026-12-06). It is one amber count, "2 need you" (the user 2026-12-07: "the
// top-bar pill becomes a single count"); a click opens the list, each row one short line that goes there.
/** @type {HTMLButtonElement|null} */ let triageBtn = null;
/** @type {HTMLElement|null} */ let triageMenu = null;
let triageSig = '';
function closeTriage() {
  triageMenu?.remove();
  triageMenu = null;
  triageBtn?.setAttribute('aria-expanded', 'false');
}
function openTriage() {
  const slot = $('triage-slot');
  const items = needsYouItems();
  if (!slot || !items.length) return;
  closeTriage();
  const curLabel = TABS.find((t) => t.id === currentTab)?.label ?? 'Devices';
  triageMenu = h('div', { class: 'triage-menu', role: 'menu' }, items.map((it) => h('button', {
    type: 'button', class: 'triage-row', role: 'menuitem',
    onclick: () => { closeTriage(); jumpTo(it.hash, { fromLabel: curLabel, fromHash: location.hash }); },
  }, h('span', { class: `t-ic ${it.sev}` }, icon(/** @type {*} */ (it.icon))), h('span', { class: 't-txt' }, it.label), h('span', { class: 't-sub' }, it.sub))));
  slot.append(triageMenu);
  triageBtn?.setAttribute('aria-expanded', 'true');
  /** @type {HTMLButtonElement|null} */ (triageMenu.querySelector('.triage-row'))?.focus();
}
document.addEventListener('mousedown', (e) => { if (triageMenu && !$('triage-slot')?.contains(/** @type {Node} */ (e.target))) closeTriage(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && triageMenu) { closeTriage(); triageBtn?.focus(); } });
function drawTriage(precomputed = null) {
  const slot = $('triage-slot');
  if (!slot) return;
  const items = precomputed ?? needsYouItems();
  if (!items.length) { closeTriage(); triageSig = ''; triageBtn = null; render(slot); return; }
  if (!triageBtn || !triageBtn.isConnected || triageBtn.parentElement !== slot) {
    triageBtn = /** @type {HTMLButtonElement} */ (h('button', {
      type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: () => { if (triageMenu) closeTriage(); else openTriage(); },
    }));
    triageSig = '';
    render(slot, triageBtn);
  }
  // As many as the sidebar's badges add up to: two waiting uploads are one row in the list and count as two.
  const total = items.reduce((n, it) => n + (it.count ?? 1), 0);
  const sig = items.map((it) => `${it.sev}:${it.label}`).join('|');
  if (sig === triageSig) return;
  triageSig = sig;
  // Red when anything has stopped working (items are worst first), else amber.
  const worst = items[0].sev === 'crit' ? 'bad' : 'warn';
  triageBtn.className = `triage-pill ${worst}`;
  triageBtn.replaceChildren(h('span', { class: `dot ${worst}` }),h('span', { class: 't-txt' }, `${total} need${total === 1 ? 's' : ''} you`));
  if (triageMenu) openTriage();
}

function buildJumpRows(q) {
  const t = q.trim().toLowerCase();
  /** @type {{group: string, rows: {label: string, sub: string, hash: string, sev?: 'crit'|'warn', ic: string}[]}[]} */
  const groups = [];
  const match = (label, sub) => !t || `${label} ${sub}`.toLowerCase().includes(t);

  const needs = needsYouItems().filter((x) => match(x.label, x.sub));
  if (needs.length) groups.push({ group: 'Needs you', rows: needs.map((x) => ({ label: x.label, sub: x.sub, hash: x.hash, sev: x.sev, ic: x.icon })) });

  if (!t && recents.length) {
    groups.push({ group: 'Recent', rows: recents.map((r) => ({ label: r.label, sub: r.sub, hash: r.hash, ic: r.kind || 'devices' })) });
  }

  const mLabel = (id) => machineName((shellData.map?.machines ?? []).find((m) => m.id === id)?.label, id);
  /** @type {{label: string, sub: string, hash: string, ic: string}[]} */
  const things = [];
  for (const m of shellData.map?.machines ?? []) {
    if (match(machineName(m.label, m.id), 'machine settings devices')) {
      things.push({ label: machineName(m.label, m.id), sub: 'Devices', hash: `#/devices/machine/${encodeURIComponent(m.id)}`, ic: 'monitor' });
      if (t) things.push({ label: `${machineName(m.label, m.id)} settings`, sub: 'Settings', hash: `#/settings/machine/${encodeURIComponent(m.id)}`, ic: 'settings' });
    }
  }
  for (const c of shellData.map?.testCopies ?? []) {
    if (c.state === 'players') continue; // a test's own Studios: its copy is the thing to find
    const label = copyTitle(c, shellData.map);
    if (match(label, `test copy ${c.project || ''}`)) {
      things.push({ label, sub: 'Devices', hash: `#/devices/copy/${encodeURIComponent(c.target)}`, ic: 'flask' });
    }
  }
  for (const s of shellData.map?.studios ?? []) {
    if (s.kind === 'testCopy' || s.kind === 'playSession') continue;
    const label = studioName({ target_studio_id: s.id }, s, shellData.map);
    const where = mLabel(s.machine);
    if (match(label, `studio window ${where}`)) {
      things.push({ label, sub: where, hash: `#/devices/window/${encodeURIComponent(s.id)}`, ic: 'studio' });
    }
  }
  for (const r of shellData.map?.rojo ?? []) {
    if (match(r.name || r.project, 'rojo project')) {
      things.push({ label: r.name || r.project, sub: 'Devices', hash: `#/devices/rojo/${encodeURIComponent(r.project)}`, ic: 'folder' });
    }
  }
  for (const k of shellData.keys?.keys ?? []) {
    if (match(k.label, 'key api open cloud')) {
      things.push({ label: k.label, sub: 'Keys', hash: `#/keys?key=${encodeURIComponent(k.id)}`, ic: 'key' });
    }
  }
  for (const tab of TABS) {
    if (match(tab.label, 'tab page')) things.push({ label: tab.label, sub: '', hash: `#/${tab.id}`, ic: tab.icon });
  }
  if (match('Settings', 'rules preferences')) things.push({ label: 'Settings', sub: '', hash: '#/settings', ic: 'settings' });
  things.push(...settingsJumpRows(t));
  if (match('Connect', 'mcp client claude codex cursor')) things.push({ label: 'Connect', sub: '', hash: '#/connect', ic: 'connect' });
  if (things.length) groups.push({ group: t ? 'Matches' : 'Go to', rows: things.slice(0, t ? 12 : 8) });
  return groups;
}

function openJump() {
  jumpOpen = true; jumpQuery = ''; jumpIdx = 0;
  drawJump();
  /** @type {HTMLInputElement|null} */ ($('jump')?.querySelector('input'))?.focus();
}

function closeJump() {
  jumpOpen = false;
  if ($('jump')) render($('jump'));
}

function drawJump() {
  const host = $('jump');
  if (!host) return;
  if (!jumpOpen) { render(host); return; }
  const go = (row) => {
    const curLabel = TABS.find((t) => t.id === currentTab)?.label ?? 'Devices';
    closeJump();
    jumpTo(row.hash, { fromLabel: curLabel, fromHash: location.hash });
  };
  /** @type {*[]} */
  let flatRows = [];
  /** @type {HTMLButtonElement[]} */
  let rowEls = [];
  const setJumpIdx = (nextIdx, { scroll = false } = {}) => {
    const clamped = flatRows.length ? Math.max(0, Math.min(flatRows.length - 1, nextIdx)) : 0;
    if (clamped === jumpIdx && rowEls[clamped]?.classList.contains('on')) return;
    rowEls[jumpIdx]?.classList.remove('on');
    jumpIdx = clamped;
    const cur = rowEls[jumpIdx];
    if (cur) {
      cur.classList.add('on');
      if (scroll) cur.scrollIntoView?.({ block: 'nearest' });
    }
  };
  const inputEl = h('input', {
    type: 'text', value: jumpQuery, placeholder: 'Jump to anything…',
    'aria-label': 'Jump to anything',
    oninput: (e) => { jumpQuery = e.target.value; jumpIdx = 0; drawJumpList(); },
    onkeydown: (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setJumpIdx(jumpIdx + 1, { scroll: true }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setJumpIdx(jumpIdx - 1, { scroll: true }); }
      else if (e.key === 'Enter' && flatRows[jumpIdx]) { e.preventDefault(); go(flatRows[jumpIdx]); }
      else if (e.key === 'Escape') { e.preventDefault(); closeJump(); }
    },
  });
  const listEl = h('div', { class: 'jump-list', role: 'listbox' });
  const drawJumpList = () => {
    const gs = buildJumpRows(jumpQuery);
    flatRows = [];
    rowEls = [];
    let idx = 0;
    const nodes = gs.length ? gs.map((g) => [
      h('div', { class: 'jump-grp' }, g.group),
      g.rows.map((r) => {
        const myIdx = idx++;
        flatRows.push(r);
        const btn = /** @type {HTMLButtonElement} */ (h('button', {
          class: `jump-row${myIdx === jumpIdx ? ' on' : ''}`, type: 'button', role: 'option',
          onmouseenter: () => { setJumpIdx(myIdx); },
          onclick: () => go(r),
        },
        r.sev ? h('span', { class: `dot ${r.sev === 'crit' ? 'bad' : 'warn'}` }) : icon(/** @type {*} */ (r.ic)),
        h('span', { class: 'j-nm' }, r.label),
        r.sub ? h('span', { class: 'j-sub' }, r.sub) : null,
        h('span', { class: 'j-r' }, '↵')));
        rowEls.push(btn);
        return btn;
      }),
    ]) : h('div', { class: 'empty', style: { padding: '24px' } }, 'Nothing matches.');
    if (jumpIdx >= flatRows.length) jumpIdx = Math.max(0, flatRows.length - 1);
    render(listEl, nodes);
    if (rowEls[jumpIdx] && !rowEls[jumpIdx].classList.contains('on')) rowEls[jumpIdx].classList.add('on');
  };
  drawJumpList();
  render(host, h('div', { class: 'jump-scrim', onclick: (e) => { if (e.target === e.currentTarget) closeJump(); } },
    h('div', { class: 'jump-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Jump bar' },
      h('div', { class: 'jump-in' }, icon('search'), inputEl, h('kbd', { class: 'kbd' }, 'Esc'),
        h('button', { class: 'jump-x', type: 'button', 'aria-label': 'Close', onclick: () => closeJump() }, icon('close'))),
      listEl,
      h('div', { class: 'jump-foot' },
        h('span', null, h('kbd', { class: 'kbd' }, '↑↓'), ' navigate'),
        h('span', null, h('kbd', { class: 'kbd' }, '↵'), ' jump'),
        h('span', null, h('kbd', { class: 'kbd' }, 'Esc'), ' close')))));
}

/** Persistent sidebar DOM references — built once and patched in place so 4s polls and clicks never rebuild Lucide SVGs. */
let sideBuilt = false;
/** @type {Map<string, HTMLAnchorElement>} */ const navLinks = new Map();
/** @type {HTMLSpanElement|null} */ let devDotEl = null;
/** @type {HTMLSpanElement|null} */ let upCountEl = null;
/** @type {HTMLSpanElement|null} */ let keyCountEl = null;
/** @type {HTMLAnchorElement|null} */ let settingsLinkEl = null;
/** @type {HTMLAnchorElement|null} */ let connectLinkEl = null;
/** @type {HTMLElement|null} */ let versionEl = null;
let lastSideSig = '';

function ensureSidebar() {
  if (sideBuilt) return;
  sideBuilt = true;
  const jumpSlot = $('side-jump');
  if (jumpSlot) {
    render(jumpSlot, h('button', {
      class: 'side-jump', type: 'button',
      onclick: () => openJump(),
    }, icon('search'), h('span', null, 'Jump to…'), h('kbd', { class: 'kbd' }, 'Ctrl+K')));
  }
  const navNodes = TABS.map((t) => {
    const a = /** @type {HTMLAnchorElement} */ (h('a', {
      href: `#/${t.id}`,
      onclick: () => clearReturn(),
    }, navIcon(t.icon), t.label));
    navLinks.set(t.id, a);
    return a;
  });
  render($('nav'), navNodes);
  settingsLinkEl = /** @type {HTMLAnchorElement} */ (h('a', { href: '#/settings' }, navIcon('settings'), 'Settings'));
  connectLinkEl = /** @type {HTMLAnchorElement} */ (h('a', { href: '#/connect' }, navIcon('connect'), 'Connect'));
  versionEl = h('div', { class: 'version' });
  render($('side-foot'), settingsLinkEl, connectLinkEl, versionEl);
}

function drawSidebar() {
  ensureSidebar();
  const route = parse();
  const sig = `${route.tab}|${route.overlay ?? ''}|${devicesBroken}|${uploadsWaiting}|${keysAlerts}|${keysCritical ? 1 : 0}|${gatewayVersion ?? ''}`;
  if (sig === lastSideSig) return;
  lastSideSig = sig;
  for (const t of TABS) {
    const a = navLinks.get(t.id);
    if (!a) continue;
    const on = route.tab === t.id;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const devA = navLinks.get('devices');
  if (devA) {
    if (devicesBroken) {
      if (!devDotEl) devDotEl = /** @type {HTMLSpanElement} */ (h('span', { class: 'count' }));
      devDotEl.className = `count${devicesCritical ? ' bad' : ''}`;
      devDotEl.textContent = String(devicesBroken);
      if (!devDotEl.isConnected) devA.appendChild(devDotEl);
    } else if (devDotEl?.isConnected) devDotEl.remove();
  }
  const upA = navLinks.get('uploads');
  if (upA) {
    if (uploadsWaiting) {
      if (!upCountEl) upCountEl = /** @type {HTMLSpanElement} */ (h('span', { class: 'count' }));
      upCountEl.textContent = String(uploadsWaiting);
      if (!upCountEl.isConnected) upA.appendChild(upCountEl);
    } else if (upCountEl?.isConnected) upCountEl.remove();
  }
  const keyA = navLinks.get('keys');
  if (keyA) {
    if (keysAlerts) {
      if (!keyCountEl) keyCountEl = /** @type {HTMLSpanElement} */ (h('span', { class: 'count' }));
      keyCountEl.className = `count${keysCritical ? ' bad' : ''}`;
      keyCountEl.textContent = String(keysAlerts);
      if (!keyCountEl.isConnected) keyA.appendChild(keyCountEl);
    } else if (keyCountEl?.isConnected) keyCountEl.remove();
  }
  settingsLinkEl?.classList.toggle('on', route.overlay === 'settings');
  connectLinkEl?.classList.toggle('on', route.overlay === 'connect');
  if (versionEl) versionEl.textContent = gatewayVersion ? `v${gatewayVersion}` : '';
}

const ctxBase = {
  view: () => $('view'),
  actions: () => $('actions'),
  setTitle: (t) => { $('title').textContent = t; document.title = `${t} · Roblox Agent Gateway`; },
  navigate: (hash) => { location.hash = hash; },
  jumpTo,
  clearReturn,
  recordRecent,
  overlay: () => $('overlay'),
  closeOverlay: () => { location.hash = `#/${currentTab ?? 'devices'}`; },
};

/** A quiet in-place state: a small grey line, an optional button. */
function quiet(kind, text, button = null) {
  return h('div', { class: `view-state ${kind}`, role: 'status', 'data-state': kind }, h('span', { class: 'view-state-dot' }), h('span', null, text), button);
}

/** True when a failure means the gateway isn't answering (not a bug in the page). */
async function gatewayGone(e) {
  if (e?.status && e.status < 500) return false;
  return !(await reachable());
}

/** Loads a view module: cached once loaded for instant revisits, a fresh fetch on retry. It waits for as long as the gateway answers. */
async function loadModule(key, load) {
  const cacheKey = `${key}@${attempts}`;
  const cached = moduleCache.get(cacheKey);
  if (cached) return cached;
  try {
    const loading = load(attempts);
    for (;;) {
      let timer = 0;
      const late = new Promise((resolve) => { timer = window.setTimeout(() => resolve(null), VIEW_LOAD_TIMEOUT_MS); });
      const mod = await Promise.race([loading, late]).finally(() => clearTimeout(timer));
      if (mod) { moduleCache.set(cacheKey, mod); return mod; }
      if (!(await reachable())) throw new Error('The page did not arrive in time');
    }
  } catch (e) {
    attempts += 1;
    throw e;
  }
}

/** Mounts or resumes the current tab; any failure leaves a quiet state in its place, never an empty page. */
async function mountTab(r, { force = false } = {}) {
  const seq = ++mountSeq;
  clearToast({ keepUndo: true });
  const viewEl = $('view');
  const actionsEl = $('actions');
  // Preserve the outgoing tab's scroll position when keeping it alive off-DOM.
  if (currentTab && tabPanes.has(currentTab)) {
    const prev = tabPanes.get(currentTab);
    if (prev) prev.scrollTop = viewEl.scrollTop;
  } else {
    try { cleanupView?.(); } catch (e) { console.error('[dashboard] a page failed to clean up', e); }
  }
  cleanupView = null; viewProblem = null;
  if (force) evictTab(r.tab);
  currentTab = r.tab;
  if (currentTab === 'keys') {
    markHoldsSeen(shellData.keys?.keys);
    countKeys();
    drawTriage();
  }
  const nextSig = routeSig(r);
  currentSig = nextSig;
  const tab = TABS.find((t) => t.id === r.tab) ?? TABS[0];
  ctxBase.setTitle(tab.label); drawSidebar(); drawReturn(); drawBanner();

  // Instant keep-alive resume: re-attach existing live DOM without rebuilding or refetching.
  const kept = tabPanes.get(r.tab);
  if (kept && kept.attempt === attempts) {
    viewEl.replaceChildren(kept.pane);
    actionsEl.replaceChildren(kept.actions);
    viewEl.scrollTop = kept.scrollTop;
    cleanupView = kept.cleanup;
    viewState = 'ok';
    if (kept.sig !== nextSig) {
      kept.sig = nextSig;
      window.dispatchEvent(new CustomEvent('rag:subroute', { detail: r }));
    }
    window.dispatchEvent(new CustomEvent('rag:tab-resume', { detail: { tab: r.tab, route: r } }));
    return;
  }
  if (kept) evictTab(r.tab);

  render(actionsEl);
  viewState = 'loading';
  viewEl.scrollTop = 0;
  const cacheKey = `tab:${tab.id}@${attempts}`;
  const cachedMod = moduleCache.get(cacheKey);
  if (cachedMod) render(viewEl);
  else render(viewEl, quiet('loading', 'Loading…'));
  const pane = h('div', { class: 'tab-pane', 'data-tab': tab.id });
  const actPane = h('div', { class: 'tab-actions' });
  try {
    const mod = cachedMod ?? await loadModule(`tab:${tab.id}`, tab.load);
    if (seq !== mountSeq) return;
    viewEl.replaceChildren(pane);
    actionsEl.replaceChildren(actPane);
    const cleanup = (await mod.mount({ ...ctxBase, view: () => pane, actions: () => actPane, read: (/** @type {boolean} */ ok) => pageRead(tab.id, ok), rest: r.rest, query: r.query })) ?? null;
    if (seq !== mountSeq) { try { cleanup?.(); } catch { /* left already */ } return; }
    cleanupView = cleanup;
    viewState = 'ok';
    tabPanes.set(tab.id, { pane, actions: actPane, cleanup, attempt: attempts, scrollTop: 0, sig: nextSig });
  } catch (e) {
    if (seq !== mountSeq) return;
    attempts += 1;
    evictTab(tab.id);
    try { cleanupView?.(); } catch { /* it failed anyway */ }
    cleanupView = null;
    render(actionsEl);
    if (await gatewayGone(e)) {
      if (seq !== mountSeq) return;
      viewState = 'offline';
      if (downSince === null) downSince = Date.now();
      render(viewEl, quiet('offline', 'Gateway restarting… reconnecting'));
      drawBanner();
      reconnect();
    } else {
      if (seq !== mountSeq) return;
      console.error(`[dashboard] the ${tab.label} page hit an error`, e);
      viewState = 'error';
      render(viewEl, quiet('error', 'This page hit an error.', h('button', { class: 'btn small', onclick: () => remount() }, 'Retry')));
    }
  }
}

function remount() { attempts += 1; void mountTab(parse(), { force: true }); }

async function mountOverlay(r, { force = false } = {}) {
  if (!r.overlay) {
    if (!currentOverlay && !cleanupOverlay && !$('overlay').childElementCount) return;
    ++overlaySeq;
    try { cleanupOverlay?.(); } catch (e) { console.error('[dashboard] a window failed to clean up', e); }
    cleanupOverlay = null; currentOverlay = null; currentOverlaySig = ''; overlayMounted = false;
    render($('overlay'));
    return;
  }
  const ovSig = `${r.overlay}|${r.rest.join('/')}|${r.query.toString()}`;
  // Settings handles sub-page navigation (#/settings/agents, etc.) in place without destroying the modal or refetching.
  if (!force && overlayMounted && currentOverlay === r.overlay && r.overlay === 'settings') {
    if (ovSig !== currentOverlaySig) {
      currentOverlaySig = ovSig;
      window.dispatchEvent(new CustomEvent('rag:overlay-subroute', { detail: r }));
    }
    return;
  }
  const seq = ++overlaySeq;
  try { cleanupOverlay?.(); } catch (e) { console.error('[dashboard] a window failed to clean up', e); }
  cleanupOverlay = null; overlayMounted = false;
  currentOverlay = r.overlay;
  currentOverlaySig = ovSig;
  render($('overlay'));
  const which = r.overlay;
  try {
    const mod = await loadModule(`ov:${which}`, OVERLAYS[which]);
    if (seq !== overlaySeq || parse().overlay !== which) return;
    const cleanup = (await mod.mount({ ...ctxBase, rest: r.rest, query: r.query })) ?? null;
    if (seq !== overlaySeq || parse().overlay !== which) {
      try { cleanup?.(); } catch { /* left already */ }
      return;
    }
    cleanupOverlay = cleanup;
    overlayMounted = true;
  } catch (e) {
    if (seq !== overlaySeq || parse().overlay !== which) return;
    attempts += 1;
    overlayMounted = false;
    const gone = await gatewayGone(e);
    if (seq !== overlaySeq || parse().overlay !== which) return;
    if (!gone) console.error(`[dashboard] the ${which} window hit an error`, e);
    render($('overlay'), h('div', { class: 'scrim', onclick: (ev) => { if (ev.target === ev.currentTarget) ctxBase.closeOverlay(); } },
      h('div', { class: 'window view-state-window' },
        gone ? quiet('offline', 'Gateway restarting… reconnecting') : quiet('error', 'This window hit an error.', h('button', { class: 'btn small', onclick: () => { void mountOverlay(parse(), { force: true }); } }, 'Retry')),
        h('button', { class: 'btn small', onclick: () => ctxBase.closeOverlay() }, 'Close'))));
    if (gone) { if (downSince === null) downSince = Date.now(); drawBanner(); reconnect(); }
  }
}

async function route() {
  const r = parse();
  if (r.query.has('from')) {
    const fromHash = r.query.get('from');
    const fromLabel = r.query.get('fromLabel') || 'Back';
    if (fromHash) returnTrail = { label: fromLabel, hash: fromHash };
  }
  const sig = routeSig(r);
  if (r.tab !== currentTab) void mountTab(r);
  else if (!r.overlay && sig !== currentSig) {
    currentSig = sig;
    const kept = tabPanes.get(r.tab);
    if (kept) kept.sig = sig;
    window.dispatchEvent(new CustomEvent('rag:subroute', { detail: r }));
  }
  void mountOverlay(r);
  drawSidebar(); drawReturn();
}

/** A page put its own panel or filter in the address bar (ui.js setRoute): it shows that already, so only the shell's note of the route moves. */
function routeSet() {
  const r = parse();
  if (r.overlay || r.tab !== currentTab) return;
  currentSig = routeSig(r);
  const kept = tabPanes.get(r.tab);
  if (kept) kept.sig = currentSig;
}
window.addEventListener('rag:route-set', routeSet);

/** A page says how its newest read went: one that stops updating says so in the quiet line, until a read works again. @param {string} tab @param {boolean} ok */
function pageRead(tab, ok) {
  pageReads.set(tab, ok ? { at: Date.now(), failed: false } : { at: pageReads.get(tab)?.at ?? null, failed: true });
  drawBanner();
}

let lastBannerSig = null;
function drawBanner() {
  const down = downSince !== null;
  const long = down && Date.now() - /** @type {number} */ (downSince) > DOWN_ALERT_AFTER_MS;
  const read = currentTab ? pageReads.get(currentTab) : null;
  // Only over a page that shows something from before: with nothing read yet the page itself says it can't be read.
  const stale = !down && viewState === 'ok' && read?.failed && read.at ? localTime(read.at) : '';
  const sig = `${down ? 1 : 0}|${long ? 1 : 0}|${viewState}|${doorwayDown?.port ?? ''}|${viewProblem ?? ''}|${stale}`;
  if (sig === lastBannerSig) return;
  lastBannerSig = sig;
  render($('banner'),
    down && long ? h('div', { class: 'banner-down', role: 'alert' }, 'The gateway is not answering. Agents cannot reach Studio until it is back.') : null,
    down && !long && viewState === 'ok' ? h('div', { class: 'banner-quiet', role: 'status' }, h('span', { class: 'view-state-dot' }), 'Gateway restarting… reconnecting') : null,
    !down && doorwayDown ? h('div', { class: 'banner-down', role: 'alert' }, `Agents' port ${doorwayDown.port ?? ''} stopped answering. The app keeps trying to bring it back.`) : null,
    stale ? h('div', { class: 'banner-quiet', role: 'status' }, h('span', { class: 'view-state-dot' }), `Not updating since ${stale}`) : null,
    viewProblem ? h('div', { class: 'banner-quiet', role: 'status' }, 'This page hit an error.', h('button', { class: 'btn small', onclick: () => remount() }, 'Retry')) : null);
}

function back() {
  const wasDown = downSince !== null;
  downSince = null;
  if (wasDown || viewState === 'offline') {
    evictAllTabs();
    remount();
    if (parse().overlay) void mountOverlay(parse(), { force: true });
  }
  drawBanner();
}

let reconnecting = false;
async function reconnect() {
  if (reconnecting) return;
  reconnecting = true;
  try {
    for (let i = 0; ; i++) {
      await new Promise((r) => setTimeout(r, RECONNECT_BACKOFF_MS[Math.min(i, RECONNECT_BACKOFF_MS.length - 1)]));
      if (await reachable()) { back(); return; }
      drawBanner();
    }
  } finally { reconnecting = false; }
}

async function refreshShell() {
  let triageItems = null;
  try {
    const status = await getShared('/status');
    doorwayDown = status?.desktop?.doorway ?? null;
    gatewayVersion = typeof status?.version === 'string' ? status.version : gatewayVersion;
    if (downSince !== null || viewState === 'offline') back();
    if (signedIn()) {
      // The badge's count from /tray (the uploads that wait for the user, not every pending request with its signer
      // card); the map and keys shared with the open page's own polls (api.js getShared).
      // One that can't be read this once keeps what it last said (a problem must not look solved); one this device may
      // not read (any more) says nothing.
      const lastOr = (/** @type {*} */ last) => (/** @type {*} */ e) => (e?.status === 401 || e?.status === 403 ? null : last);
      const [waiting, map, keys] = await Promise.all([
        get('/tray').then((t) => Number(t?.approvals ?? 0) || 0).catch(lastOr(uploadsWaiting)),
        getShared('/devices-map').catch(lastOr(shellData.map)),
        can('devices.canManageKeys') ? getShared('/keys').catch(lastOr(shellData.keys)) : null,
      ]);
      shellData = { map, keys };
      uploadsWaiting = waiting ?? 0;
      if (currentTab === 'keys') markHoldsSeen(keys?.keys);
      countKeys();
      // The Devices dot counts what the pill lists for Devices: only what needs the user (never an offline machine).
      triageItems = needsYouItems();
      const onDevices = triageItems.filter((it) => it.hash.startsWith('#/devices'));
      devicesBroken = onDevices.length; devicesCritical = onDevices.some((it) => it.sev === 'crit');
    }
  } catch {
    if (downSince === null) downSince = Date.now();
    reconnect();
  }
  drawBanner(); drawSidebar(); drawTriage(triageItems);
}

function pageThrew(e) {
  console.error('[dashboard] a page hit an error', e);
  if (viewState !== 'ok') return;
  void gatewayGone(e).then((gone) => {
    if (gone) { if (downSince === null) downSince = Date.now(); reconnect(); } else viewProblem = humanError(e, 'Something went wrong.');
    drawBanner();
    const activePane = currentTab ? tabPanes.get(currentTab)?.pane : null;
    const empty = activePane ? !activePane.childElementCount : !$('view').childElementCount;
    if (!gone && empty) {
      if (currentTab) evictTab(currentTab);
      cleanupView = null;
      viewState = 'error';
      render($('view'), quiet('error', 'This page hit an error.', h('button', { class: 'btn small', onclick: () => remount() }, 'Retry')));
    }
  });
}
onPollError(pageThrew);
window.addEventListener('error', (ev) => { if (!/ResizeObserver loop/.test(String(ev.message))) pageThrew(ev.error ?? ev.message); });
window.addEventListener('unhandledrejection', (ev) => pageThrew(ev.reason));
window.addEventListener('hashchange', route);
window.addEventListener('rag:refresh-shell', () => { void refreshShell(); });

// A page busy for a second or more froze the window (the user, 2026-12-06: "the gateway just froze, I was just on the Keys page"):
// say so on the console at error level, which the app writes to desktop.log (APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE).
const LONG_TASK_LOG_MS = 1000;
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.duration >= LONG_TASK_LOG_MS) console.error(`[dashboard] the page was busy for ${Math.round(e.duration)} ms on ${currentTab ?? 'start'} (the window could not take clicks)`);
    }
  }).observe({ type: 'longtask', buffered: true });
} catch { /* no long-task timing in this browser */ }

document.addEventListener('keydown', (e) => {
  if (trapDialogTab(e)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (jumpOpen) closeJump(); else openJump();
    return;
  }
  if (e.key === 'Escape') {
    if (jumpOpen) { e.preventDefault(); closeJump(); return; }
    if (parse().overlay) { e.preventDefault(); ctxBase.closeOverlay(); return; }
  }
  if (e.altKey && e.key === 'ArrowLeft' && returnTrail) {
    e.preventDefault();
    const h0 = returnTrail.hash; returnTrail = null; location.hash = h0;
  }
});

// No tooltips anywhere (the user 2026-12-07: nothing shows on hover; a click opens the side panel): ui.js h() drops
// title and data-tip, so no view can add one back.

function start() {
  route();
  poll(refreshShell, SHELL_POLL_MS);
  // The hub gave this device a permission, or took one back: every page draws again with what it may do now.
  window.addEventListener('rag:permissions-changed', () => {
    evictAllTabs();
    remount();
    if (parse().overlay) void mountOverlay(parse(), { force: true });
  });
}
// The hub's window starts at once; a device first learns what the hub gave it.
if (isHub() || !signedIn()) start(); else void loadPermissions().then(start);
