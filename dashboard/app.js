// The dashboard shell: sidebar, hash routing and overlays.
// Main tabs: Devices · Projects · Uploads · Activity. Settings and Connect sit at the
// bottom of the sidebar and open as windows over the app (#/settings/...,
// #/connect). Each view module exports `mount(ctx)` and returns an optional
// cleanup function; ctx = { view, actions, setTitle, navigate, overlay }.
import { h, render, navIcon, poll } from './ui.js';
import { get, signedIn } from './api.js';

const TABS = [
  { id: 'devices', label: 'Devices', icon: 'devices', load: () => import('./views/devices.js') },
  // Every Rojo project by machine (the user, 2026-12-05); Devices shows only the active ones.
  { id: 'projects', label: 'Projects', icon: 'projects', load: () => import('./views/projects.js') },
  { id: 'uploads', label: 'Uploads', icon: 'uploads', load: () => import('./views/uploads.js') },
  { id: 'activity', label: 'Activity', icon: 'activity', load: () => import('./views/activity.js') },
];
const OVERLAYS = {
  settings: () => import('./views/settings.js'),
  connect: () => import('./views/connect.js'),
  'add-machine': () => import('./views/addMachine.js'),
  'host-rojo': () => import('./views/hostRojo.js'),
};

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
let cleanupView = null; let cleanupOverlay = null; let currentTab = null;
let uploadsWaiting = 0; let gatewayDown = false;
/** The gateway's version from /api/status, for the sidebar's foot. */
let gatewayVersion = null;
/** The desktop app's doorway alert from /api/status (app/shell.js desktopAlert): the agents' port stopped answering. */
let doorwayDown = null;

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

async function route() {
  const r = parse();
  if (r.tab !== currentTab) {
    cleanupView?.(); cleanupView = null;
    currentTab = r.tab;
    render($('view')); render($('actions'));
    try {
      const mod = await TABS.find((t) => t.id === r.tab).load();
      cleanupView = (await mod.mount({ ...ctxBase, rest: r.rest })) ?? null;
    } catch (e) {
      // A view that fails to load must not block Settings or Connect from opening.
      render($('view'), h('div', { class: 'empty' }, 'This page could not load. ', String(e?.message ?? e)));
    }
  }
  cleanupOverlay?.(); cleanupOverlay = null; render($('overlay'));
  if (r.overlay) {
    try {
      const mod = await OVERLAYS[r.overlay]();
      cleanupOverlay = (await mod.mount({ ...ctxBase, rest: r.rest })) ?? null;
    } catch (e) {
      render($('overlay'), h('div', { class: 'scrim' }, h('div', { class: 'window empty' }, 'This window could not load. ', String(e?.message ?? e))));
    }
  }
  drawSidebar();
}

function drawBanner() {
  if (gatewayDown) { render($('banner'), h('div', { class: 'banner-down', role: 'alert' }, 'The gateway is not answering. Agents cannot reach Studio until it is back.')); return; }
  render($('banner'), doorwayDown ? h('div', { class: 'banner-down', role: 'alert' }, `Agents' port ${doorwayDown.port ?? ''} stopped answering. The app keeps trying to bring it back.`) : null);
}

async function refreshShell() {
  try {
    const status = await get('/status');
    gatewayDown = false;
    doorwayDown = status?.desktop?.doorway ?? null;
    gatewayVersion = typeof status?.version === 'string' ? status.version : gatewayVersion;
    if (signedIn()) {
      const uploads = await get('/uploads').catch(() => null);
      uploadsWaiting = Array.isArray(uploads?.pending) ? uploads.pending.length : (uploads?.waiting ?? 0);
    }
  } catch { gatewayDown = true; }
  drawBanner(); drawSidebar();
}

window.addEventListener('hashchange', route);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && parse().overlay) ctxBase.closeOverlay(); });
route();
poll(refreshShell, 5000);
