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
import { h, render, navIcon, icon, poll, onPollError, clearToast, humanError, machineName, syncDownLoud, syncDownStatus, problemOf, windowProblemKey } from './ui.js';
import { get, getShared, signedIn, reachable, isHub } from './api.js';
import { settingsJumpRows } from './jump.js';

/** A page's code that hasn't arrived after this long counts as not answering (the gateway is restarting). */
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
let uploadsWaiting = 0;
let keysAlerts = 0; let keysCritical = false;
let devicesBroken = 0;
let downSince = null;
let gatewayVersion = null;
let doorwayDown = null;
let viewState = 'loading';
let viewProblem = null;
let mountSeq = 0;
let attempts = 0;

/** Latest shell snapshot for Triage Pill + Ctrl+K Jump Bar. */
let shellData = { map: null, uploads: null, keys: null };
/** Return trail for cross-tab jumps: { label, hash } | null. */
let returnTrail = null;
/** @type {{label: string, sub: string, hash: string, kind: string}[]} */
const recents = [];
let jumpOpen = false;
let jumpQuery = '';
let jumpIdx = 0;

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

function drawReturn() {
  const slot = $('return-slot');
  if (!slot) return;
  if (!returnTrail) { render(slot); return; }
  const { label, hash } = returnTrail;
  render(slot, h('button', {
    class: 'return-chip', type: 'button', title: `Return to ${label}`,
    onclick: () => { returnTrail = null; location.hash = hash; },
  }, `← ${label}`));
}

const SEEN_HOLDS_KEY = 'rag.seenHeldKeys';
const holdToken = (k) => `${k.id}:${k.held?.at ?? 'held'}`;
const isModeratedHold = (k) => Boolean(k && (k.status === 'moderated' || k.held) && k.held?.source !== 'manual' && k.status !== 'held');
function readSeenHolds() {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_HOLDS_KEY) || '[]')); } catch { return new Set(); }
}
function markHoldsSeen(keys) {
  const held = (keys ?? []).filter(isModeratedHold);
  if (!held.length) return false;
  const seen = readSeenHolds();
  let changed = false;
  for (const k of held) {
    const tok = holdToken(k);
    if (!seen.has(tok)) { seen.add(tok); changed = true; }
  }
  if (changed) { try { localStorage.setItem(SEEN_HOLDS_KEY, JSON.stringify([...seen])); } catch { /* ignore */ } }
  return changed;
}

/** What the user does about a machine's or window's health reason, in a few words (devices.js NEEDS_LINE). */
const HEALTH_TRIAGE = /** @type {Record<string, string>} */ ({
  mcpDisconnected: 'Studio isn’t answering', pluginOld: 'restart Studio to update', relayMisconfigured: 'update the app', mcpOff: 'turn on Studio MCP', copiesNotConnecting: 'test copies don’t connect',
  studioMcpOff: 'turn on Studio MCP',
});

/**
 * Everything that needs you: one item per red or amber icon on Devices and Projects (a machine's worst problem, each
 * window's, each project's; 2026-12-07: the count must match the icons), then Uploads / Keys.
 * A machine that is offline or fixing itself is not here: nothing for the user to do (Devices shows it dimmed or grey).
 */
function needsYouItems() {
  /** @type {{sev: 'crit'|'warn', label: string, sub: string, hash: string, icon: string}[]} */
  const items = [];
  // A problem's own icon and level (ui.js PROBLEMS), the same as on Devices and Projects: red when it stops working.
  const of = (/** @type {string} */ key) => { const p = problemOf(key); return { sev: /** @type {'crit'|'warn'} */ (p.level === 'critical' ? 'crit' : 'warn'), icon: p.icon }; };
  const machines = shellData.map?.machines ?? [];
  for (const m of machines) {
    if (m.enabled === false) continue;
    const name = machineName(m.label, m.id);
    const at = `#/devices/machine/${encodeURIComponent(m.id)}`;
    /** @type {string|null} */ let what = null;
    /** @type {string} */ let key = '';
    if (m.state !== 'connected') {
      if (m.reason === 'pairingRejected' || m.reason === 'pairingMissing') { what = 'pair it again'; key = 'pair'; }
      else if (m.health?.reason === 'relayMisconfigured') { what = HEALTH_TRIAGE.relayMisconfigured; key = 'relayMisconfigured'; }
    } else if (m.signIn === 'signed_out') { what = 'sign in to Studio'; key = 'signedOut'; }
    else if (m.health?.reason) { what = HEALTH_TRIAGE[m.health.reason] ?? 'needs you'; key = m.health.reason; }
    else if (Array.isArray(m.alerts) && m.alerts.length) { what = HEALTH_TRIAGE[m.alerts[0].id] ?? 'needs you'; key = m.alerts[0].id; }
    if (what) { items.push({ ...of(key), label: `${name}: ${what}`, sub: 'Devices', hash: at }); }
  }
  // Every window with a red or amber icon on the map is its own item (the user 2026-12-07: "it says 1 needs you but theres
  // 2 errors"): someone counting icons sees the same number. The same order as Devices' windowStatus: a window of
  // yours not answering, its health, an old plugin. A test copy not answering is grey (the gateway closes it): not here.
  for (const s of shellData.map?.studios ?? []) {
    const m = machines.find((x) => x.id === s.machine);
    if (!m || m.enabled === false || m.state !== 'connected') continue;
    const reason = windowProblemKey(s);
    if (!reason || problemOf(reason).level === 'fixing') continue;
    const what = reason === 'notAnswering' ? 'not answering' : HEALTH_TRIAGE[reason] ?? 'needs you';
    items.push({ ...of(reason), label: `${s.purpose || s.place?.name || s.name || 'Studio'}: ${what}`, sub: machineName(m.label, m.id), hash: `#/devices/window/${encodeURIComponent(s.id)}` });
  }
  // A restart of yours that didn't reopen: its red row on the map.
  for (const rs of shellData.map?.restarting ?? []) {
    if (!rs?.error) continue;
    items.push({ ...of('didntReopen'), label: `${rs.name || rs.id}: didn’t reopen`, sub: machineName(machines.find((x) => x.id === rs.machine)?.label, rs.machine), hash: `#/devices/machine/${encodeURIComponent(rs.machine)}` });
  }
  for (const r of shellData.map?.rojo ?? []) {
    if (r.missing && r.state !== 'running' && r.state !== 'starting') {
      items.push({ ...of('folderMissing'), label: `${r.name || r.project}: folder missing`, sub: 'Projects', hash: `#/projects/${encodeURIComponent(r.project)}` });
    } else if (r.state === 'error') {
      items.push({ ...of('rojoFailed'), label: `${r.name || r.project}: Rojo failed`, sub: 'Projects', hash: `#/projects/${encodeURIComponent(r.project)}` });
    } else if (syncDownLoud(r.syncDown)) {
      // A dropped sync is quiet unless the gateway's reconnects keep failing or a run needs it (the user 2026-12-06).
      items.push({ ...of(syncDownStatus(r.syncDown, r.name || r.project).key), label: `${r.name || r.project}: sync needed`, sub: `Devices · ${r.syncDown.label || r.syncDown.studioId}`, hash: `#/devices/rojo/${encodeURIComponent(r.project)}` });
    }
  }
  if (uploadsWaiting > 0) {
    items.push({ sev: 'warn', label: `${uploadsWaiting} ${uploadsWaiting === 1 ? 'upload' : 'uploads'} waiting`, sub: 'Uploads', hash: '#/uploads', icon: 'uploads' });
  }
  const seenHolds = readSeenHolds();
  const unseenHeld = (shellData.keys?.keys ?? []).filter((k) => isModeratedHold(k) && !seenHolds.has(holdToken(k)));
  for (const k of unseenHeld) {
    items.push({ sev: 'warn', label: `Key ${k.label || k.id} is held`, sub: 'Keys', hash: `#/keys?key=${encodeURIComponent(k.id)}`, icon: 'key' });
  }
  const slots = (shellData.keys?.slots ?? []).filter((s) => s.use !== 'openCloud' && !s.generic);
  const badSlots = slots.filter((s) => !s.fallback && (s.status === 'missing' || s.status === 'failed'));
  if (badSlots.length === 1) {
    items.push({
      sev: 'warn',
      label: `${badSlots[0].label} key ${badSlots[0].status === 'missing' ? 'missing scope' : 'needs check'}`,
      sub: 'Keys',
      hash: `#/keys?focus=${encodeURIComponent(badSlots[0].use)}`,
      icon: 'key',
    });
  } else if (badSlots.length > 1) {
    items.push({
      sev: 'warn',
      label: `${badSlots.length} key slots need attention`,
      sub: 'Keys',
      hash: '#/keys',
      icon: 'key',
    });
  }
  if (shellData.keys?.cookie?.set && shellData.keys.cookie.valid === false) {
    items.push({ sev: 'warn', label: 'Roblox cookie invalid', sub: 'Keys', hash: '#/keys', icon: 'lock' });
  }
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
function drawTriage() {
  const slot = $('triage-slot');
  if (!slot) return;
  const items = needsYouItems();
  if (!items.length) { closeTriage(); triageSig = ''; triageBtn = null; render(slot); return; }
  if (!triageBtn || !triageBtn.isConnected || triageBtn.parentElement !== slot) {
    triageBtn = /** @type {HTMLButtonElement} */ (h('button', {
      type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
      onclick: () => { if (triageMenu) closeTriage(); else openTriage(); },
    }));
    triageSig = '';
    render(slot, triageBtn);
  }
  const sig = items.map((it) => `${it.sev}:${it.label}`).join('|');
  if (sig === triageSig) return;
  triageSig = sig;
  // Red when anything has stopped working (items are worst first), else amber.
  const worst = items[0].sev === 'crit' ? 'bad' : 'warn';
  triageBtn.className = `triage-pill ${worst}`;
  triageBtn.title = items.map((it) => it.label).join('\n');
  triageBtn.replaceChildren(h('span', { class: `dot ${worst}` }),h('span', { class: 't-txt' }, `${items.length} need${items.length === 1 ? 's' : ''} you`));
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
    const label = c.purpose || 'Test copy';
    if (match(label, `test copy ${c.project || ''}`)) {
      things.push({ label, sub: 'Devices', hash: `#/devices/copy/${encodeURIComponent(c.target)}`, ic: 'flask' });
    }
  }
  for (const s of shellData.map?.studios ?? []) {
    if (s.kind === 'testCopy' || s.kind === 'playSession') continue;
    const label = s.place?.name || s.name || 'Studio window';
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
  const groups = buildJumpRows(jumpQuery);
  const flat = groups.flatMap((g) => g.rows);
  if (jumpIdx >= flat.length) jumpIdx = Math.max(0, flat.length - 1);
  const go = (row) => {
    const curLabel = TABS.find((t) => t.id === currentTab)?.label ?? 'Devices';
    closeJump();
    jumpTo(row.hash, { fromLabel: curLabel, fromHash: location.hash });
  };
  const inputEl = h('input', {
    type: 'text', value: jumpQuery, placeholder: 'Jump to machine, window, copy, project, key, or setting…',
    'aria-label': 'Jump to anything',
    oninput: (e) => { jumpQuery = e.target.value; jumpIdx = 0; drawJumpList(); },
    onkeydown: (e) => {
      const f = buildJumpRows(jumpQuery).flatMap((g) => g.rows);
      if (e.key === 'ArrowDown') { e.preventDefault(); jumpIdx = Math.min(f.length - 1, jumpIdx + 1); drawJumpList(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); jumpIdx = Math.max(0, jumpIdx - 1); drawJumpList(); }
      else if (e.key === 'Enter' && f[jumpIdx]) { e.preventDefault(); go(f[jumpIdx]); }
      else if (e.key === 'Escape') { e.preventDefault(); closeJump(); }
    },
  });
  const listEl = h('div', { class: 'jump-list', role: 'listbox' });
  const drawJumpList = () => {
    const gs = buildJumpRows(jumpQuery);
    let idx = 0;
    render(listEl, gs.length ? gs.map((g) => [
      h('div', { class: 'jump-grp' }, g.group),
      g.rows.map((r) => {
        const myIdx = idx++;
        return h('button', {
          class: `jump-row${myIdx === jumpIdx ? ' on' : ''}`, type: 'button', role: 'option',
          onmouseenter: () => { jumpIdx = myIdx; },
          onclick: () => go(r),
        },
        r.sev ? h('span', { class: `dot ${r.sev === 'crit' ? 'bad' : 'warn'}` }) : icon(/** @type {*} */ (r.ic)),
        h('span', { class: 'j-nm' }, r.label),
        r.sub ? h('span', { class: 'j-sub' }, r.sub) : null,
        h('span', { class: 'j-r' }, '↵'));
      }),
    ]) : h('div', { class: 'empty', style: { padding: '24px' } }, 'Nothing matches.'));
  };
  drawJumpList();
  render(host, h('div', { class: 'jump-scrim', onclick: (e) => { if (e.target === e.currentTarget) closeJump(); } },
    h('div', { class: 'jump-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Jump bar' },
      h('div', { class: 'jump-in' }, icon('search'), inputEl, h('kbd', { class: 'kbd' }, 'Esc')),
      listEl,
      h('div', { class: 'jump-foot' },
        h('span', null, h('kbd', { class: 'kbd' }, '↑↓'), ' navigate'),
        h('span', null, h('kbd', { class: 'kbd' }, '↵'), ' jump'),
        h('span', null, h('kbd', { class: 'kbd' }, 'Esc'), ' close')))));
}

function drawSidebar() {
  const route = parse();
  const jumpSlot = $('side-jump');
  if (jumpSlot) {
    render(jumpSlot, h('button', {
      class: 'side-jump', type: 'button', title: 'Jump to anything (Ctrl+K)',
      onclick: () => openJump(),
    }, icon('search'), h('span', null, 'Jump to…'), h('kbd', { class: 'kbd' }, 'Ctrl+K')));
  }
  render($('nav'), TABS.map((t) => h('a', {
    href: `#/${t.id}`, class: route.tab === t.id ? 'on' : null, 'aria-current': route.tab === t.id ? 'page' : null,
    onclick: () => clearReturn(),
  },
  navIcon(t.icon), t.label,
  t.id === 'devices' && devicesBroken ? h('span', { class: 'nav-dot', 'data-tip': `${devicesBroken} need${devicesBroken === 1 ? 's' : ''} you` }) : null,
  t.id === 'uploads' && uploadsWaiting ? h('span', { class: 'count', 'data-tip': `${uploadsWaiting} waiting for you` }, String(uploadsWaiting)) : null,
  t.id === 'keys' && keysAlerts ? h('span', { class: `count${keysCritical ? ' bad' : ''}`, 'data-tip': `${keysAlerts} key issue${keysAlerts === 1 ? '' : 's'}` }, String(keysAlerts)) : null)));
  render($('side-foot'),
    h('a', { href: '#/settings', class: route.overlay === 'settings' ? 'on' : null }, navIcon('settings'), 'Settings'),
    h('a', { href: '#/connect', class: route.overlay === 'connect' ? 'on' : null }, navIcon('connect'), 'Connect'),
    h('div', { class: 'version' }, gatewayVersion ? `v${gatewayVersion}` : ''));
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

/** Loads a view module: a time limit, and on failure a fresh fetch next time. */
async function loadModule(load) {
  let timer = 0;
  try {
    return await Promise.race([
      load(attempts),
      new Promise((_, reject) => { timer = window.setTimeout(() => reject(Object.assign(new Error('The page did not arrive in time'), { timeout: true })), VIEW_LOAD_TIMEOUT_MS); }),
    ]);
  } catch (e) {
    attempts += 1;
    throw e;
  } finally { clearTimeout(timer); }
}

/** Mounts the current tab; any failure leaves a quiet state in its place, never an empty page. */
async function mountTab(r) {
  const seq = ++mountSeq;
  clearToast({ keepUndo: true });
  try { cleanupView?.(); } catch (e) { console.error('[dashboard] a page failed to clean up', e); }
  cleanupView = null; viewProblem = null;
  currentTab = r.tab;
  if (currentTab === 'keys') {
    markHoldsSeen(shellData.keys?.keys);
    const seen = readSeenHolds();
    const unseenHeld = (shellData.keys?.keys ?? []).filter((k) => isModeratedHold(k) && !seen.has(holdToken(k)));
    const badSlots = (shellData.keys?.slots ?? []).filter((s) => s.use !== 'openCloud' && !s.generic && !s.fallback && (s.status === 'missing' || s.status === 'failed'));
    const badCookie = Boolean(shellData.keys?.cookie?.set && shellData.keys.cookie.valid === false);
    keysAlerts = unseenHeld.length + badSlots.length + (badCookie ? 1 : 0);
    keysCritical = badCookie || unseenHeld.length > 0 || badSlots.some((s) => s.status === 'failed');
    drawTriage();
  }
  currentSig = `${r.tab}|${r.rest.join('/')}|${r.query.toString()}`;
  const tab = TABS.find((t) => t.id === r.tab) ?? TABS[0];
  ctxBase.setTitle(tab.label); drawSidebar(); drawReturn(); drawBanner();
  render($('actions'));
  viewState = 'loading';
  render($('view'), quiet('loading', 'Loading…'));
  try {
    const mod = await loadModule(tab.load);
    if (seq !== mountSeq) return;
    render($('view'));
    const cleanup = (await mod.mount({ ...ctxBase, rest: r.rest, query: r.query })) ?? null;
    if (seq !== mountSeq) { try { cleanup?.(); } catch { /* left already */ } return; }
    cleanupView = cleanup;
    viewState = 'ok';
  } catch (e) {
    if (seq !== mountSeq) return;
    attempts += 1;
    try { cleanupView?.(); } catch { /* it failed anyway */ }
    cleanupView = null;
    render($('actions'));
    if (await gatewayGone(e)) {
      if (seq !== mountSeq) return;
      viewState = 'offline';
      if (downSince === null) downSince = Date.now();
      render($('view'), quiet('offline', 'Gateway restarting… reconnecting'));
      drawBanner();
      reconnect();
    } else {
      if (seq !== mountSeq) return;
      console.error(`[dashboard] the ${tab.label} page hit an error`, e);
      viewState = 'error';
      render($('view'), quiet('error', 'This page hit an error.', h('button', { class: 'btn small', onclick: () => remount() }, 'Retry')));
    }
  }
}

function remount() { attempts += 1; void mountTab(parse()); }

async function mountOverlay(r) {
  try { cleanupOverlay?.(); } catch (e) { console.error('[dashboard] a window failed to clean up', e); }
  cleanupOverlay = null; render($('overlay'));
  if (!r.overlay) return;
  const which = r.overlay;
  try {
    const mod = await loadModule(OVERLAYS[which]);
    if (parse().overlay !== which) return;
    cleanupOverlay = (await mod.mount({ ...ctxBase, rest: r.rest, query: r.query })) ?? null;
  } catch (e) {
    if (parse().overlay !== which) return;
    attempts += 1;
    const gone = await gatewayGone(e);
    if (!gone) console.error(`[dashboard] the ${which} window hit an error`, e);
    render($('overlay'), h('div', { class: 'scrim', onclick: (ev) => { if (ev.target === ev.currentTarget) ctxBase.closeOverlay(); } },
      h('div', { class: 'window view-state-window' },
        gone ? quiet('offline', 'Gateway restarting… reconnecting') : quiet('error', 'This window hit an error.', h('button', { class: 'btn small', onclick: () => { void mountOverlay(parse()); } }, 'Retry')),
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
  const sig = `${r.tab}|${r.rest.join('/')}|${r.query.toString()}`;
  if (r.tab !== currentTab) void mountTab(r);
  else if (!r.overlay && sig !== currentSig) {
    currentSig = sig;
    window.dispatchEvent(new CustomEvent('rag:subroute', { detail: r }));
  }
  void mountOverlay(r);
  drawSidebar(); drawReturn();
}

function drawBanner() {
  const down = downSince !== null;
  const long = down && Date.now() - /** @type {number} */ (downSince) > DOWN_ALERT_AFTER_MS;
  render($('banner'),
    down && long ? h('div', { class: 'banner-down', role: 'alert' }, 'The gateway is not answering. Agents cannot reach Studio until it is back.') : null,
    down && !long && viewState === 'ok' ? h('div', { class: 'banner-quiet', role: 'status' }, h('span', { class: 'view-state-dot' }), 'Gateway restarting… reconnecting') : null,
    !down && doorwayDown ? h('div', { class: 'banner-down', role: 'alert' }, `Agents' port ${doorwayDown.port ?? ''} stopped answering. The app keeps trying to bring it back.`) : null,
    viewProblem ? h('div', { class: 'banner-quiet', role: 'status' }, 'This page hit an error.', h('button', { class: 'btn small', onclick: () => remount() }, 'Retry')) : null);
}

function back() {
  const wasDown = downSince !== null;
  downSince = null;
  if (wasDown || viewState === 'offline') {
    remount();
    if (parse().overlay) void mountOverlay(parse());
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
  try {
    const status = await get('/status');
    doorwayDown = status?.desktop?.doorway ?? null;
    gatewayVersion = typeof status?.version === 'string' ? status.version : gatewayVersion;
    if (downSince !== null || viewState === 'offline') back();
    if (signedIn()) {
      // The badge's count from /tray (the uploads that wait for the user, not every pending request with its signer
      // card); the map and keys shared with the open page's own polls (api.js getShared).
      const [tray, map, keys] = await Promise.all([
        get('/tray').catch(() => null),
        getShared('/devices-map').catch(() => null),
        isHub() ? getShared('/keys').catch(() => null) : Promise.resolve(null),
      ]);
      shellData = { map, keys };
      uploadsWaiting = Number(tray?.approvals ?? 0) || 0;
      // The Devices dot counts what the pill lists for Devices: only what needs the user (never an offline machine).
      devicesBroken = needsYouItems().filter((it) => it.hash.startsWith('#/devices')).length;
      if (currentTab === 'keys') markHoldsSeen(keys?.keys);
      const seen = readSeenHolds();
      const unseenHeld = (keys?.keys ?? []).filter((k) => isModeratedHold(k) && !seen.has(holdToken(k)));
      const slots = (keys?.slots ?? []).filter((s) => s.use !== 'openCloud' && !s.generic);
      const badSlots = slots.filter((s) => !s.fallback && (s.status === 'missing' || s.status === 'failed'));
      const badCookie = Boolean(keys?.cookie?.set && keys.cookie.valid === false);
      keysAlerts = unseenHeld.length + badSlots.length + (badCookie ? 1 : 0);
      keysCritical = badCookie || unseenHeld.length > 0 || badSlots.some((s) => s.status === 'failed');
    }
  } catch {
    if (downSince === null) downSince = Date.now();
    reconnect();
  }
  drawBanner(); drawSidebar(); drawTriage();
}

function pageThrew(e) {
  console.error('[dashboard] a page hit an error', e);
  if (viewState !== 'ok') return;
  void gatewayGone(e).then((gone) => {
    if (gone) { if (downSince === null) downSince = Date.now(); reconnect(); } else viewProblem = humanError(e, 'Something went wrong.');
    drawBanner();
    if (!gone && !$('view').childElementCount) {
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

// Global viewport-clamped wrapping tooltips for every [data-tip] element across all views.
(function initTooltips() {
  const tip = h('div', { id: 'tip', class: 'rag-tip', role: 'tooltip', hidden: true });
  document.body.append(tip);
  /** @type {HTMLElement|null} */ let anchor = null;
  const PAD = 8;
  const hide = () => { anchor = null; tip.hidden = true; };
  const place = (/** @type {HTMLElement} */ el) => {
    const text = el.getAttribute('data-tip');
    if (!text) { hide(); return; }
    anchor = el;
    tip.textContent = text;
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = r.left + r.width / 2 - tw / 2;
    left = Math.max(PAD, Math.min(vw - tw - PAD, left));
    let top = r.bottom + 7;
    if (top + th > vh - PAD && r.top - th - 7 >= PAD) top = r.top - th - 7;
    top = Math.max(PAD, Math.min(vh - th - PAD, top));
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  };
  document.addEventListener('mouseover', (e) => {
    const el = /** @type {HTMLElement|null} */ (/** @type {Element} */ (e.target)?.closest?.('[data-tip]'));
    if (!el) { if (anchor) hide(); return; }
    if (el !== anchor) place(el);
  });
  document.addEventListener('mouseout', (e) => {
    if (!anchor) return;
    const rel = /** @type {Element|null} */ (e.relatedTarget);
    if (!rel || !anchor.contains(rel)) hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = /** @type {HTMLElement|null} */ (/** @type {Element} */ (e.target)?.closest?.('[data-tip]'));
    if (el) place(el);
  });
  document.addEventListener('focusout', () => { if (anchor) hide(); });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  window.addEventListener('hashchange', hide);
})();

route();
poll(refreshShell, SHELL_POLL_MS);
