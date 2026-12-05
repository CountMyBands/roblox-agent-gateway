// Tiny DOM helpers shared by every view. No framework, no build step.
// Follow docs/DESIGN.md.

/**
 * Creates an element. Attributes starting with "on" become listeners; `class`,
 * `data-*`, `aria-*` and others are set as attributes; children may be strings,
 * nodes, arrays or null.
 * @param {string} tag @param {Record<string, *>|null} [attrs] @param {...*} kids
 * @returns {HTMLElement}
 */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, kids);
  return el;
}

/** @param {Node} el @param {*} kids */
function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

/** Replaces an element's children. @param {Element} el @param {...*} kids */
export function render(el, ...kids) { el.replaceChildren(); append(el, kids); }

const SVG_NS = 'http://www.w3.org/2000/svg';
/** @param {string} tag @param {Record<string, *>} [attrs] @param {...Node} kids */
export function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  for (const k of kids) if (k) el.appendChild(k);
  return el;
}

/** Line icons (16×16, currentColor). */
const ICONS = {
  devices: 'M2.5 3.5h11v7h-11zM6 13.5h4M8 10.5v3',
  uploads: 'M8 11V3M4.5 6.5 8 3l3.5 3.5M3 13h10',
  activity: 'M2 8h2.5l1.5-4 3 8 1.5-4H14',
  settings: 'M8 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4',
  connect: 'M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11.5v2.5',
  eye: 'M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6z',
  monitor: 'M2 3h12v8H2zM6 14h4M8 11v3',
  laptop: 'M3 4h10v6H3zM1.5 12.5h13',
  folder: 'M2 4.5h4l1.5 1.5H14v6.5H2z',
  studio: 'M2.5 3.5h11v9h-11zM2.5 6h11',
  flask: 'M6 2h4M6.5 2v4L3 13h10L9.5 6V2M4.6 10h6.8',
  plus: 'M8 3v10M3 8h10',
  close: 'M4 4l8 8M12 4l-8 8',
  hub: 'M8 6.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zM8 1.8v3M8 11.2v3M1.8 8h3M11.2 8h3',
  fit: 'M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3',
  search: 'M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.5 10.5 14 14',
  lock: 'M4.5 7.5h7v6h-7zM6 7.5V5.5a2 2 0 0 1 4 0v2',
};

/** @param {keyof typeof ICONS} name @param {string} [cls] */
export function icon(name, cls) {
  return svg('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: cls, 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));
}

/** Rojo's real R mark (from Rojo's own brand image), as an <img>. */
export function rojoMark(size = 14) {
  return h('img', { src: './rojo-r.png', width: size, height: size, alt: '', class: 'rojo-r' });
}

/** "3 min ago" style relative time. @param {string|number|Date} t */
export function ago(t) {
  const s = Math.max(0, Math.round((Date.now() - new Date(t).getTime()) / 1000));
  if (s < 10) return 'now';
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}

/** Who hears about a poll that threw (the shell, app.js: logged, and a quiet Retry). @type {(e: *) => void} */
let pollError = (e) => console.error('[dashboard] a poll hit an error', e);
/** @param {(e: *) => void} fn */
export function onPollError(fn) { pollError = fn; }

/**
 * Polls `fn` every `ms` while the page is visible; returns a stop function. A
 * throw never stops the polling (the next tick may work) and is reported to the
 * shell, which logs it and shows a quiet Retry instead of a silent stale page.
 * @param {() => Promise<void>} fn @param {number} ms
 */
export function poll(fn, ms) {
  let timer = 0; let stopped = false;
  const tick = async () => {
    if (stopped) return;
    if (!document.hidden) { try { await fn(); } catch (e) { if (!stopped) pollError(e); } }
    if (!stopped) timer = window.setTimeout(tick, ms);
  };
  tick();
  return () => { stopped = true; clearTimeout(timer); };
}

/** Status words the user approved, with their hover explanations. */
export const STATUS = {
  agentWorking: { word: 'Agent working', tip: 'An agent is working in this window right now' },
  yours: { word: 'Yours', tip: 'Your own Studio window, not an agent\'s copy' },
  idle: { word: 'Idle', tip: 'Open, nobody is using it' },
  closesIn: (min) => ({ word: `Closes in ${min} min`, tip: `Unused playtest copy · closes by itself in ${min} min` }),
  signedOut: { word: 'Signed out', tip: 'Studio on this machine is signed out: launches wait until someone signs in' },
  unreachable: (since) => ({ word: `Unreachable · ${since}`, tip: 'The gateway cannot reach this machine' }),
};

/** Sidebar icons: the same Lucide set and weight as the v2 dashboard (24-unit grid, stroke 2, drawn at 16 px), which the user asked for. Lucide is ISC-licensed. */
const NAV_ICONS = {
  devices: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  projects: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  uploads: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  activity: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  connect: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
};

/** @param {keyof typeof NAV_ICONS} name */
export function navIcon(name) {
  const el = svg('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  el.innerHTML = NAV_ICONS[name];
  return el;
}
