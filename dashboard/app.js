// The dashboard shell: sidebar, hash routing and overlays.
// Main tabs: Devices · Projects · Uploads · Activity. Settings and Connect sit at the
// bottom of the sidebar and open as windows over the app (#/settings/...,
// #/connect). Each view module exports `mount(ctx)` and returns an optional
// cleanup function; ctx = { view, actions, setTitle, navigate, overlay }.
//
// Never a blank page (the user, 2026-12-05: "i clicked on uploads and the app
// broke"). The title and sidebar follow the click at once. A page whose code or
// data can't be fetched because the gateway is restarting shows a quiet
// "Gateway restarting… reconnecting" and mounts again by itself when the
// gateway answers. A page that throws shows "This page hit an error" with Retry
// (the error goes to the console), and the sidebar keeps working.
import { h, render, navIcon, poll, onPollError } from './ui.js';
import { get, signedIn, reachable } from './api.js';

/** A page's code that hasn't arrived after this long counts as not answering (the gateway is restarting). */
const VIEW_LOAD_TIMEOUT_MS = 8000;
/** Reconnect checks while the gateway is down: 1 s, 2 s, 4 s, then every 8 s. */
const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000];
/** How long a restart may take before the quiet line becomes the red alert (agents can't reach Studio). */
const DOWN_ALERT_AFTER_MS = 60000;
const SHELL_POLL_MS = 5000;

/**
 * @param {string} file the view's file name in ./views/
 * A failed import() is remembered by the browser for the life of the page, so
 * each retry asks for the module under a new query: a fresh fetch.
 */
const loader = (file) => (/** @type {number} */ attempt) => import(`./views/${file}${attempt ? `?retry=${attempt}` : ''}`);
const TABS = [
  { id: 'devices', label: 'Devices', icon: 'devices', load: loader('devices.js') },
  // Every Rojo project by machine (the user, 2026-12-05); Devices shows only the active ones.
  { id: 'projects', label: 'Projects', icon: 'projects', load: loader('projects.js') },
  { id: 'uploads', label: 'Uploads', icon: 'uploads', load: loader('uploads.js') },
  { id: 'activity', label: 'Activity', icon: 'activity', load: loader('activity.js') },
];
const OVERLAYS = {
  settings: loader('settings.js'),
  connect: loader('connect.js'),
  'add-machine': loader('addMachine.js'),
  'host-rojo': loader('hostRojo.js'),
};

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
let cleanupView = null; let cleanupOverlay = null; let currentTab = null;
let uploadsWaiting = 0;
/** When the gateway stopped answering (ms), or null while it answers. */
let downSince = null;
/** The gateway's version from /api/status, for the sidebar's foot. */
let gatewayVersion = null;
/** The desktop app's doorway alert from /api/status (app/shell.js desktopAlert): the agents' port stopped answering. */
let doorwayDown = null;
/** The current page: 'ok', 'loading', 'offline' (waits for the gateway) or 'error' (it threw). */
let viewState = 'loading';
/** A page that threw after it mounted (in a poll, a click): a quiet line above it with Retry. */
let viewProblem = null;
/** Each mount's number: an answer for a page the user already left is dropped. */
let mountSeq = 0;
/** How many times a module had to be fetched again (each retry gets its own URL). */
let attempts = 0;

function drawSidebar() {
  const route = parse();
  render($('nav'), TABS.map((t) => h('a', { href: `#/${t.id}`, class: route.tab === t.id ? 'on' : null, 'aria-current': route.tab === t.id ? 'page' : null },
    navIcon(t.icon), t.label,
    t.id === 'uploads' && uploadsWaiting ? h('span', { class: 'count', 'data-tip': `${uploadsWaiting} waiting for you` }, String(uploadsWaiting)) : null)));
  render($('side-foot'),
    h('a', { href: '#/settings', class: route.overlay === 'settings' ? 'on' : null }, navIcon('settings'), 'Settings'),
    h('a', { href: '#/connect', class: route.overlay === 'connect' ? 'on' : null }, navIcon('connect'), 'Connect'),
    h('div', { class: 'version' }, gatewayVersion ? `v${gatewayVersion}` : ''));
}

/** @returns {{tab: string, overlay: string|null, rest: string[]}} */
function parse() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] && OVERLAYS[parts[0]]) return { tab: currentTab ?? 'devices', overlay: parts[0], rest: parts.slice(1) };
  const tab = TABS.some((t) => t.id === parts[0]) ? parts[0] : 'devices';
  return { tab, overlay: null, rest: parts.slice(1) };
}

const ctxBase = {
  view: () => $('view'),
  actions: () => $('actions'),
  setTitle: (t) => { $('title').textContent = t; document.title = `${t} · Roblox Agent Gateway`; },
  navigate: (hash) => { location.hash = hash; },
  overlay: () => $('overlay'),
  closeOverlay: () => { location.hash = `#/${currentTab ?? 'devices'}`; },
};

/** A quiet in-place state: a small grey line, an optional button. @param {string} kind @param {string} text @param {*} [button] */
function quiet(kind, text, button = null) {
  return h('div', { class: `view-state ${kind}`, role: 'status', 'data-state': kind }, h('span', { class: 'view-state-dot' }), h('span', null, text), button);
}

/** True when a failure means the gateway isn't answering (not a bug in the page). @param {*} e */
async function gatewayGone(e) {
  if (e?.status && e.status < 500) return false;
  return !(await reachable());
}

/** Loads a view module: a time limit, and on failure a fresh fetch next time. @param {(attempt: number) => Promise<*>} load */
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

/** Mounts the current tab; any failure leaves a quiet state in its place, never an empty page. @param {{tab: string, rest: string[]}} r */
async function mountTab(r) {
  const seq = ++mountSeq;
  try { cleanupView?.(); } catch (e) { console.error('[dashboard] a page failed to clean up', e); }
  cleanupView = null; viewProblem = null;
  currentTab = r.tab;
  const tab = TABS.find((t) => t.id === r.tab) ?? TABS[0];
  // The click shows at once: the title and the sidebar never stay on the page you left.
  ctxBase.setTitle(tab.label); drawSidebar(); drawBanner();
  render($('actions'));
  viewState = 'loading';
  render($('view'), quiet('loading', 'Loading…'));
  try {
    const mod = await loadModule(tab.load);
    if (seq !== mountSeq) return;
    render($('view'));
    const cleanup = (await mod.mount({ ...ctxBase, rest: r.rest })) ?? null;
    if (seq !== mountSeq) { try { cleanup?.(); } catch { /* left already */ } return; }
    cleanupView = cleanup;
    viewState = 'ok';
  } catch (e) {
    if (seq !== mountSeq) return;
    // Retry fetches the page's code again too (a fixed build may have arrived): a new URL, past the browser's module cache.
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

/** Mounts the current tab again (Retry, or the gateway is back), with its code fetched again: a fixed or newly deployed build. */
function remount() { attempts += 1; void mountTab(parse()); }

async function mountOverlay(r) {
  try { cleanupOverlay?.(); } catch (e) { console.error('[dashboard] a window failed to clean up', e); }
  cleanupOverlay = null; render($('overlay'));
  if (!r.overlay) return;
  const which = r.overlay;
  try {
    const mod = await loadModule(OVERLAYS[which]);
    if (parse().overlay !== which) return;
    cleanupOverlay = (await mod.mount({ ...ctxBase, rest: r.rest })) ?? null;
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
  // The page and the window load side by side: a slow page never holds up Settings or Connect.
  if (r.tab !== currentTab) void mountTab(r);
  void mountOverlay(r);
  drawSidebar();
}

function drawBanner() {
  const down = downSince !== null;
  const long = down && Date.now() - /** @type {number} */ (downSince) > DOWN_ALERT_AFTER_MS;
  render($('banner'),
    // A restart is quiet and grey; only a gateway that stays away turns red (agents can't reach Studio).
    down && long ? h('div', { class: 'banner-down', role: 'alert' }, 'The gateway is not answering. Agents cannot reach Studio until it is back.') : null,
    down && !long && viewState === 'ok' ? h('div', { class: 'banner-quiet', role: 'status' }, h('span', { class: 'view-state-dot' }), 'Gateway restarting… reconnecting') : null,
    !down && doorwayDown ? h('div', { class: 'banner-down', role: 'alert' }, `Agents' port ${doorwayDown.port ?? ''} stopped answering. The app keeps trying to bring it back.`) : null,
    viewProblem ? h('div', { class: 'banner-quiet', role: 'status' }, 'This page hit an error.', h('button', { class: 'btn small', onclick: () => remount() }, 'Retry')) : null);
}

/** The gateway answers again: the page mounts again with fresh code and data, and any open window too. */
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
/** Checks the gateway with backoff until it answers, then mounts the page again. */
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
      const uploads = await get('/uploads').catch(() => null);
      uploadsWaiting = Array.isArray(uploads?.pending) ? uploads.pending.length : (uploads?.waiting ?? 0);
    }
  } catch {
    if (downSince === null) downSince = Date.now();
    reconnect();
  }
  drawBanner(); drawSidebar();
}

/** A page that throws after it mounted (its poll, a click): logged, and a quiet Retry above it; the app stays up. @param {*} e */
function pageThrew(e) {
  console.error('[dashboard] a page hit an error', e);
  if (viewState !== 'ok') return;
  // A failed fetch while the gateway restarts is not the page's fault: the reconnect line covers it.
  void gatewayGone(e).then((gone) => {
    if (gone) { if (downSince === null) downSince = Date.now(); reconnect(); } else viewProblem = String(e?.message ?? e);
    drawBanner();
    // A page that threw before drawing anything gets the in-place state rather than an empty body.
    if (!gone && !$('view').childElementCount) {
      viewState = 'error';
      render($('view'), quiet('error', 'This page hit an error.', h('button', { class: 'btn small', onclick: () => remount() }, 'Retry')));
    }
  });
}
onPollError(pageThrew);
// Chrome's harmless ResizeObserver notice is not a page error.
window.addEventListener('error', (ev) => { if (!/ResizeObserver loop/.test(String(ev.message))) pageThrew(ev.error ?? ev.message); });
window.addEventListener('unhandledrejection', (ev) => pageThrew(ev.reason));

window.addEventListener('hashchange', route);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && parse().overlay) ctxBase.closeOverlay(); });
route();
poll(refreshShell, SHELL_POLL_MS);
