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
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      // No hover tooltips anywhere (the user 2026-12-07): a browser title or a data-tip never reaches the page. What a
      // control is for stays in its words, its aria-label (screen readers) or its side panel.
      if (k === 'title' || k === 'data-tip') continue;
      if (k === 'class') el.className = String(v);
      else if (k.charCodeAt(0) === 111 && k.charCodeAt(1) === 110 && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  if (kids.length) appendList(el, kids);
  return el;
}

/**
 * Every text the dashboard draws goes through here, so a UTC time in the gateway's own words ("since 01:36Z") is shown
 * in the viewer's local time wherever it appears (localizeTimes).
 * @param {Node} el @param {*[]} list
 */
function appendList(el, list) {
  for (let i = 0; i < list.length; i++) {
    const k = list[i];
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) { appendList(el, k); continue; }
    el.appendChild(k instanceof Node ? k : document.createTextNode(localizeTimes(String(k))));
  }
}

/** Replaces an element's children in one atomic DOM swap. @param {Element} el @param {...*} kids */
export function render(el, ...kids) {
  if (!kids.length) { el.replaceChildren(); return; }
  const frag = document.createDocumentFragment();
  appendList(frag, kids);
  el.replaceChildren(frag);
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** @param {string} tag @param {Record<string, *>} [attrs] @param {...Node} kids */
export function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) {
    const v = attrs[k];
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  for (let i = 0; i < kids.length; i++) if (kids[i]) el.appendChild(kids[i]);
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
  // A Blender job (a cube), a machine too busy (a gauge).
  blender: 'M8 1.8l5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9zM2.6 4.9 8 8l5.4-3.1M8 8v6.2',
  gauge: 'M3.6 12.4a6 6 0 1 1 8.8 0M8 8.6l2.8-3M8 8.6h.01',
  flask: 'M6 2h4M6.5 2v4L3 13h10L9.5 6V2M4.6 10h6.8',
  plus: 'M8 3v10M3 8h10',
  close: 'M4 4l8 8M12 4l-8 8',
  hub: 'M8 6.2a1.8 1.8 0 1 1 0 3.6 1.8 1.8 0 0 1 0-3.6zM8 1.8v3M8 11.2v3M1.8 8h3M11.2 8h3',
  fit: 'M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3',
  search: 'M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.5 10.5 14 14',
  lock: 'M4.5 7.5h7v6h-7zM6 7.5V5.5a2 2 0 0 1 4 0v2',
  key: 'M10.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM6.2 7.3 2.5 11v2.5H5l1.5-1.5v-1.2h1.2',
  check: 'M3.5 8.5 6.5 11.5 12.5 4.5',
  copy: 'M5.5 5.5h7v8h-7zM3.5 10.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5h7a.5.5 0 0 1 .5.5v.5',
  arrowUpRight: 'M5 11 11 5M6 5h5v5',
  grip: 'M6 4.5h.01M10 4.5h.01M6 8h.01M10 8h.01M6 11.5h.01M10 11.5h.01',
  down: 'M4.5 6.5 8 10l3.5-3.5',
  back: 'M9.5 4.5 6 8l3.5 3.5',
  chev: 'M6.5 4.5 10 8l-3.5 3.5',
  warn: 'M8 5.2v3.6M8 11.2h.01M7.1 2.4 1.6 12.2a1 1 0 0 0 .9 1.5h11a1 1 0 0 0 .9-1.5L8.9 2.4a1 1 0 0 0-1.8 0z',
  // In use: a pulse, the same for whoever works in a window (the user 2026-12-07: no agent-vs-person marks anywhere).
  busy: 'M1.8 8.2h2.7l1.6-3.6 2.9 7 1.6-3.4h3.6',
  timer: 'M8 4a4.8 4.8 0 1 1 0 9.6A4.8 4.8 0 0 1 8 4zM8 6.4v2.4l1.7 1.1M6.5 2.2h3',
  // A window's facts (Devices panel): how long it has been up, its process, its place.
  clock: 'M8 2.2a5.8 5.8 0 1 1 0 11.6A5.8 5.8 0 0 1 8 2.2zM8 4.8V8l2.2 1.4',
  chip: 'M4.8 4.8h6.4v6.4H4.8zM6.6 2.5v2.3M9.4 2.5v2.3M6.6 11.2v2.3M9.4 11.2v2.3M2.5 6.6h2.3M2.5 9.4h2.3M11.2 6.6h2.3M11.2 9.4h2.3',
  pin: 'M8 14s4.6-4.3 4.6-7.7a4.6 4.6 0 0 0-9.2 0C3.4 9.7 8 14 8 14zM8 4.8a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z',
  // Panel facts (metaRows): the game a window or upload is for, an account or owner, how a machine is reached, a branch.
  game: 'M4.6 5h6.8a3 3 0 0 1 2.9 3.7l-.6 2.5a1.5 1.5 0 0 1-2.6.6L9.8 10.4H6.2L4.9 11.8a1.5 1.5 0 0 1-2.6-.6l-.6-2.5A3 3 0 0 1 4.6 5zM5.4 6.9v2.2M4.3 8h2.2M10.6 7.4h.01M11.6 8.6h.01',
  user: 'M8 2.8a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6zM3.5 13.5c.5-2.4 2.3-3.8 4.5-3.8s4 1.4 4.5 3.8',
  link: 'M6.6 9.4l2.8-2.8M7.2 4.6l.9-.9a2.5 2.5 0 0 1 3.5 3.5l-.9.9M8.8 11.4l-.9.9a2.5 2.5 0 0 1-3.5-3.5l.9-.9',
  branch: 'M5 2.5v11M11 5.6a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM11 5.6c0 3.1-6 2.4-6 5.6',
  chat: 'M2.5 3h11v7.5H7L4.5 13v-2.5h-2z',
  stop: 'M4.8 4.8h6.4v6.4H4.8z',
  // In Play (Devices rows), fixing itself (grey), offline (a dimmed card).
  play: 'M5.2 3.6v8.8L12 8z',
  refresh: 'M13 8a5 5 0 0 1-8.6 3.5M3 8a5 5 0 0 1 8.6-3.5M11.8 2.2v2.6H9.2M4.2 13.8v-2.6h2.6',
  offline: 'M2.5 2.5l11 11M6.3 6.4A4.9 4.9 0 0 0 4.6 7.6M10.7 7.1a4.9 4.9 0 0 1 .7.5M2.3 5.4a8 8 0 0 1 2.1-1.5M7 3.6a8 8 0 0 1 6.7 1.8M6.4 10.2a2.3 2.3 0 0 1 3.2 0M8 12.6h.01',
  // One per problem (the user 2026-12-07: "the error icons on everything should describe the error a bit and be unique to
  // each error"): see PROBLEMS.
  signedOut: 'M8 2.8a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6zM3.5 13.5c.5-2.4 2.3-3.8 4.5-3.8s4 1.4 4.5 3.8M2.5 2.5l11 11',
  pluginOld: 'M2.5 7h2.1a1.3 1.3 0 1 1 2.6 0h2.1v6.5H2.5zM12.5 13.5V3M10.5 5l2-2 2 2',
  pluginStopped: 'M2.5 7h2.1a1.3 1.3 0 1 1 2.6 0h2.1v6.5H2.5zM11.5 4v6M14 4v6',
  mcpOff: 'M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11.5v2.5M2.5 2.5l11 11',
  linkBroken: 'M6.5 9.5 4.8 11.2a2 2 0 0 1-2.8-2.8L3.7 6.7M9.5 6.5l1.7-1.7a2 2 0 0 1 2.8 2.8l-1.7 1.7M6 2.5V4M2.5 6H4M10 13.5V12M13.5 10H12',
  copiesOff: 'M6 2h4M6.5 2v4L3 13h10L9.5 6V2M2.5 2.5l11 11',
  updateApp: 'M8 2.5v7M5 6.5 8 9.5 11 6.5M3 11.5v2h10v-2',
  notAnswering: 'M2.5 3h11v7.5H7L4.5 13v-2.5h-2zM6.3 5l3.4 3.4M9.7 5 6.3 8.4',
  windowX: 'M2.5 3.5h11v9h-11zM2.5 6h11M6.3 7.8l3.4 3.4M9.7 7.8l-3.4 3.4',
  folderX: 'M2 4.5h4l1.5 1.5H14v6.5H2zM6.6 7.6l2.8 2.8M9.4 7.6l-2.8 2.8',
  folderOff: 'M2 4.5h4l1.5 1.5H14v6.5H2zM2.5 2.5l11 11',
  sync: 'M3 5.5h9.5M10.5 3.5l2 2-2 2M13 10.5H3.5M5.5 8.5l-2 2 2 2',
  // States (STATE_ICONS): on its way (opening, starting, connecting), a sync that is off.
  pending: 'M3.6 8h.01M8 8h.01M12.4 8h.01',
  syncOff: 'M3 5.5h9.5M10.5 3.5l2 2-2 2M13 10.5H3.5M5.5 8.5l-2 2 2 2M2.5 2.5l11 11',
  pause: 'M6 4v8M10 4v8',
  // Keys, Uploads and Settings problems (the 2026-12-08 audit: a red dot said nothing about which error).
  ban: 'M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM4.1 4.1l7.8 7.8',
  keyMinus: 'M10.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM6.2 7.3 2.5 11v2.5H5l1.5-1.5v-1.2h1.2M10.5 12.5h4',
  keyX: 'M10.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM6.2 7.3 2.5 11v2.5H5l1.5-1.5v-1.2h1.2M11 10.5l3 3M14 10.5l-3 3',
  keyPause: 'M10.5 5.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM6.2 7.3 2.5 11v2.5H5l1.5-1.5v-1.2h1.2M11.5 10.5v3.5M14 10.5v3.5',
  alertCircle: 'M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM8 5.2v3.6M8 10.8h.01',
  checkX: 'M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11zM6.2 6.2l3.6 3.6M9.8 6.2 6.2 9.8',
  shieldX: 'M8 1.8 13 3.6v4.1c0 3-2.1 5.3-5 6.5-2.9-1.2-5-3.5-5-6.5V3.6zM6.3 6l3.4 3.4M9.7 6 6.3 9.4',
  uploadX: 'M6 10V3M3 5.5 6 2.5 9 5.5M2.5 13h5M10 10l3.5 3.5M13.5 10 10 13.5',
};

/**
 * Every problem the dashboard shows, its level and its own icon (the user 2026-12-07): the same on the Devices map, its rows,
 * the side-panel banner, the Projects page and the "N need you" list. Levels: critical (red: it stops the machine or
 * window working), needs (amber: it still works, but wants you), fixing (grey: the gateway is on it), offline (grey,
 * dimmed: the machine is away; the gateway keeps retrying). label: the icon's accessible name (no tooltip).
 * The one wording table for each problem (the 2026-12-08 audit: six copies had drifted): word (the short tag; label when
 * absent), title (the side panel's heading; word when absent), todo (what to do or what's wrong, in a few words: the
 * banner and the "N need you" list), help (the banner's second line, where todo alone doesn't say what to do). Read them through problemWord / problemTitle / problemTodo.
 * @typedef {'fine'|'fixing'|'needs'|'critical'|'offline'} Level
 * @type {Record<string, {level: Level, icon: keyof typeof ICONS, label: string, word?: string, title?: string, todo?: string, help?: string}>}
 */
export const PROBLEMS = {
  signedOut: { level: 'critical', icon: 'signedOut', label: 'Signed out', todo: 'Sign in to Studio there' },
  pair: { level: 'critical', icon: 'key', label: 'Not paired', todo: 'Pair it again' },
  // Only a machine whose app the hub refused (HEALTH_STATUS_RELAY). A window's slower copy relay is a grey note, not a problem (windowNoteLine).
  appTooOld: { level: 'critical', icon: 'updateApp', label: 'App too old', todo: 'Update the app' },
  mcpOff: { level: 'critical', icon: 'mcpOff', label: 'Studio MCP off', word: 'MCP off', title: 'Studio MCP is off', todo: 'Turn on Studio MCP' },
  studioMcpOff: { level: 'critical', icon: 'mcpOff', label: 'Studio MCP off', word: 'MCP off', title: 'Studio MCP is off', todo: 'Turn on Studio MCP' },
  copiesNotConnecting: { level: 'critical', icon: 'copiesOff', label: 'Can’t run playtests', word: 'Can’t playtest', title: 'Can’t run playtests', todo: 'Can’t run playtests', help: 'Studio is stuck. Quit it on that computer.' },
  mcpDisconnected: { level: 'critical', icon: 'linkBroken', label: 'MCP disconnected', todo: 'Studio isn’t answering' },
  notAnswering: { level: 'critical', icon: 'notAnswering', label: 'Not answering', todo: 'Not answering' },
  didntReopen: { level: 'critical', icon: 'windowX', label: 'Didn’t reopen', todo: 'Didn’t reopen' },
  rojoFailed: { level: 'critical', icon: 'folderX', label: 'Rojo failed', todo: 'Rojo failed' },
  folderMissing: { level: 'critical', icon: 'folderOff', label: 'Folder missing', todo: 'Folder missing' },
  // Its processor or memory has been full for a while (health.overload.*): picks put it last of its equals, nothing is held back for it.
  overloaded: { level: 'needs', icon: 'gauge', label: 'Overloaded', todo: 'Overloaded' },
  pluginOld: { level: 'needs', icon: 'pluginOld', label: 'Old plugin', todo: 'Restart Studio to update' },
  // The plugin is installed but died in that window (the swap loop ran it out of memory, 2026-12-08): nothing syncs
  // there until the window restarts.
  pluginNotLoaded: { level: 'critical', icon: 'pluginStopped', label: 'Plugin stopped', todo: 'Restart this window' },
  syncNeeded: { level: 'needs', icon: 'sync', label: 'Sync needed', todo: 'Sync needed' },
  syncRetrying: { level: 'needs', icon: 'sync', label: 'Sync retrying', todo: 'Sync needed' },
  copyNotAnswering: { level: 'fixing', icon: 'notAnswering', label: 'Not answering' },
  reconnecting: { level: 'fixing', icon: 'refresh', label: 'Reconnecting' },
  restarting: { level: 'fixing', icon: 'refresh', label: 'Restarting' },
  resumesAfterPlay: { level: 'fixing', icon: 'pause', label: 'Resumes after Play' },
  connecting: { level: 'fixing', icon: 'refresh', label: 'Connecting' },
  linkRefresh: { level: 'fixing', icon: 'refresh', label: 'Restarts after runs' },
  appUpdate: { level: 'fixing', icon: 'refresh', label: 'Updates after playtests' },
  offline: { level: 'offline', icon: 'offline', label: 'Offline' },
  // Keys, Uploads and Settings.
  keyHeld: { level: 'critical', icon: 'ban', label: 'Account moderated' },
  keyOnHold: { level: 'fixing', icon: 'keyPause', label: 'On hold (you)' },
  keyInvalid: { level: 'critical', icon: 'keyX', label: 'Key can’t sign' },
  keyCheckFailed: { level: 'critical', icon: 'checkX', label: 'Check failed' },
  scopeMissing: { level: 'needs', icon: 'keyMinus', label: 'Missing scope' },
  uploadBlocked: { level: 'critical', icon: 'shieldX', label: 'Blocked' },
  uploadFailed: { level: 'critical', icon: 'uploadX', label: 'Failed' },
  cookieInvalid: { level: 'critical', icon: 'lock', label: 'Cookie invalid' },
  actionFailed: { level: 'critical', icon: 'alertCircle', label: 'Didn’t work' },
};

/** A problem's short tag ("MCP off"); an unknown key "Needs attention". @param {string} key */
export const problemWord = (key) => PROBLEMS[key]?.word ?? PROBLEMS[key]?.label ?? 'Needs attention';
/** A problem's side-panel heading ("Studio MCP is off"). @param {string} key */
export const problemTitle = (key) => PROBLEMS[key]?.title ?? problemWord(key);
/**
 * What to do about a problem, or what is wrong, in a few words ("Turn on Studio MCP"); null when it has none.
 * inline: lower-cased to follow a name ("MacBook: turn on Studio MCP"), except a leading Studio or Rojo.
 * @param {string} key @param {{inline?: boolean}} [o] @returns {string|null}
 */
export function problemTodo(key, { inline = false } = {}) {
  const t = PROBLEMS[key]?.todo ?? null;
  return t && inline && !/^(?:Studio|Rojo)\b/.test(t) ? t[0].toLowerCase() + t.slice(1) : t;
}

/**
 * The icon of a state that is not a problem, one per meaning (the user 2026-12-08, "what does clock mean"): on its way
 * (dots), stopped or not opened (a square), a sync that is off (crossed arrows), a copy's countdown (a timer), in use (a
 * pulse), syncing (arrows). A plain fine state (idle, running) has none: calm when nothing needs saying.
 */
export const STATE_ICONS = /** @type {Record<string, keyof typeof ICONS>} */ ({
  opening: 'pending', starting: 'pending', connecting: 'pending', stopped: 'stop', notOpened: 'stop',
  notSyncing: 'syncOff', closesIn: 'timer', inUse: 'busy', syncing: 'sync',
});

/**
 * A Studio window's problem key (PROBLEMS), as Devices' windowStatus orders them: a window that stopped answering (a
 * test copy's is grey: the gateway closes it), its health, an old plugin; null when it is fine.
 * @param {*} s a /api/devices-map studios row @returns {string|null}
 */
export function windowProblemKey(s) {
  if (!s) return null;
  if (s.status === 'quarantined' || s.status === 'unresponsive') return s.testCopy || s.kind === 'testCopy' ? 'copyNotAnswering' : 'notAnswering';
  if (s.health?.reason) return s.health.reason;
  return s.pluginProblem || s.pluginRestart ? 'pluginOld' : null;
}

/** Worst first: what a machine's or project's level is when it has several problems. */
export const LEVEL_RANK = /** @type {Record<string, number>} */ ({ critical: 4, needs: 3, fixing: 2, offline: 1, fine: 0 });

/** A problem's level and icon by its key; an unknown key needs you, with the plain warning sign. @param {string} key @param {Level} [fallback] */
export function problemOf(key, fallback = 'needs') {
  return PROBLEMS[key] ?? { level: fallback, icon: /** @type {keyof typeof ICONS} */ ('warn'), label: 'Needs attention' };
}

/**
 * A problem's one icon (Devices map and rows, Projects rows): its own picture, coloured by its level, no words and no
 * tooltip (a click opens the side panel, whose banner says what and why). @param {string} key @param {Level} [level] its level when not PROBLEMS'
 */
export function problemIcon(key, level) {
  const p = problemOf(key, level);
  const lv = level ?? p.level;
  return h('span', { class: `st ic lv ${lv}`, 'data-problem': key, 'aria-label': p.label }, icon(p.icon, 'dv-stic'));
}

/** Cached template SVG nodes cloned on demand (avoids recreating/setting 10 SVG attributes per icon). @type {Map<string, SVGElement>} */
const iconTemplates = new Map();

/** @param {keyof typeof ICONS} name @param {string} [cls] */
export function icon(name, cls) {
  const key = Object.hasOwn(ICONS, name) ? name : 'folder';
  let tpl = iconTemplates.get(key);
  if (!tpl) {
    tpl = svg('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, svg('path', { d: ICONS[key] }));
    iconTemplates.set(key, tpl);
  }
  const el = /** @type {SVGElement} */ (tpl.cloneNode(true));
  if (cls) el.setAttribute('class', cls);
  return el;
}

/**
 * A machine's Modes (machines.mode, the user 2026-12-19), in the order its control shows them: what agents may open
 * there in each, Studios (open_place) and playtests (test copies), and the one line that says it in words (the
 * Devices panel shows it in Off; Settings > machine shows the chosen Mode's under the row's name).
 */
export const MODES = Object.freeze([
  { value: 'off', label: 'Off', studios: false, playtests: false, line: 'Agents open nothing here.' },
  { value: 'developer', label: 'Developer', studios: true, playtests: false, line: 'Agents open Studios here, no playtests.' },
  { value: 'playtest', label: 'Playtest', studios: false, playtests: true, line: 'Agents open test copies here, nothing else.' },
  { value: 'both', label: 'Both', studios: true, playtests: true, line: 'Agents open Studios and test copies here.' },
]);
/**
 * A Mode's two marks inside its button in the Devices panel: a Studio window and a flask (the icons of the panel's
 * Studio windows and Tasks lists), each drawn full when agents may open that there and lighter when not, so
 * the four choices read without words. Decoration only: the control's caption and the button's name say it in words.
 * @param {string} mode
 */
export function modeMarks(mode) {
  const o = MODES.find((x) => x.value === mode);
  return h('span', { class: 'seg-marks', 'aria-hidden': 'true' }, icon('studio', o?.studios ? undefined : 'no'), icon('flask', o?.playtests ? undefined : 'no'));
}

/** Rojo's real R mark (from Rojo's own brand image), as an <img>. */
export function rojoMark(size = 14) {
  // The R in quiet grey everywhere, drawn like Settings' Rojo icon (the user 2026-12-06: "the Rojo R should be that same
  // color, just like it is in settings").
  return h('span', { class: 'rojo-r', 'aria-hidden': 'true', style: { width: `${size}px`, height: `${size}px` } });
}

/** A dropped sync turns yellow after this many failed reconnect tries (syncDownLoud). */
export const SYNC_RETRY_WARN_TRIES = 3;

/**
 * How loud a dropped Rojo sync is: amber only when the user has to do something (the user 2026-12-06: "what if i just dont
 * want to sync right now"; 2026-12-07: "Why does it say it needs to sync if its already syncing"). null (grey, no
 * banner, border or header alert) while the gateway reconnects it by itself, waiting for Play to end (waitingPlay)
 * included, however many runs need it. 'warn' when its reconnects keep failing (SYNC_RETRY_WARN_TRIES), or when the
 * gateway won't reconnect it and a test copy was made since it dropped (needed). Never red.
 * @param {{retrying?: boolean, tries?: number, needed?: boolean, waitingPlay?: boolean}|null|undefined} sd @returns {'warn'|null}
 */
export function syncDownLoud(sd) {
  if (!sd) return null;
  if (sd.retrying) return !sd.waitingPlay && Number(sd.tries) >= SYNC_RETRY_WARN_TRIES ? 'warn' : null;
  return sd.needed ? 'warn' : null;
}

/** A level's plain icon, for a problem with no key of its own (problemIcon has the per-problem ones). @param {Level} level */
export function levelIcon(level) {
  if (level === 'critical') return h('span', { class: 'st ic lv critical', 'aria-label': 'Not working' }, icon('warn', 'dv-stic'));
  if (level === 'needs') return h('span', { class: 'st ic lv needs', 'aria-label': 'Needs you' }, icon('warn', 'dv-stic'));
  if (level === 'fixing') return h('span', { class: 'st ic lv fixing', 'aria-label': 'Fixing itself' }, icon('refresh', 'dv-stic'));
  if (level === 'offline') return h('span', { class: 'st ic lv offline', 'aria-label': 'Offline' }, icon('offline', 'dv-stic'));
  return null;
}

/**
 * A dropped sync's status word, tip and tone. "Reconnecting" only while the gateway really reconnects (retrying);
 * "Resumes after Play" while that waits for its window to leave Play (waitingPlay). An amber tip says what to do.
 * @param {{retrying?: boolean, tries?: number, needed?: boolean, waitingPlay?: boolean}} sd @param {string} other the project, or the window it synced into
 * @returns {{word: string, key?: string, tip: string, tone: 'warn'|'idle'}}
 */
export function syncDownStatus(sd, other) {
  if (syncDownLoud(sd)) {
    return sd.retrying
      ? { word: 'Sync retrying', key: 'syncRetrying', tip: `Reconnecting ${other} keeps failing (${sd.tries} tries). Reconnect it by hand, or check its Rojo server`, tone: 'warn' }
      : { word: 'Sync needed', key: 'syncNeeded', tip: `Test copies made since it dropped may have old code. Reconnect the sync with ${other}`, tone: 'warn' };
  }
  if (sd.retrying && sd.waitingPlay) return { word: 'Resumes after Play', key: 'resumesAfterPlay', tip: `The sync with ${other} is paused while the window is in Play; it reconnects by itself in Edit`, tone: 'idle' };
  return sd.retrying
    ? { word: 'Reconnecting', key: 'reconnecting', tip: `The sync with ${other} dropped; the gateway is reconnecting it`, tone: 'idle' }
    : { word: 'Not syncing', state: 'notSyncing', tip: `Not syncing with ${other}`, tone: 'idle' };
}

/**
 * Puts what a page shows in the address bar without mounting anything, and tells the shell, which compares the next
 * route with this one (without it, Back to a page's plain route looked like no change and the panel stayed open).
 * @param {string} hash @param {{push?: boolean}} [o] push: a step Back undoes; else the step is replaced
 */
export function setRoute(hash, { push = false } = {}) {
  if (location.hash === hash) return;
  if (push) history.pushState(null, '', hash); else history.replaceState(null, '', hash);
  window.dispatchEvent(new CustomEvent('rag:route-set'));
}

/**
 * A side panel's route, the same on every page (the 2026-12-08 audit: Devices pushed, Projects replaced): opening a
 * panel is a step Back undoes; closing it replaces the step, so Back never reopens what was just closed.
 * @param {string} hash @param {{open: boolean}} o
 */
export function panelRoute(hash, { open }) {
  setRoute(hash, { push: open });
}

/** An ago() word in a sentence: "just now", else "5 min ago". @param {string} word */
export const agoWords = (word) => (word === 'now' ? 'just now' : `${word} ago`);
/** How long ago a time was, in a sentence ("just now", "5 min ago"). @param {string|number|Date} t */
export const agoText = (t) => agoWords(ago(t));

/**
 * A dialog's close button (the X in its corner), the same in every dialog. @param {() => void} onclick
 * @param {{disabled?: boolean, label?: string}} [o] label: what it says to screen readers ('Close', or 'Cancel' where it cancels)
 */
export function closeButton(onclick, { disabled = false, label = 'Close' } = {}) {
  return h('button', { type: 'button', class: 'wdlg-x', 'aria-label': label, onclick, disabled: disabled || null }, icon('close'));
}

/** What Tab can reach inside a dialog. */
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps Tab inside the topmost open dialog (any [aria-modal="true"], whichever view opened it: the 2026-12-08 audit
 * found only Settings' confirms trapped it). The shell calls it for every Tab; true when it moved the focus.
 * @param {KeyboardEvent} e @returns {boolean}
 */
export function trapDialogTab(e) {
  if (e.key !== 'Tab' || e.defaultPrevented) return false;
  const box = /** @type {HTMLElement|undefined} */ ([...document.querySelectorAll('[aria-modal="true"]')].pop());
  if (!box) return false;
  const f = /** @type {HTMLElement[]} */ ([...box.querySelectorAll(FOCUSABLE)]).filter((el) => el.getClientRects().length > 0);
  if (!f.length) return false;
  const first = f[0]; const last = f[f.length - 1];
  const at = /** @type {Element|null} */ (document.activeElement);
  const wrap = !at || !box.contains(at) ? (e.shiftKey ? last : first)
    : e.shiftKey && at === first ? last : !e.shiftKey && at === last ? first : null;
  if (!wrap) return false;
  e.preventDefault();
  wrap.focus();
  return true;
}

/**
 * A list's redraw signature: its length and its first and last entries' times, so a capped log (the gateway keeps the
 * newest entries) still redraws when a new entry pushes an old one out (its length alone stops changing).
 * @param {*[]|null|undefined} list
 */
export function listSig(list) {
  const n = list?.length ?? 0;
  return n ? `${n}|${list?.[0]?.at ?? ''}|${list?.[n - 1]?.at ?? ''}|${list?.[n - 1]?.type ?? ''}` : '0';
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

// Times people see are always in the viewer's own time zone and clock style (12 or 24 hour), from the browser and OS,
// never a fixed zone (the user 2026-12-08: "make sure that everything in the app is in local time"). Stored data and
// agents' results stay UTC ISO; these helpers convert only for the screen. One format everywhere: hour and minute,
// plus seconds in logs; a date only when it isn't today.
const HOUR_MINUTE = /** @type {const} */ ({ hour: 'numeric', minute: '2-digit' });
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Cached Intl.DateTimeFormat instances (rebuilt only if TZ changes in tests). */
let fmtTz = null;
/** @type {Intl.DateTimeFormat|null} */ let fmtTime = null;
/** @type {Intl.DateTimeFormat|null} */ let fmtClock = null;
/** @type {Intl.DateTimeFormat|null} */ let fmtMonthDay = null;
let dayTodayStart = 0;
let dayYesterdayStart = 0;
let dayTomorrowStart = 0;

function ensureFormatters() {
  const tz = `${typeof process !== 'undefined' ? (process.env?.TZ ?? '') : ''}|${new Date().getTimezoneOffset()}`;
  if (fmtTime && tz === fmtTz) return;
  fmtTz = tz;
  fmtTime = new Intl.DateTimeFormat(undefined, HOUR_MINUTE);
  fmtClock = new Intl.DateTimeFormat(undefined, { ...HOUR_MINUTE, second: '2-digit' });
  fmtMonthDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  dayTomorrowStart = 0;
}

function ensureDayBounds() {
  const now = Date.now();
  if (now >= dayTodayStart && now < dayTomorrowStart) return;
  const t = new Date(now);
  const start = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  dayTodayStart = start.getTime();
  dayYesterdayStart = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1).getTime();
  dayTomorrowStart = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1).getTime();
}

/** @param {string|number|Date|null|undefined} t @returns {Date|null} */
const dateOf = (t) => { if (t == null || t === '') return null; const d = t instanceof Date ? t : new Date(t); return Number.isFinite(d.getTime()) ? d : null; };

/** Local clock time, "2:14 PM" (or "14:14" where the OS uses 24 hours); '' for no time. @param {string|number|Date|null|undefined} t */
export function localTime(t) {
  const d = dateOf(t);
  if (!d) return '';
  ensureFormatters();
  return /** @type {Intl.DateTimeFormat} */ (fmtTime).format(d);
}

/** Local clock time with seconds, for log lines: "2:14:05 PM". @param {string|number|Date|null|undefined} t */
export function localClock(t) {
  const d = dateOf(t);
  if (!d) return '';
  ensureFormatters();
  return /** @type {Intl.DateTimeFormat} */ (fmtClock).format(d);
}

/** Local date and time: "Today, 2:14 PM", "Yesterday, 2:14 PM" or "Dec 5, 2:14 PM". @param {string|number|Date|null|undefined} t */
export function localDateTime(t) {
  const d = dateOf(t);
  if (!d) return '';
  ensureFormatters();
  ensureDayBounds();
  const time = /** @type {Intl.DateTimeFormat} */ (fmtTime).format(d);
  const ms = d.getTime();
  if (ms >= dayTodayStart && ms < dayTomorrowStart) return `Today, ${time}`;
  if (ms >= dayYesterdayStart && ms < dayTodayStart) return `Yesterday, ${time}`;
  return `${/** @type {Intl.DateTimeFormat} */ (fmtMonthDay).format(d)}, ${time}`;
}

/** A full ISO time in a text ("2026-12-08T01:36:28.511Z"). */
const ISO_IN_TEXT = /\b\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z\b/g;
/** A UTC clock time in a text ("01:36Z", "01:36:28Z"), as the gateway writes them for agents. */
const UTC_CLOCK_IN_TEXT = /\b(\d\d):(\d\d)(?::(\d\d))?Z\b/g;

/**
 * The gateway's own words with every UTC time in them shown in local time: full ISO times as localDateTime, "01:36Z"
 * clock times as localTime (localClock with seconds). A clock time has no date: it is taken as the one nearest `at`
 * (the time of the entry that says it).
 * @param {*} text @param {string|number|Date|null} [at]
 */
export function localizeTimes(text, at = null) {
  if (typeof text !== 'string' || text.indexOf('Z') === -1 || !/\dZ\b/.test(text)) return text;
  const ref = dateOf(at)?.getTime() ?? Date.now();
  return text
    .replace(ISO_IN_TEXT, (iso) => localDateTime(iso))
    .replace(UTC_CLOCK_IN_TEXT, (_m, hh, mm, ss) => {
      const r = new Date(ref);
      let t = Date.UTC(r.getUTCFullYear(), r.getUTCMonth(), r.getUTCDate(), Number(hh), Number(mm), Number(ss ?? 0));
      if (t - ref > DAY_MS / 2) t -= DAY_MS;
      else if (ref - t > DAY_MS / 2) t += DAY_MS;
      return ss ? localClock(t) : localTime(t);
    });
}

/**
 * A machine's name: its label exactly as the user typed it, else its id
 * (2026-12-07: labels are what the user typed; nothing is added or cut).
 * @param {string|null|undefined} label @param {string} [id]
 */
/** The words for the routes a hub finds by itself (devices.routes); an address added by hand is named by itself. */
export const ROUTE_WORDS = Object.freeze({ lan: 'LAN', tailscale: 'Tailscale' });

/**
 * A route's name, as the map line and Settings show it: "LAN", "Tailscale", or a route added by hand by its own name,
 * else its address. @param {{kind?: string, id?: string, name?: string}|null|undefined} r
 */
export function routeName(r) {
  return ROUTE_WORDS[/** @type {'lan'|'tailscale'} */ (r?.kind ?? '')] ?? (r?.name || String(r?.id ?? ''));
}

/**
 * Why a route failed, in plain words, from what the machine's app said (route-results: a socket error, a TLS failure,
 * the hub's answer): '' when it said nothing or nothing plain fits (the line then says only that it fails).
 * @param {string|null|undefined} reason
 */
export function routeFailWords(reason) {
  const s = String(reason ?? '');
  if (!s) return '';
  if (/ETIMEDOUT|timed? ?out|timeout/i.test(s)) return 'timed out';
  if (/ECONNREFUSED/.test(s)) return 'refused';
  if (/ENOTFOUND|EAI_AGAIN|EAI_NONAME/.test(s)) return 'name not found';
  if (/EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL|EHOSTDOWN|ENETDOWN/.test(s)) return 'no network path';
  if (/ECONNRESET|ECONNABORTED|EPIPE|socket hang up|closed/i.test(s)) return 'connection dropped';
  if (/no pin/i.test(s)) return 'pair again to use it';
  if (/certificate|pin/i.test(s)) return 'wrong certificate';
  if (/Unexpected server response|HTTP \d/i.test(s)) return 'not the hub';
  return '';
}

/**
 * The machine card's grey route line (the user 2026-12-12 "1. A"): a route of its list that has worked from that
 * machine before (worked, DATA_DEVICE_ROUTES_FILE) failing now while another carries the link, e.g. "Tailscale route
 * fails: timed out". null when every route it tried works, when the failing one never worked from there (the user
 * 2026-12-13: a machine in another place reading "LAN route fails" while on Tailscale is noise; list_devices' routes
 * still have it), or when none carries the link (the card's offline state says that).
 * @param {{routes?: {kind?: string, id?: string, name?: string, state?: string, reason?: string, worked?: boolean}[]}|null|undefined} reach
 */
export function routeFailLine(reach) {
  const routes = Array.isArray(reach?.routes) ? reach.routes : [];
  if (!routes.some((r) => r?.state === 'inUse')) return null;
  const failing = routes.find((r) => r?.state === 'offline' && r.worked === true);
  if (!failing) return null;
  const why = routeFailWords(failing.reason);
  return `${routeName(failing)} route fails${why ? `: ${why}` : ''}`;
}

/**
 * One entry of a devices.routes value as {id, kind, name?, address?}: the setting takes 'lan', 'tailscale', an address,
 * or {kind, name?, address?}. id names it the way the map's reach.routes does (the kind, or the address).
 * @param {*} e
 */
export function routeEntry(e) {
  if (typeof e === 'string') return Object.hasOwn(ROUTE_WORDS, e) ? { id: e, kind: e } : { id: e, kind: 'manual', address: e };
  const kind = String(e?.kind ?? 'manual');
  if (kind !== 'manual') return { id: kind, kind };
  const address = String(e?.address ?? '');
  return { id: address, kind, address, ...(e?.name ? { name: String(e.name) } : {}) };
}

export function machineName(label, id = '') {
  return String(label ?? '').trim() || String(id ?? '');
}

/**
 * A machine's icon: a laptop or a desktop, from what the machine reports or its Machine type setting (the map's
 * formFactor). Never from its name (the 2026-12-08 audit). @param {{formFactor?: string|null}|null|undefined} m a /api/devices-map machine
 */
export function machineIconName(m) {
  return m?.formFactor === 'laptop' ? 'laptop' : 'monitor';
}

/**
 * One filter control for every page (Projects, Uploads, Settings, Activity): buttons in one bordered strip, the picked
 * one filled; a count beside a label, amber when it is something the user acts on (tone 'warn').
 * @param {{id: string, label: string, count?: number, tone?: 'warn'|null}[]} options @param {string} current
 * tabs: it switches what the page shows (a tab list) rather than filtering it.
 * @param {(id: string) => void} onPick @param {{label?: string, cls?: string, tabs?: boolean}} [o]
 */
export function segmented(options, current, onPick, { label = '', cls = '', tabs = false } = {}) {
  return h('div', { class: `seg${cls ? ` ${cls}` : ''}`, role: tabs ? 'tablist' : 'group', 'aria-label': label || null },
    options.map((o) => h('button', {
      type: 'button', class: current === o.id ? 'on' : null, onclick: () => onPick(o.id),
      ...(tabs ? { role: 'tab', 'aria-selected': String(current === o.id) } : { 'aria-pressed': String(current === o.id) }),
    },
      o.label, o.count ? h('span', { class: `seg-n${o.tone ? ` ${o.tone}` : ''}` }, String(o.count)) : null)));
}

/**
 * One icon per kind of fact (the user 2026-12-08: every line under a title gets an icon, the same in every view): how long
 * it has been up or how old it is, its process, its place, the game, the machine it is on (a laptop or a desktop), an
 * account or owner, how it is reached, the hub, a folder, a branch, a countdown, the way back, who asked for it.
 */
export const META_ICONS = /** @type {const} */ ({
  age: 'clock', pid: 'chip', placeId: 'pin', game: 'game', machine: 'monitor', laptop: 'laptop', account: 'user',
  reach: 'link', hub: 'hub', folder: 'folder', branch: 'branch', closes: 'timer', back: 'back', stopped: 'stop', askedBy: 'chat',
  window: 'studio', copy: 'flask', run: 'copy',
});

/**
 * @typedef {{kind?: keyof typeof META_ICONS, ic?: string, mark?: Node, text: *, label?: string, tone?: 'warn'|'crit'|null, onclick?: (() => void)|null}} Meta
 */

/**
 * The window a project syncs into, as a panel fact: the window's icon (a test copy's flask), "Machine · window", and a
 * link that opens that window's panel; the same fact wherever a sync's window is named (the user 2026-12-08: "make this a
 * window icon and say the name of the window and a link to it like the window has for the project").
 * @param {{id: string, where: string, isCopy?: boolean}} holder @param {(id: string, isCopy: boolean) => void} open
 * @returns {Meta}
 */
export const syncedWindowMeta = (holder, open) => ({
  kind: holder.isCopy ? 'copy' : 'window', text: holder.where, label: 'Syncing into', onclick: () => open(holder.id, Boolean(holder.isCopy)),
});

/**
 * A title's facts, one quiet line each with its icon (META_ICONS by kind, or its own ic or mark), the same in every panel.
 * A fact with onclick is a link (a machine, a project, Back). inline: the same facts side by side, for a page-wide header.
 * @param {(Meta|null|undefined|false)[]} items @param {{inline?: boolean}} [o]
 */
export function metaRows(items, { inline = false } = {}) {
  const list = /** @type {Meta[]} */ (items.filter(Boolean));
  if (!list.length) return null;
  return h('div', { class: `meta${inline ? ' inline' : ''}` }, list.map((m) => {
    const name = m.ic ?? (m.kind ? META_ICONS[m.kind] : null);
    const mark = m.mark ?? (name ? icon(/** @type {*} */ (name)) : null);
    const text = m.onclick ? h('button', { type: 'button', class: 'meta-link', onclick: m.onclick }, m.text) : h('span', { class: 'meta-t' }, m.text);
    return h('div', { class: `meta-row${m.tone ? ` ${m.tone}` : ''}`, 'aria-label': m.label ? `${m.label}: ${typeof m.text === 'string' ? m.text : ''}`.trim() : null }, mark, text);
  }));
}

/**
 * A side panel's head, the same in Devices, Projects and Uploads (the user 2026-12-08): its picture, the title (it wraps,
 * up to three lines, and never runs under the X), its facts (metaRows), whatever the view adds below (a state line, its
 * buttons), and the X.
 * @param {{pic?: string|Node|null, title: *, meta?: (Meta|null|undefined|false)[], below?: *[], onClose?: (() => void)|null, cls?: string}} o
 */
export function panelHead({ pic = null, title, meta = [], below = [], onClose = null, cls = '' }) {
  return h('div', { class: `ph${cls ? ` ${cls}` : ''}` },
    pic ? h('div', { class: 'ph-pic' }, typeof pic === 'string' ? icon(/** @type {*} */ (pic)) : pic) : null,
    h('div', { class: 'ph-t' }, h('h2', { class: 'ph-title' }, title), metaRows(meta), ...below),
    onClose ? h('button', { type: 'button', class: 'ph-x', 'aria-label': 'Close', onclick: onClose }, icon('close')) : null);
}

const RAW_ID_PREFIX =/^(?:[a-z0-9_-]+:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:\s*/i;
const RAW_UUID_RE = /\b(?:[a-z0-9_-]+:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const OLD_PLUGIN_RE = /not one the gateway installed|old plugin|outdated plugin|restart studio to finish the update/i;
// ROJO_PLUGIN_MISSING_TEXT and kin: the gateway's plugin isn't in that Studio (the user: one short line plus a button).
const PLUGIN_MISSING_RE = /plugin is not (?:running|installed) in this Studio|plugin isn't (?:running|installed)/i;

/**
 * Turns a gateway/fetch error into a calm human sentence plus optional
 * technical detail (the raw words, never shown: the user 2026-12-15 "remove technical stuff") and action hint.
 * Never returns raw Studio IDs, "RAG request failed", HTTP codes, or JSON.
 * @param {*} e @param {string} [fallback]
 * @returns {{text: string, technical: string|null, reason: string|null, action: 'restart'|'install'|null}}
 */
export function describeError(e, fallback = 'That did not work.') {
  const body = e?.body && typeof e.body === 'object' ? e.body : null;
  const reason = typeof body?.reason === 'string' ? body.reason : (typeof body?.code === 'string' ? body.code : null);
  const rawErr = String(body?.error ?? e?.message ?? (typeof e === 'string' ? e : '')).trim();
  const explicitTech = typeof body?.technical === 'string' && body.technical.trim() ? body.technical.trim() : null;
  // The gateway's own plain line for the user (POST /studios/close's no_process, c9efe92): shown as it is,
  // its agent-facing error and technical detail kept aside (never shown).
  const userError = typeof body?.userError === 'string' && body.userError.trim() ? body.userError.trim() : null;
  if (userError) return { text: userError, technical: explicitTech ?? (rawErr && rawErr !== userError ? rawErr : null), reason, action: null };

  let text = rawErr.replace(/\s*\(fixed in code[\s\S]*$/i, '').trim();

  if (PLUGIN_MISSING_RE.test(text)) return { text: 'Plugin not installed', technical: explicitTech ?? (rawErr || null), reason, action: 'install' };

  const isOldPlugin = Boolean(reason && /old_?plugin|plugin_?(?:mismatch|restart|outdated|stale|unauthorized)/i.test(reason))
    || OLD_PLUGIN_RE.test(text);
  if (isOldPlugin) {
    const cleanServer = !RAW_UUID_RE.test(text) && !/RAG(?:\s*\([^)]*\))?\s+request failed|HTTP\s*(?:error)?\s*:?\s*\d{3}|[{}]/i.test(text)
      && !/not one the gateway installed/i.test(text);
    const calm = cleanServer && text ? text : 'This window runs an old plugin. Restart it to sync.';
    return {
      text: calm,
      technical: explicitTech ?? (rawErr && rawErr !== calm ? rawErr : null),
      reason,
      action: 'restart',
    };
  }

  // Unwrap embedded JSON error payloads (e.g. `<machine>:uuid: RAG (...) request failed: Unknown HTTP error: 401: {"error":"..."}`).
  const jsonStart = text.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(text.slice(jsonStart));
      if (parsed && typeof parsed === 'object') {
        const inner = String(parsed.error ?? parsed.message ?? '').trim();
        if (inner) text = inner;
      }
    } catch { /* not valid JSON; handled below */ }
  }

  text = text
    .replace(RAW_ID_PREFIX, '')
    .replace(/RAG(?:\s*\(Roblox Agent Gateway\))?\s+request failed:\s*/gi, '')
    .replace(/(?:Unknown\s+)?HTTP(?:\s+error)?\s*:?\s*\d{3}\s*:?\s*/gi, '')
    .replace(RAW_ID_PREFIX, '')
    .replace(RAW_UUID_RE, '')
    .replace(/\s*\(fixed in code[\s\S]*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[:\s-]+/, '')
    .trim();

  if (OLD_PLUGIN_RE.test(text)) {
    return {
      text: 'This window runs an old plugin. Restart it to sync.',
      technical: explicitTech ?? (rawErr || null),
      reason,
      action: 'restart',
    };
  }
  if (!text || /[{}]/.test(text) || /^Error:\s*$/i.test(text)) {
    text = fallback;
  }

  const technical = explicitTech ?? (rawErr && rawErr !== text ? rawErr : null);
  return { text, technical, reason, action: null };
}

/** Human-friendly error text: strips IDs, HTTP wrappers, JSON, and agent-facing prompts. @param {*} e @param {string} [fallback] */
export function humanError(e, fallback = 'That did not work.') {
  return describeError(e, fallback).text;
}

/** Calm bottom-center toast (optional Undo button). */
let toastTimer = 0;
let toastHasUndo = false;
export function clearToast({ keepUndo = true } = {}) {
  if (keepUndo && toastHasUndo) return;
  clearTimeout(toastTimer);
  toastHasUndo = false;
  const host = typeof document !== 'undefined' ? document.getElementById('toast') : null;
  if (host) render(host);
}

/** @param {string} text @param {{undo?: () => void, ms?: number}} [opts] */
export function showToast(text, { undo, ms } = {}) {
  const host = typeof document !== 'undefined' ? document.getElementById('toast') : null;
  if (!host) return;
  clearTimeout(toastTimer);
  toastHasUndo = Boolean(undo);
  const ttl = ms ?? (undo ? 10000 : 2600);
  const dismiss = () => { clearTimeout(toastTimer); toastHasUndo = false; render(host); };
  render(host, h('div', { class: 'toast-bar', role: 'status' },
    h('span', null, text),
    undo ? h('button', { class: 'btn small', onclick: () => { dismiss(); undo(); } }, 'Undo') : null));
  toastTimer = window.setTimeout(dismiss, ttl);
}

/** Safe clipboard copy with execCommand fallback and zero unhandled promise rejections. */
export async function copyText(text, okMsg = 'Copied') {
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = String(text ?? '');
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  };
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(String(text ?? ''));
      showToast(okMsg);
      return true;
    }
  } catch { /* fall through to execCommand */ }
  if (fallback()) { showToast(okMsg); return true; }
  showToast('Could not copy automatically — select the text to copy.');
  return false;
}

/** Tells app.js shell to refresh sidebar counts and triage pill immediately. */
export function notifyShell() {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('rag:refresh-shell'));
}

/** Who hears about a poll that threw (the shell, app.js: logged, and a quiet Retry). @type {(e: *) => void} */
let pollError = (e) => console.error('[dashboard] a poll hit an error', e);
/** @param {(e: *) => void} fn */
export function onPollError(fn) { pollError = fn; }

/**
 * Polls `fn` every `ms` while the page is visible (and `active()` is true, for keep-alive tabs); returns a stop function.
 * A throw never stops the polling (the next tick may work) and is reported to the shell, which logs it and shows a quiet
 * Retry instead of a silent stale page.
 * @param {() => Promise<void>} fn @param {number} ms @param {{active?: (() => boolean)|null}} [opts]
 */
export function poll(fn, ms, { active = null } = {}) {
  let timer = 0; let stopped = false; let running = false; let lastRunAt = 0; let dirty = false;
  const tick = async () => {
    if (stopped || running) return;
    clearTimeout(timer);
    running = true;
    if (!document.hidden && (!active || active())) {
      lastRunAt = Date.now();
      dirty = false;
      try { await fn(); } catch (e) { if (!stopped) pollError(e); }
    }
    running = false;
    if (!stopped) timer = window.setTimeout(tick, ms);
  };
  // Back to the tab: read at once, not up to a poll later (a hidden tab reads nothing).
  const onShow = () => { if (!document.hidden && (!active || active())) void tick(); };
  const onResume = () => { if (!document.hidden && active?.() && (dirty || Date.now() - lastRunAt >= ms)) void tick(); };
  const onMutate = () => { if (active && !active()) dirty = true; };
  document.addEventListener('visibilitychange', onShow);
  if (active) {
    window.addEventListener('rag:tab-resume', onResume);
    window.addEventListener('rag:refresh-shell', onMutate);
    window.addEventListener('rag:data-changed', onMutate);
  }
  tick();
  return () => {
    stopped = true; clearTimeout(timer);
    document.removeEventListener('visibilitychange', onShow);
    if (active) {
      window.removeEventListener('rag:tab-resume', onResume);
      window.removeEventListener('rag:refresh-shell', onMutate);
      window.removeEventListener('rag:data-changed', onMutate);
    }
  };
}

/**
 * Status words the user approved, with their hover explanations. None says who opened or works in a window
 * (the user 2026-12-07: "i dont want to distinguish thing that agents did and things that were done by a human anywhere").
 */
export const STATUS = {
  inUse: { word: 'In use', state: 'inUse', tip: 'Something is running in this window right now' },
  idle: { word: 'Idle', tip: 'Open, nobody is using it' },
  closesIn: (min) => ({ word: `Closes in ${min} min`, state: 'closesIn', tip: `Unused playtest copy · closes by itself in ${min} min` }),
  signedOut: { word: 'Signed out', tip: 'Studio on this machine is signed out: launches wait until someone signs in' },
  unreachable: (since) => ({ word: `Not connected · ${since}`, tip: 'The gateway can’t reach this machine and keeps trying' }),
  pairAgain: (reason, since = null) => ({
    word: 'Pair again',
    tip: reason === 'pairingRejected'
      ? `This machine’s pairing token was refused${since ? ` (${agoWords(since)})` : ''} — pair it again with a code`
      : 'This machine is not paired anymore — pair it again with a code',
  }),
};

/** Sidebar icons: the same Lucide set and weight as the v2 dashboard (24-unit grid, stroke 2, drawn at 16 px), which the user asked for. Lucide is ISC-licensed. */
const NAV_ICONS = {
  devices: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  projects: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  uploads: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  keys: '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>',
  activity: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  connect: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
};

/** @type {Map<string, SVGElement>} */
const navIconTemplates = new Map();

/** @param {keyof typeof NAV_ICONS} name */
export function navIcon(name) {
  const key = Object.hasOwn(NAV_ICONS, name) ? name : 'devices';
  let tpl = navIconTemplates.get(key);
  if (!tpl) {
    tpl = svg('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    tpl.innerHTML = NAV_ICONS[key];
    navIconTemplates.set(key, tpl);
  }
  return /** @type {SVGElement} */ (tpl.cloneNode(true));
}

/** The route a blenderOffer's button posts to. @param {string} machine @param {{does: 'install'|'remove'}} offer */
export const blenderPost = (machine, offer) => `/machines/${encodeURIComponent(machine)}/blender/${offer.does === 'remove' ? 'remove-old' : 'install'}`;
/** What it says when that did not start. @param {{does: 'install'|'remove'}} offer */
export const blenderFailed = (offer) => (offer.does === 'remove' ? 'Could not remove them.' : 'Could not install Blender.');

const INSTALL_STEPS = { looking: 'Starting', downloading: 'Downloading', unpacking: 'Unpacking', settingUp: 'Setting up', removing: 'Removing' };
/**
 * What the Blender button says of a machine (/api/devices-map's machine.blender): how an install or a removal goes, what is
 * missing there with the button that puts it there, or, once the newest is in, the old versions that can go. Null when
 * nothing is to be done, or its app can't do it. does: which of the two the button starts (blenderPost).
 * @param {*} blender @returns {{text: string, button: 'Install'|'Update'|'Remove old versions'|null, does: 'install'|'remove', error: string|null}|null}
 */
export function blenderOffer(blender) {
  const { versions, mcp, newest, canInstall, canRemove, install } = blender ?? {};
  const does = 'install';
  if (install?.state === 'running') return { text: `${INSTALL_STEPS[install.step] ?? 'Installing'}${install.percent === null || install.percent === undefined ? '…' : ` ${install.percent}%`}`, button: null, does, error: null };
  if (!Array.isArray(versions)) return null;
  const error = install?.state === 'failed' ? install.error : null;
  const older = (/** @type {string} */ a, /** @type {string|undefined} */ b) => Boolean(b) && a.localeCompare(/** @type {string} */ (b), 'en', { numeric: true }) < 0;
  if (canInstall) {
    if (!versions.length) return { text: 'Not installed', button: 'Install', does, error };
    if (older(versions[0], newest?.blender)) return { text: `${newest.blender} is out`, button: 'Update', does, error };
    if (!mcp) return { text: 'No MCP add-on', button: 'Install', does, error };
    if (older(mcp, newest?.mcp)) return { text: `MCP add-on ${newest.mcp} is out`, button: 'Update', does, error };
  }
  if (!canRemove) return null;
  const old = [...new Set(versions.slice(1))].filter((v) => v !== versions[0]);
  return { text: `${old.join(', ')} ${old.length === 1 ? 'is' : 'are'} old`, button: 'Remove old versions', does: 'remove', error };
}
