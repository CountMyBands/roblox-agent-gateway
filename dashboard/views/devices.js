// Devices: every machine the gateway reaches, and what is open on each.
// Map: a pan/zoom canvas with the gateway on top, a curved link to each
// machine, and one column per machine grouped by project (Rojo project →
// the place's Studio → its test copies). List: the same data as a plain,
// accessible list. Click a machine for what it is, how it connects and
// what's open, and (the hub only) "Host a Rojo project here" where it may
// host (hostRojo.js); click a Rojo project, on whichever machine hosts it, to
// choose which window it syncs into; click a Studio window or test copy for its
// basics (uptime, place, state).
// On a phone the map is a plain list of the same machines (devicesPhone.js).
// Data: GET /api/devices-map every 3 s (paused while the page is hidden).
import { h, render, icon, rojoMark, poll, svg, ago, localTime, describeError, humanError, showToast, notifyShell, machineName, machineIconName, routeName, routeFailLine, ROUTE_WORDS, panelHead, listSig, STATE_ICONS, STATUS, syncDownLoud, syncDownStatus, levelIcon, problemIcon, problemOf, problemWord, problemTitle, problemTodo, PROBLEMS, LEVEL_RANK, panelRoute, agoWords, modeChoices, MODES, blenderFailed, blenderOffer, blenderPost } from '../ui.js';
import { get, getShared, peekShared, post, isHub, can, deviceMayChange } from '../api.js';
import { projectPanel } from './projectPanel.js';
import { PHONE_QUERY, phoneCard, phoneMachine, phoneOrder } from './devicesPhone.js';
import { RAW_TARGET_ID, PLACE_ID_SUFFIX, AGENT_COPY_NAME, NO_GAME_NAME, gameNameFrom, copyGame, copyTitle, readableStudioName, isReferenceCopy, referenceName, studioName } from '../names.js';
export { copyGame, copyTitle, readableStudioName, isReferenceCopy, referenceName, studioName };

const POLL_MS = 3000;
const ZOOM_MIN = 0.35;
const ZOOM_MAX = 1.6;
const PANEL_W = 408; // 384px floating overlay + 24px clearance

// ------------------------------------------------------------ the model (pure: tested in test/dashboard-devices.test.mjs)

/** @param {number} n @param {string} one @param {string} [many] */
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The machine panel's Mode rows, by the settings they write, named as the Settings page names them. */
export const PLAYTEST_RULES = /** @type {Record<string, string>} */ ({ 'machines.mode': 'Mode', 'studio.launch.agentsMayOpen': 'Agents may open places here', 'testCopies.maxPerMachine': 'Test copies at once', 'studio.launch.placesAgentsCantOpen': "Places agents can't open", 'blender.allowed': 'Can open Blender' });
export { MODES };
/**
 * Which of a Mode's rows the machine panel shows under its control: Test copies at once where agents playtest
 * (Playtest, Both) or open Blender (a job takes test slots); the rest in every Mode but Off. Places agents can't open
 * shows only while agents may open places there (playtestSection).
 * @param {string|null|undefined} mode @param {boolean} [blender] whether agents may open Blender there
 * @returns {{copies: boolean, places: boolean, blender: boolean}}
 */
export function modeRows(mode, blender = false) {
  const o = MODES.find((x) => x.value === mode);
  const on = Boolean(o?.playtests || o?.studios);
  return { copies: Boolean(o?.playtests) || (on && blender), places: Boolean(o?.studios), blender: on };
}
/**
 * What is said beside Can open Blender, on or off: which versions the machine has, or that it has none. Nothing
 * while it has not said (its app is away, or older than this).
 * @param {{allowed?: boolean, versions?: string[]|null}|null|undefined} blender a machine's (/api/devices-map)
 */
export function blenderSays(blender) {
  if (!Array.isArray(blender?.versions)) return '';
  return blender.versions.length ? blender.versions.join(', ') : 'Not installed';
}
/**
 * A Blender job's row in the Tasks box: what it is for, then the Blender it runs in and the slots it takes.
 * @param {*} c the API's testCopies row with state 'blender' @param {number} [now]
 */
export function blenderRow(c, now = Date.now()) {
  const b = c.blender ?? {};
  return {
    kind: 'copy', blender: true, id: copyId(c), target: null, copy: c, name: c.purpose || 'Blender job', game: null, status: windowStatus(undefined, { copy: c, now }), syncDown: null, sessions: [], studio: null, reference: false, nested: false, solo: false,
    // One in a person's own Blender takes no slots.
    from: [b.version ? `Blender ${b.version}` : 'Blender', Number(c.slots) ? plural(Number(c.slots), 'slot') : null].filter(Boolean).join(' · '), fromWhere: null,
  };
}
/** The id a Blender no job started is selected by. @param {string} machine @param {{id: string}} b */
const openBlenderId = (machine, b) => `blender:${machine}:${b.id}`;
/** Whether a Blender no job started is still open, by its row's id. @param {*} map the devices map @param {string} id */
export const blenderIsOpen = (map, id) => (map?.machines ?? []).some((/** @type {*} */ m) => (m.blender?.open ?? []).some((/** @type {*} */ b) => openBlenderId(m.id, b) === id));
/**
 * A Blender open on a machine that no job started: its file, then its version.
 * @param {string} machine @param {{id: string, version: string|null, blend: string|null, background: boolean, startedAt: string|null}} b
 */
export function openBlenderRow(machine, b) {
  return {
    kind: 'copy', blender: true, openThere: b, machine, id: openBlenderId(machine, b), target: null, copy: null, name: b.blend ?? 'Blender', game: null, status: { ...STATUS.idle, tip: 'Open on that machine', tone: 'idle' }, syncDown: null, sessions: [], studio: null, reference: false, nested: false, solo: false,
    from: b.blend ? `Blender${b.version ? ` ${b.version}` : ''}` : b.version ?? '', fromWhere: null,
  };
}
/**
 * A typed place id as the list keeps it: the digits alone, also from a pasted roblox.com/games/<id> link (as the
 * Settings page reads it, placeIdOf there).
 * @param {string} text @returns {string}
 */
export function panelPlaceId(text) {
  const t = String(text).trim();
  const link = /\/games\/(\d+)/.exec(t);
  return link ? link[1] : t;
}


/**
 * How a machine is reached, the map line's label and its panel's fact: only the route, "This PC", "LAN", "Tailscale"
 * or an address added by hand (the user 2026-12-09: every machine is on the app link, so no "App"/"SSH" word). The
 * route is the one the link says it is on (reach.routes, state 'inUse'), else the one its app last dialled
 * (reach.via); '' when the link says neither, never a guess. Never the port (the user 2026-12-07).
 * @param {{kind: string, via?: string, routes?: {id: string, kind: string, state?: string}[]}} reach
 */
export function linkText(reach) {
  if (reach?.kind === 'thisPC' || !reach?.kind) return 'This PC';
  const used = (reach.routes ?? []).find((r) => r?.state === 'inUse');
  if (used) return routeName(used);
  return ROUTE_WORDS[/** @type {'lan'|'tailscale'} */ (reach.via ?? '')] ?? '';
}

/** Minutes until a copy closes by itself, at least 1. @param {string|null|undefined} closesAt @param {number} now */
export function minutesLeft(closesAt, now) {
  const t = Date.parse(String(closesAt ?? ''));
  return Number.isFinite(t) ? Math.max(1, Math.ceil((t - now) / 60000)) : null;
}

/**
 * A multiplayer test's windows in one line for the panel of the copy or Studio it runs from ("Server, Client 1,
 * Client 2"), with their PIDs in the tip. The map draws them as rows (testTree).
 * @param {*[]|null|undefined} sessions @returns {null|{tip: string, summary: string}}
 */
export function playSessionNote(sessions) {
  if (!Array.isArray(sessions) || !sessions.length) return null;
  const clients = sessions.filter((s) => s.role === 'client');
  const servers = sessions.filter((s) => s.role === 'server');
  const labelOf = (/** @type {*} */ s) => (s.role === 'server' ? 'Server' : s.role === 'client' ? (s.playerNumber ? `Client ${s.playerNumber}` : 'Client') : 'Playtest');
  const ordered = [
    ...servers,
    ...[...clients].sort((a, b) => (a.playerNumber ?? 999) - (b.playerNumber ?? 999)),
    ...sessions.filter((s) => s.role !== 'server' && s.role !== 'client'),
  ];
  const summary = ordered.map(labelOf).join(', ');
  const tip = `Playtest windows: ${ordered.map((s) => `${labelOf(s)}${s.pid ? ` (pid ${s.pid})` : ''}`).join(', ')}`;
  return { tip, summary };
}

/**
 * A multiplayer test's rows: its clients, right under the row it runs from. The server has no row of its own (the user
 * 2026-12-26: "remove the server", "just make it come under the test slot row"): the copy's row stands for it, so a copy
 * and its rows are the slots the test takes. A client whose window is open shows the play mark; one the test still
 * keeps a slot for is "Reserved". A click on any opens the panel of the copy or Studio the test runs from (opens):
 * these windows close with their test.
 * @param {{kind: string, id: string, reference?: boolean}} parent @param {*[]} sessions its playSessions @param {number} [clients] how many the test has, when more than are open
 * @returns {*[]}
 */
export function testTree(parent, sessions, clients = 0) {
  const open = sessions.filter((s) => s.role !== 'server');
  const total = Math.max(open.length, clients);
  // Each keeps its own number; one not known yet takes the first number free.
  const live = new Set(open.map((s) => s.playerNumber).filter(Boolean));
  for (let n = 1, left = open.length - live.size; left > 0; n++) if (!live.has(n)) { live.add(n); left -= 1; }
  const numbers = new Set(live);
  for (let n = 1; numbers.size < total; n++) numbers.add(n);
  const row = (/** @type {number} */ n, /** @type {boolean} */ playing) => ({
    kind: parent.kind, reference: Boolean(parent.reference), id: `${parent.id}/client${n}`, opens: parent.id, branch: true, name: `Client ${n}`, target: null, copy: null, from: null, syncDown: null,
    status: playing ? { word: 'In Play', tip: 'Playing in this test', tone: 'idle' } : { word: 'Reserved', state: 'reserved', tip: 'This test keeps a slot for it', tone: 'idle' },
    studio: playing ? { playMode: 'Play' } : null,
  });
  return [...numbers].sort((a, b) => a - b).map((n) => row(n, live.has(n)));
}

/**
 * The status word, its tooltip and its tone for one window.
 * tone: 'use' (in use now), 'crit' (broken), 'idle', 'plain'. Never who opened it or who works in it (the user 2026-12-07).
 * @param {*} studio a /devices-map studios row (or undefined) @param {{copy?: *, holds?: boolean, now: number}} o
 * key: its problem (ui.js PROBLEMS) when it has one.
 * @returns {{word: string, tip: string, tone: 'use'|'crit'|'idle'|'plain', key?: string, flag?: string}}
 */
export function windowStatus(studio, { copy = null, now }) {
  const notAnswering = studio && (studio.status === 'quarantined' || studio.status === 'unresponsive');
  // A test copy that stops answering is the gateway's to close, not the user's (HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET): grey.
  if (notAnswering && (copy || studio.testCopy || studio.kind === 'testCopy')) return { word: 'Not answering', key: 'copyNotAnswering', tip: 'This copy stopped answering. The gateway closes it if it stays that way.', tone: 'idle' };
  if (notAnswering) return { word: 'Not answering', key: 'notAnswering', tip: 'This Studio stopped answering: the gateway holds calls to it for now', tone: 'crit' };
  // health (Devices-health back end): the worst of MCP disconnected / old plugin, one plain sentence.
  if (studio?.health?.reason) {
    const word = problemWord(studio.health.reason);
    return { word, key: studio.health.reason, flag: word, tip: studio.health.text || word, tone: 'crit' };
  }
  // An old plugin, refused (pluginProblem) or waiting for a restart to finish an update (pluginRestart: a window the
  // gateway doesn't restart itself, e.g. one holding a Rojo sync): one tag, "Old plugin" (the user 2026-12-06: "use the old
  // plugin one only"); the panel's Restart is the fix.
  if (pluginStopped(studio)) return { word: 'Plugin stopped', key: 'pluginNotLoaded', flag: 'Plugin stopped', tip: studio.pluginProblem?.text || 'Restart this window', tone: 'crit' };
  if (studio?.pluginProblem || studio?.pluginRestart) {
    return {
      word: 'Old plugin',
      key: 'pluginOld',
      flag: 'Old plugin',
      tip: studio.pluginProblem?.text || 'This window runs an old plugin. Restart it to sync.',
      tone: 'crit',
    };
  }
  if (studio?.inUse) return { ...STATUS.inUse, tone: 'use' };
  if (copy) {
    // A copy picked a machine and takes room there, but has no window yet (being made, or a run's copy waiting its turn to open).
    if (copy.state === 'starting') return { word: 'Starting', state: 'starting', tip: 'This playtest copy takes room here and is getting ready', tone: 'idle' };
    // Room a multiplayer test keeps for its server and players while its copy runs (the API's held rows).
    // A Blender job (run_blender): its files on their way there, then Blender working.
    if (copy.state === 'blender') return copy.blender?.state === 'running' ? { ...STATUS.inUse, tone: 'use' } : { word: 'Starting', state: 'starting', tip: 'Its files are on their way there', tone: 'idle' };
    if (copy.state === 'players') return { word: 'Reserved', state: 'reserved', tip: "Kept for this copy's multiplayer test: its server and players", tone: 'idle' };
    if (copy.state === 'built') return { word: 'Not opened', state: 'notOpened', tip: 'The copy is made but not opened yet', tone: 'idle' };
    const min = minutesLeft(copy.closesAt, now);
    return min !== null ? { ...STATUS.closesIn(min), tone: 'idle' } : { ...STATUS.idle, tone: 'idle' };
  }
  return { ...STATUS.idle, tone: 'idle' };
}

/**
 * A machine card with nothing on it: why. Its link is down ("Can't see its Studios"), its Studios weren't listed yet
 * since the link came up (windowsListed false, HEALTH_MAP_WINDOWS_NEED_LINK: right after a deploy or reconnect), or none is open.
 * @param {*} m a /api/devices-map machine @param {{offline?: boolean}} st
 */
export function emptyCardText(m, st) {
  if (st?.offline) return "Can't see its Studios";
  if (m?.windowsListed === false) return 'Looking for Studios…';
  return 'No Studio open';
}

/** True when /api/devices-map reports a broken or missing pairing for a code-paired machine. @param {string|null|undefined} reason */
export function isPairingReason(reason) {
  return reason === 'pairingRejected' || reason === 'pairingMissing';
}

/**
 * A window's grey note in its panel, or null (HEALTH_STATUS_RELAY_INLINE_IS_NOTE): its copies go the slower inline way,
 * which still works, so no colour, no count and no button; the gateway's sentence says the setting that makes them fast.
 * @param {*} s a /devices-map studios row @returns {string|null}
 */
export function windowNoteLine(s) {
  if (s?.note?.key !== 'relaySlow') return null;
  return ['Copies are slower here.', s.note.text].filter(Boolean).join(' ');
}

/** Studio MCP off: the panel's one line (the Turn on MCP button sits beside it; the gateway's sentence is list_devices'). */
export const MCP_OFF_LINE = 'Agents can’t use Studio there until it’s on.';
/**
 * A machine's side-panel issues, worst first, each one plain line and its fix: the gateway's own list
 * (/devices-map machines[].problems, from deviceHealth, its alerts and sign-in; the 2026-12-08 audit: the dashboard
 * merged health and alerts a third time). fix: 'updateApp' | 'recheckSignIn' | 'turnOnMcp' | 'activity' | null.
 * @param {*} m a machines row @returns {{key: string, title: string, line: string, fix: string|null, since: string|null}[]}
 */
export function machineIssues(m) {
  // A machine that is down already has its one "Not connected" / "Pair again" block, and what it said before the link
  // dropped is stale (the user 2026-12-07, edu): only an app that needs updating still says so (QA 2026-12-06, the iMac).
  const down = m && m.enabled !== false && m.state && m.state !== 'connected';
  return (Array.isArray(m?.problems) ? m.problems : [])
    // Its load is newer than the list of problems: no longer overloaded, it goes now.
    .filter((/** @type {*} */ p) => p?.key && !(down && p.key !== 'appTooOld') && !(p.key === 'overloaded' && m.load && !m.load.overloaded))
    .map((/** @type {*} */ p) => {
      // Studio MCP off: one short line here (its button beside it); the gateway's sentence and cause are list_devices'.
      const short = p.key === 'mcpOff' ? MCP_OFF_LINE : null;
      return { key: p.key, title: problemTitle(p.key), line: short || p.text || '', fix: p.fix ?? null, since: p.since ?? null };
    });
}

/**
 * The levels everything on Devices is in (the user 2026-12-07: "why do we have so many i feel many of them overlap"; "for
 * signed out thats a critical error so it should be red"): fine (plain), fixing (grey: the gateway is on it), needs
 * (amber: it still works, but the user acts), critical (red: it stops the machine or window working), offline (grey, dimmed).
 * Each problem has its own icon (ui.js PROBLEMS, by key).
 * @typedef {'fine'|'fixing'|'needs'|'critical'|'offline'} Level
 * @typedef {{key: string, level: Level, line: string, button: string|null, since: string|null}} Problem
 */

/**
 * Everything wrong with a machine, worst first, one short line and at most one button each. A machine that is down
 * has only that (what it said before is stale), except an app too old to connect. Its first one sets the level.
 * button: 'updateApp' | 'pair' | 'recheckSignIn' | 'turnOnMcp' | 'activity' | null.
 * @param {*} m a /api/devices-map machine @param {number} [now] @returns {Problem[]}
 */
export function machineProblems(m, now = Date.now()) {
  if (!m || m.enabled === false) return [];
  /** @type {Problem[]} */
  const out = [];
  if (m.state && m.state !== 'connected') {
    const relay = machineIssues(m).find((it) => it.key === 'appTooOld');
    if (relay) return [{ key: 'appTooOld', level: problemOf('appTooOld').level, line: problemTodo('appTooOld'), button: 'updateApp', since: relay.since }];
    if (isPairingReason(m.reason)) return [{ key: 'pair', level: problemOf('pair').level, line: problemTodo('pair'), button: 'pair', since: m.reasonSince ?? null }];
    if (m.state === 'connecting' && !m.downSince) return [{ key: 'connecting', level: problemOf('connecting').level, line: 'Connecting', button: null, since: null }];
    void now;
    return [{ key: 'offline', level: problemOf('offline').level, line: 'Offline', button: null, since: m.downSince ?? null }];
  }
  for (const it of machineIssues(m)) {
    out.push({ key: it.key, level: problemOf(it.key).level, line: it.key === 'overloaded' && m.load?.overloaded ? `Overloaded: ${m.load.overloaded.what}` : problemTodo(it.key) ?? it.title, button: it.fix, since: it.since });
  }
  // machines.staleLinkRestart: Studio updated under its link, which restarts by itself once its runs end.
  if (m.linkRefresh) out.push({ key: 'linkRefresh', level: problemOf('linkRefresh').level, line: m.linkRefresh.card || 'Restarts after runs', button: null, since: m.linkRefresh.since ?? null });
  // DEVICES_UPDATES_WAIT_FOR_TESTS: its app updates by itself once nothing is tested there.
  if (m.appUpdate) out.push({ key: 'appUpdate', level: problemOf('appUpdate').level, line: m.appUpdate.card || 'Updates after playtests', button: null, since: m.appUpdate.since ?? null });
  // A sleeping display is never shown (the user 2026-12-07: "remove the display sleep warning"): test copies quietly go
  // to other machines meanwhile (MACHINES_DISPLAY_ASLEEP_SKIPS), and the machine looks normal.
  // Worst first (red, then amber, then grey), so the first one sets the card's level and icon.
  return out.map((p, i) => ({ p, i })).sort((a, b) => (LEVEL_RANK[b.p.level] - LEVEL_RANK[a.p.level]) || a.i - b.i).map((x) => x.p);
}

/**
 * The machine's state for its header: an error (red border + dot + word) or a calm subtitle.
 * @param {*} m a machines row @param {{studios: number, copies: number, rojo: number, hub: boolean, now: number}} counts
 * level and problems (machineProblems): what the map's icon and stroke show and the side panel's banner says.
 * @returns {{error: null|{word: string, tip: string}, sub: string, offline: boolean, pairAgain?: boolean, alerts?: *[], level: Level, problems: Problem[]}}
 */
export function machineState(m, counts) {
  const problems = machineProblems(m, counts.now);
  const level = /** @type {Level} */ (m.enabled === false ? 'offline' : problems[0]?.level ?? 'fine');
  return { ...machineStateWords(m, counts), level, problems };
}

/** @param {*} m @param {{studios: number, copies: number, rojo: number, hub: boolean, now: number}} counts */
function machineStateWords(m, { studios, copies, rojo, hub, now }) {
  void now; void rojo;
  if (!m.enabled) return { error: null, sub: 'Off', offline: true };
  if (m.state !== 'connected') {
    // The hub refused its app for another protocol version: say so instead of "Unreachable".
    const relay = machineIssues(m).find((it) => it.key === 'appTooOld');
    if (relay) return { error: { word: 'Update app', tip: relay.line || 'Update the app on this machine' }, sub: '', offline: true };
    if (isPairingReason(m.reason)) {
      const since = m.reasonSince ? ago(m.reasonSince) : null;
      return { error: STATUS.pairAgain(m.reason, since), sub: '', offline: true, pairAgain: true };
    }
    if (m.state === 'connecting' && !m.downSince) return { error: null, sub: 'Connecting…', offline: true };
    const since = m.downSince ? ago(m.downSince) : 'now';
    return { error: { ...STATUS.unreachable(since), ...(m.downReason ? { tip: `${m.downReason} · retrying` } : {}) }, sub: '', offline: true };
  }
  const alerts = Array.isArray(m.alerts) ? m.alerts.filter(Boolean) : [];
  const issues = machineIssues(m);
  if (issues[0]?.key === 'signedOut') return { error: STATUS.signedOut, sub: '', offline: false };
  if (issues.length) {
    const word = problemWord(issues[0].key);
    return { error: { word: `${word}${issues.length > 1 ? ` +${issues.length - 1}` : ''}`, tip: issues[0].line || word }, sub: '', offline: false, alerts };
  }
  // Fine: the card's own lists say what is open, so no counts here; the Tasks box says "N of max" itself.
  void studios; void copies;
  // machines.staleLinkRestart: Studio updated under the link, which restarts by itself; nothing is waiting on the user.
  if (m.linkRefresh) return { error: null, sub: m.linkRefresh.card || 'Restarts after runs', offline: false };
  // DEVICES_UPDATES_WAIT_FOR_TESTS: the same, for its app's update.
  if (m.appUpdate) return { error: null, sub: m.appUpdate.card || 'Updates after playtests', offline: false };
  // One route of its list failing while another carries the link: a grey line only (the user 2026-12-12 "1. A").
  const routeLine = routeFailLine(m.reach);
  if (routeLine) return { error: null, sub: routeLine, offline: false };
  // SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO: the last Studio there closed on its login dialog; nothing is waiting on the user.
  // SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO with no Studio open: nothing to do, so the card stays plain (its panel lists it as a fact).
  if (m.signIn === 'notSignedIn') return { error: null, sub: '', offline: false };
  return { error: null, sub: '', offline: false };
}

/**
 * Stable unique row ID for a test copy: its Studio window target when open,
 * else its machine + file (the gateway's copy registry key), falling back to
 * openedAt / purpose / index so unlinked copies never collide on "".
 * @param {*} c @param {string} [machine] @param {number} [idx]
 */
export function copyId(c, machine = '', idx = 0) {
  if (c?.target) return String(c.target);
  // A row for room a run holds (the API's held rows): its own id, never its copy's.
  if (c?.heldId) return `held:${c.heldId}`;
  const m = c?.machine || machine || '';
  if (c?.file) return `copy:${m}:${c.file}`;
  if (c?.openedAt) return `copy:${m}:${c.openedAt}:${c.purpose ?? ''}`;
  return `copy:${m}:${c?.purpose ?? ''}:${idx}`;
}

/**
 * Which part of its run a copy is, when one run_playtest run spread over several copies (the API's runPart): "Part 1 of
 * 2", on its row's second line and its panel, so copies with one title on two machines read as one run (the user
 * 2026-12-08: "why is this duped"). null for a copy alone in its run, or not a run's.
 * @param {*} c @returns {string|null}
 */
export const runPartText = (c) => (c?.runPart && c.runPart.of > 1 ? `Part ${c.runPart.index} of ${c.runPart.of}` : null);

/** Find a test copy in map.testCopies by either its Studio target or its synthetic copyId. */
function findCopy(map, id) {
  if (!id) return null;
  const list = map?.testCopies ?? [];
  const refs = map?.referenceCopies ?? [];
  return list.find((/** @type {*} */ c) => c.target && c.target === id)
    ?? list.find((/** @type {*} */ c, i) => copyId(c, c.machine, i) === id)
    ?? refs.find((/** @type {*} */ c) => (c.target && c.target === id) || refCopyId(c) === id)
    ?? null;
}

/** A reference copy's row id while it has no window yet. @param {*} c */
function refCopyId(c) {
  return `ref:${c?.target || c?.file || c?.reference || ''}`;
}

/**
 * Turns /api/devices-map into what the map and the list draw: one column per
 * machine (hub first), each with project groups of rows in drawing order, and
 * the Rojo syncs (folder row → its one holding window).
 * @param {*} map the /api/devices-map answer @param {number} [now]
 */
/** How long a freshly picked sync reads "Connecting" before an unconfirmed one reads "Not syncing" (syncLink). */
export const SYNC_CONNECT_GRACE_MS = 20000;

/**
 * Is a project's sync really live (the user 2026-12-06: "Syncing" only while a window is connected)? From its map entry:
 * 'connected' when the holder's plugin confirmed it lately (syncing.connected, 13ee61e; a gateway without the field is
 * trusted), 'connecting' for a lease picked under SYNC_CONNECT_GRACE_MS ago, 'unconfirmed' after that, 'gone' when
 * the holder's window is gone; null with no lease.
 * @param {*} r a /api/devices-map rojo entry @param {number} [now] @returns {'connected'|'connecting'|'unconfirmed'|'gone'|null}
 */
export function syncLink(r, now = Date.now()) {
  const lease = r?.syncing ?? r?.holder ?? null;
  if (!lease) return null;
  if (r.syncing?.gone || (r.holder && r.holder.goneAt != null)) return 'gone';
  if (!r.syncing || r.syncing.connected !== false) return 'connected';
  const raw = r.syncing.since ?? r.holder?.since;
  const since = typeof raw === 'number' ? raw : Date.parse(raw ?? '');
  return Number.isFinite(since) && now - since < SYNC_CONNECT_GRACE_MS ? 'connecting' : 'unconfirmed';
}

export function buildModel(map, now = Date.now()) {
  const studios = new Map((map.studios ?? []).map((s) => [s.id, s]));
  const rojo = map.rojo ?? [];
  const syncDownByStudio = new Map();
  for (const r of rojo) {
    if (r.syncDown?.studioId) syncDownByStudio.set(r.syncDown.studioId, { ...r.syncDown, project: r.project, projectName: r.name || r.project });
  }
  const holderOf = (/** @type {*} */ r) => r.syncing?.target_studio_id ?? r.holder?.studioId ?? r.holder?.target_studio_id ?? null;
  /** A project key's name: a window's place, else a Rojo project's name. @param {string|null} key */
  const nameOf = (key) => {
    if (key === null) return 'Other windows';
    // Not a test copy's own window: Studio names an unpublished copy after its file ("jungle-base-….v3.rbxl").
    for (const s of studios.values()) if (s.project === key && s.place?.name && s.kind !== 'testCopy') return s.place.name;
    const r = rojo.find((x) => x.project === key || (x.placeIds ?? []).map(String).includes(key));
    // "Place <id>" only when all we have is a number; a key that is already a name (a copy's project "Chrono Game") is the name.
    return r?.name ?? (/^\d+$/.test(String(key)) ? `Place ${key}` : String(key));
  };
  const labelOf = (/** @type {string} */ id) => machineName((map.machines ?? []).find((m) => m.id === id)?.label, id);

  const machines = [...(map.machines ?? [])].sort((a, b) => Number(b.id === map.hub) - Number(a.id === map.hub));
  const columns = machines.map((m) => {
    const hub = m.id === map.hub;
    /** @type {{key: string|null, name: string, rows: *[], active: boolean}[]} */
    const groups = (m.projects ?? []).map((p) => ({ key: p.key, name: p.name || nameOf(p.key), source: p, rows: [], active: false }));
    const groupFor = (/** @type {string|null} */ key, /** @type {string} */ name) => {
      let g = groups.find((x) => x.key === key);
      if (!g) { g = { key, name, source: { studios: [], testCopies: [] }, rows: [], active: false }; groups.push(g); }
      return g;
    };
    // A project whose folder is gone is left off the map (nothing to sync), unless a window still holds it.
    const hosted = rojo.filter((r) => r.host === m.id && !(r.missing && !holderOf(r)));
    /** @type {Map<*, *>} rojo entry → its group */
    const rojoGroup = new Map();
    for (const r of hosted) {
      const keys = [...(r.placeIds ?? []).map(String), r.project];
      const g = groups.find((x) => keys.includes(String(x.key))) ?? groupFor(r.project, r.name);
      rojoGroup.set(r, g);
    }
    // Belt-and-suspenders: play-session children linked to a copy or Studio on this
    // machine fold into their parent row and never appear under Studio windows.
    /** @type {Set<string>} */
    const folded = new Set();
    /** @type {Map<string, *[]>} */
    const extraSessions = new Map();
    const copyTargets = new Set((map.testCopies ?? []).map((/** @type {*} */ c) => c.target).filter(Boolean));
    for (const s of studios.values()) {
      if (s.machine !== m.id) continue;
      const parentId = s.playSession?.parentTestCopy || s.playSession?.parentStudioId || null;
      if (!s.playSession || !parentId || (!studios.has(parentId) && !copyTargets.has(parentId))) continue;
      folded.add(s.id);
      if (!extraSessions.has(parentId)) extraSessions.set(parentId, []);
      extraSessions.get(parentId)?.push({ id: s.id, role: s.playSession.role, playerNumber: s.playSession.playerNumber ?? null, name: s.name, pid: s.pid ?? null, status: s.status, inUse: s.inUse });
    }
    const sessionsFor = (/** @type {string} */ id, /** @type {*} */ c, /** @type {*} */ s) => {
      const base = c?.playSessions ?? s?.playSessions ?? [];
      if (base.length) return base;
      return extraSessions.get(id) ?? [];
    };
    let studioCount = 0;
    let copyCount = 0;
    let realCopies = 0;
    /** @type {*[]} the slots multiplayer tests take (the API's "players" rows) */
    const heldTests = [];
    /** @type {*[]} reference copies: Studio windows, not Tasks */
    const refRows = [];
    const allMapCopies = map.testCopies ?? [];
    const claimedCopies = new Set();
    const usedCopyIds = new Set();
    const claimFullCopy = (/** @type {*} */ entry, /** @type {string|null} */ groupKey) => {
      const pick = (/** @type {(x: *) => boolean} */ pred) => {
        const idx = allMapCopies.findIndex((x, i) => !claimedCopies.has(i) && pred(x));
        if (idx >= 0) { claimedCopies.add(idx); return allMapCopies[idx]; }
        return null;
      };
      if (entry.target) return pick((x) => x.target === entry.target);
      // A copy with no window yet: match strictly by file, or by purpose + project
      // (never across games or files, and no "any targetless copy" fallback).
      if (entry.file) return pick((x) => x.machine === m.id && x.file === entry.file);
      const key = entry.placeId ?? entry.project ?? groupKey ?? null;
      if (key === null && !entry.purpose) return null;
      const sameProject = (/** @type {*} */ x) => {
        if (entry.placeId != null && String(x.placeId ?? '') !== String(entry.placeId)) return false;
        if (entry.project != null && String(x.project ?? '') !== String(entry.project)) return false;
        if (key !== null && String(x.placeId ?? '') !== String(key) && String(x.project ?? '') !== String(key)) return false;
        return true;
      };
      return pick((x) => x.machine === m.id && !x.target && sameProject(x) && x.purpose === entry.purpose && x.state === entry.state)
        ?? pick((x) => x.machine === m.id && !x.target && sameProject(x) && x.purpose === entry.purpose);
    };
    // A copy still starting has no window id in its record yet, though its Studio may already be listed (named after
    // its file): that window is the copy, shown under Tasks with its purpose, never as a bare "Test copy" window
    // (edu 2026-12-07).
    /** @type {Map<string, string>} copy file (its plain name) -> the starting copy's Studio window on this machine */
    const startingWindows = new Map();
    /** A place file's plain name: no folder, no .rbxl(x), lower case. @param {*} v */
    const plain = (v) => String(v ?? '').split(/[\\/]/).pop()?.toLowerCase().replace(/\.rbxlx?$/, '') ?? '';
    {
      const listed = new Set(allMapCopies.map((/** @type {*} */ x) => x.target).filter(Boolean));
      for (const c of allMapCopies) {
        if (c?.machine !== m.id || c.target || !c.file) continue;
        const want = plain(c.file);
        for (const st of studios.values()) {
          if (st.machine !== m.id || listed.has(st.id) || [...startingWindows.values()].includes(st.id)) continue;
          if (plain(st.name) === want || plain(st.place?.name) === want) { startingWindows.set(want, st.id); break; }
        }
      }
    }
    const startingWindowOf = (/** @type {*} */ c) => (c?.file ? startingWindows.get(plain(c.file)) ?? null : null);
    const startingIds = new Set(startingWindows.values());
    const testCopies = { key: '__copies', name: 'Tasks', source: { studios: [], testCopies: [] }, rows: /** @type {*[]} */ ([]), active: false };
    for (const g of groups) {
      const placed = new Set();
      const studioRow = (/** @type {string} */ id) => {
        const s = studios.get(id);
        const held = rojo.filter((r) => holderOf(r) === id);
        const holds = held.map((r) => r.project);
        const sd = syncDownByStudio.get(id) ?? null;
        const baseStatus = windowStatus(s, { now });
        // A dropped sync is quiet (grey Not syncing on an idle window); one a run needs is the project row's alone, not
        // its window's too (the user 2026-12-07: one cause shows once).
        const status = sd && baseStatus.tone === 'idle' && !syncDownLoud(sd) ? syncDownStatus(sd, sd.projectName) : baseStatus;
        placed.add(id);
        studioCount += 1;
        return { kind: 'studio', id, name: readableStudioName(s, id), status, holds, holdsNames: held.filter((r) => syncLink(r, now) === 'connected').map((r) => r.name || r.project), syncDown: sd, sessions: sessionsFor(id, null, s), studio: s ?? null, reference: s?.kind === 'reference' };
      };
      for (const r of hosted.filter((x) => rojoGroup.get(x) === g)) {
        const holder = holderOf(r);
        const running = r.state === 'running';
        const sd = r.syncDown ?? null;
        const status = r.state === 'error' ? { word: 'Failed', key: 'rojoFailed', tip: 'This Rojo server stopped with an error', tone: 'crit' }
          : sd ? syncDownStatus(sd, sd.label || sd.studioId)
            : !running ? { word: r.state === 'starting' ? 'Starting' : 'Stopped', state: r.state === 'starting' ? 'starting' : 'stopped', tip: r.state === 'starting' ? 'The Rojo server is starting' : 'The Rojo server is not running', tone: 'idle' }
              : holder && syncLink(r, now) === 'connecting' ? { word: 'Connecting', state: 'connecting', tip: 'Waiting for the window to confirm the sync', tone: 'idle' }
                : holder && syncLink(r, now) !== 'connected' ? { word: 'Not syncing', state: 'notSyncing', tip: 'The window is not confirming this sync', tone: 'idle' }
                  : holder ? { word: '', tip: '', tone: 'use' } : { ...STATUS.idle, tip: 'Serving, no window syncs it', tone: 'idle' };
        const holderMachine = holder ? labelOf(holder.slice(0, holder.indexOf(':'))) : null;
        const holderWindow = holder ? studioName({ target_studio_id: holder, name: r.syncing?.name }, studios.get(holder), map) : null;
        g.rows.push({ kind: 'rojo', id: r.project, name: r.name || r.project, port: r.port, state: r.state, status, holder, syncDown: sd, holderMachine, holderWindow, holderLabel: holder ? `${holderMachine} · ${holderWindow}` : null });
        if (holder || sd) g.active = true;
        // Its holder right below it, when the holder is in this group (a short straight sync wire).
        if (holder && (g.source.studios ?? []).includes(holder) && !folded.has(holder)) {
          g.rows.at(-1).inlineHolder = true;
          g.rows.push(studioRow(holder));
        }
      }
      const copies = (g.source.testCopies ?? []).map((/** @type {*} */ entry) => {
        // closesAt, file, machine, openedAt come with the full copy record in map.testCopies.
        const full = claimFullCopy(entry, g.key);
        const c = { ...(full ?? {}), ...entry };
        const target = c.target || startingWindowOf(c) || null;
        const s = target ? studios.get(target) : undefined;
        const sessions = target ? sessionsFor(target, c, s) : (c.playSessions ?? []);
        const studioForStatus = s && sessions.some((x) => x.inUse) && !s.inUse ? { ...s, inUse: true } : s;
        const sd = target ? (syncDownByStudio.get(target) ?? null) : null;
        const baseStatus = windowStatus(studioForStatus, { copy: c, now });
        const status = sd && baseStatus.tone === 'idle' && !syncDownLoud(sd) ? syncDownStatus(sd, sd.projectName) : baseStatus;
        let id = copyId(c, m.id, copyCount);
        if (usedCopyIds.has(id)) id = `${id}#${copyCount}`;
        usedCopyIds.add(id);
        copyCount += 1;
        if (target) placed.add(target);
        // Purpose on the first line, game on the second (99b7977's per-copy file/placeId/project name it even before its window shows).
        const game = copyGame(c, map, s);
        const purpose = typeof c.purpose === 'string' && c.purpose.trim() ? c.purpose.trim() : null;
        // Judged on the copy's own record (a grouped entry's placeId can be null); no record: a test copy.
        const reference = typeof entry.kind === 'string' ? entry.kind === 'reference' : full ? isReferenceCopy(full, map) : false;
        if (!reference && c.state !== 'players') realCopies += 1;
        const copyName = reference ? referenceName(c, s) : purpose ?? (AGENT_COPY_NAME.exec(String(s?.name ?? ''))?.[2]?.trim() || 'Test copy');
        return { kind: 'copy', id, target, copy: c, name: copyName, game, status, syncDown: sd, sessions, studio: s ?? null, reference };
      // A multiplayer test's slots: drawn as a tree under the row it runs from (testTree), once every row is in place.
      }).filter((/** @type {*} */ r) => r.copy.state !== 'players' || !heldTests.push(r));
      for (const id of g.source.studios ?? []) if (!placed.has(id) && !folded.has(id) && !startingIds.has(id)) g.rows.push(studioRow(id));
      // Every test copy and Blender job goes in the machine's one "Tasks" group (the user,
      // 2026-12-04), saying which place it was copied from and where that
      // place is open: this machine first, else wherever it is.
      if (copies.length) {
        const copyIds = new Set((map.testCopies ?? []).map((/** @type {*} */ x) => x.target));
        const opens = [...studios.values()].filter((s) => g.key && s.project === g.key && !s.testCopy && !copyIds.has(s.id));
        const open = opens.find((s) => String(s.id).startsWith(`${m.id}:`)) ?? opens[0];
        const where = open ? ` · ${labelOf(String(open.id).slice(0, String(open.id).indexOf(':')))}` : '';
        // The row's second line is just the game (the user, 2026-12-05); the panel's From also says where it is open.
        // The game's name (never the copy's own file name, see nameOf); the copy's Rojo project only when the place has no name.
        for (const c of copies) {
          if (c.reference) { refRows.push({ ...c, nested: false, solo: false, from: null, fromWhere: null }); continue; }
          // A group keyed by a place id has the server's name for that place; one keyed by a name is only the agent's
          // label (a copy of another file can carry it): no game line rather than a wrong one.
          const game = c.game ?? (/^\d+$/.test(String(g.key ?? '')) ? gameNameFrom(g.name) : null);
          // A run's part follows the game ("Hollow Game · Part 1 of 2").
          // A copy with no window yet says so in words: "Starting · Hollow Game" (it takes room in the count already).
          const from = [c.copy?.state === 'starting' && !c.target ? 'Starting' : null, game, runPartText(c.copy)].filter(Boolean).join(' · ') || null;
          testCopies.rows.push({ ...c, nested: false, solo: false, from, fromWhere: game ? `${game}${where}` : null });
        }
        testCopies.active ||= copies.some((x) => x.status?.tone === 'use');
      }
      g.active ||= g.rows.some((x) => x.status?.tone === 'use');
    }
    groups.sort((a, b) => Number(b.active) - Number(a.active) || Number(b.rows.some((x) => x.kind === 'rojo')) - Number(a.rows.some((x) => x.kind === 'rojo')) || a.name.localeCompare(b.name));
    // The box's top right: copies used of the machine's limit, always (the user 2026-12-06); amber only when full.
    // A reference copy still starting has no window row yet: it shows under Studio windows from referenceCopies (295b834).
    for (const rc of map.referenceCopies ?? []) {
      if (rc?.machine !== m.id || (rc.target && studios.has(rc.target))) continue;
      refRows.push({ kind: 'copy', id: refCopyId(rc), target: rc.target || null, copy: rc, name: referenceName(rc), game: null, status: windowStatus(undefined, { copy: rc, now }), syncDown: null, studio: null, reference: true, nested: false, solo: false, from: null, fromWhere: null });
    }
    // The gateway's own counts when it sends them (testCopiesOpen leaves reference copies out; the limit counts both).
    const usedCopies = Number.isFinite(m.testCopiesOpen) ? m.testCopiesOpen : realCopies;
    const refsOpen = Number.isFinite(m.referenceCopiesOpen) ? m.referenceCopiesOpen : 0;
    if (Number.isFinite(m.testCopiesMax) && m.testCopiesMax > 0) {
      Object.assign(testCopies, {
        count: `${usedCopies} of ${m.testCopiesMax}`,
        full: usedCopies + refsOpen >= m.testCopiesMax,
        countTip: refsOpen ? `${refsOpen} reference ${refsOpen === 1 ? 'copy' : 'copies'} open too; the limit counts ${refsOpen === 1 ? 'it' : 'them'}` : null,
      });
    } else {
      // Every machine has a limit ("Test copies at once", one cap for agents' and run_playtest's copies since
      // 2026-12-07); a hub that sends none: how many are open, grey, never amber.
      Object.assign(testCopies, { count: `${usedCopies} open`, full: false, countTip: null });
    }
    // Every project running Rojo (serving now), syncing, or broken shows on the
    // map card (the user, 2026-12-05: "all games projects that are running Rojo
    // should show up in the devices menu"). Stopped ones are left off Devices altogether (the user 2026-12-15: "remove
    // 12 more projects", "remove 12 stopped projects"): the Projects page lists them, with Start.
    const showRojo = (/** @type {*} */ r) => r.state === 'running' || r.state === 'starting' || Boolean(r.holder) || r.status?.tone === 'crit' || r.status?.tone === 'warn';
    const allRows = groups.filter((g) => g !== testCopies).flatMap((g) => g.rows);
    const allRojo = allRows.filter((r) => r.kind === 'rojo').map((r) => ({ ...r, inlineHolder: false }));
    const rojoTier = (/** @type {*} */ r) => (r.holder ? 0 : r.status?.tone === 'crit' || r.status?.tone === 'warn' ? 1 : 2);
    const projects = allRojo.filter(showRojo).sort((a, b) => rojoTier(a) - rojoTier(b) || a.name.localeCompare(b.name));
    const windows = [...allRows.filter((r) => r.kind === 'studio'), ...refRows];
    // The user's restarts on this machine (STUDIO_USER_RESTART_ANSWER_MS): one row each (restartPlacement), "Restarting…"
    // until the reopened window connects, or "Didn't reopen" with why. Every one of them opens its panel on a click.
    for (const rs of map.restarting ?? []) {
      if (rs?.machine !== m.id) continue;
      const place = restartPlacement(rs, windows);
      if (place.done) continue;
      const row = restartingRow(rs);
      if (place.at >= 0) windows[place.at] = { ...windows[place.at], ...row, id: windows[place.at].id, studio: windows[place.at].studio };
      else windows.push(row);
    }
    // Each multiplayer test under the row it runs from: a copy (open, or still starting), else a Studio window.
    for (const rows of [testCopies.rows, windows]) {
      for (const parent of [...rows]) {
        const at = heldTests.findIndex(({ copy: t }) => (t.copyOf ? (parent.target ?? parent.id) === t.copyOf
          : !parent.target && (parent.copy?.heldId === String(t.heldId ?? '').replace(/:players$/, ':copy') || Boolean(t.ofRun && parent.copy?.run === t.ofRun))));
        const [test] = at >= 0 ? heldTests.splice(at, 1) : [];
        rows.splice(rows.indexOf(parent) + 1, 0, ...testTree(parent, parent.sessions ?? [], Number(test?.copy.players) || 0));
      }
    }
    // Its row is not listed (yet): the test's own row in its place, so its clients never hang from another copy.
    for (const test of heldTests) testCopies.rows.push(test, ...testTree(test, [], Number(test.copy.players) || 0));
    const blenderRows = (map.testCopies ?? []).filter((/** @type {*} */ c) => c.machine === m.id && c.state === 'blender').map((/** @type {*} */ c) => blenderRow(c, now));
    testCopies.rows.push(...blenderRows);
    testCopies.active ||= blenderRows.some((/** @type {*} */ r) => r.status.tone === 'use');
    const lists = [
      { key: '__projects', name: 'Rojo projects', source: { studios: [], testCopies: [] }, rows: projects, active: projects.some((r) => r.holder) },
      { key: '__windows', name: 'Studio windows', source: { studios: [], testCopies: [] }, rows: windows, active: windows.some((r) => r.status?.tone === 'use') },
      testCopies,
      { key: '__blender', name: 'Blender', source: { studios: [], testCopies: [] }, rows: (m.blender?.open ?? []).map((/** @type {*} */ b) => openBlenderRow(m.id, b)), active: false },
    ].filter((g) => g.rows.length);
    const state = machineState(m, { studios: studioCount, copies: realCopies, rojo: hosted.length, hub, now });
    const link = (map.links ?? []).find((l) => l.machineId === m.id) ?? null;
    return {
      id: m.id, label: machineName(m.label, m.id), hub, machine: m, link, groups: lists, state,
      laptop: machineIconName(m) === 'laptop',
    };
  });
  // A dropped sync is never drawn live, even while its lease is kept: 'paused' while it waits for Play to end, else 'down'.
  const syncs = rojo.filter((r) => r.host && holderOf(r)).map((r) => ({ project: r.project, from: r.project, to: holderOf(r), host: r.host, link: r.syncDown ? (r.syncDown.waitingPlay ? 'paused' : 'down') : syncLink(r, now) }));
  return { columns, syncs, gateway: map.gateway ?? {}, hub: map.hub };
}

/**
 * Where a restart shows on its machine's window list (the user 2026-12-08: "i just restarted this place and i cant click on
 * it", and two rows for one restart). A window of that place that opened after the restart began is the reopened one:
 * the restart is done (done), whatever the gateway still lists. A window still unnamed ("Opening Studio") that opened
 * since is the reopened one loading: the restart takes that row (at), so it is one row. The closed window's own row
 * while it closes: that row (at). Else a row of its own (at -1).
 * @param {{id: string, name?: string, since?: string, error?: string|null}} rs @param {*[]} rows the machine's window rows
 * @returns {{done: boolean, at: number}}
 */
export function restartPlacement(rs, rows) {
  const since = rs.since ? Date.parse(rs.since) : NaN;
  const newer = (/** @type {*} */ r) => Number.isFinite(since) && Date.parse(r.studio?.openedAt ?? '') >= since && r.studio?.kind !== 'testCopy' && !r.restarting;
  const low = (/** @type {*} */ t) => String(t ?? '').trim().toLowerCase();
  const nameOf = (/** @type {*} */ r) => low(r.studio?.place?.name || r.name);
  const names = (/** @type {*} */ r) => [r.studio?.place?.name, r.studio?.name, r.name].map(low).filter(Boolean);
  const want = low(rs.name);
  if (!rs.error && want && rows.some((r) => r.kind === 'studio' && newer(r) && names(r).includes(want))) return { done: true, at: -1 };
  const loading = rows.findIndex((r) => r.kind === 'studio' && newer(r) && (!nameOf(r) || NO_GAME_NAME.test(nameOf(r))));
  if (!rs.error && loading >= 0) return { done: false, at: loading };
  return { done: false, at: rows.findIndex((r) => r.id === rs.id) };
}

/**
 * A Studio windows row for one of the user's restarts (GET /api/devices-map restarting): grey "Restarting…" while the
 * place reopens, red "Didn't reopen" with the one-line reason when it didn't. A click opens its panel (restartPanel).
 * @param {{id: string, machine: string, name: string, since?: string, error?: string|null}} rs
 */
export function restartingRow(rs) {
  const status = rs.error
    ? { word: "Didn't reopen", key: 'didntReopen', tip: rs.error, tone: 'crit', flag: "Didn't reopen" }
    : { word: 'Restarting…', key: 'restarting', tip: 'Studio is opening this place again; the new window shows here when it connects', tone: 'idle' };
  return { kind: 'studio', id: rs.id, name: rs.name || rs.id, status, holds: [], syncDown: null, studio: null, reference: false, restarting: true, restart: rs };
}

/**
 * A restart's banner for its panel: grey "Restarting" with how long, or red "Didn't reopen" with the gateway's reason.
 * @param {{since?: string, error?: string|null}} rs @returns {{key: string, title: string, line: string, fix: null, since: string|null}}
 */
export function restartIssue(rs) {
  return rs.error
    ? { key: 'didntReopen', title: 'Didn’t reopen', line: rs.error, fix: null, since: null }
    : { key: 'restarting', title: 'Restarting', line: '', fix: null, since: rs.since ?? null };
}

/**
 * What clicking a row opens: a Rojo project (on whichever machine hosts it)
 * opens its picker; a Studio window or test copy its basics (the user, 2026-12-04).
 * @param {*} r a model row @returns {{kind: 'project'|'studio', id: string}|null}
 */
export function rowTarget(r) {
  if (r?.kind === 'rojo') return { kind: 'project', id: r.id };
  if (r?.kind === 'studio' || r?.kind === 'copy') return { kind: 'studio', id: r.id };
  return null;
}

/** How long something has run: "40 s", "12 min", "2 h 14 min", "3 d 4 h". @param {number|null|undefined} seconds */
export function uptimeText(seconds) {
  if (!Number.isFinite(seconds) || /** @type {number} */ (seconds) < 0) return null;
  const s = Math.floor(/** @type {number} */ (seconds));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} h${min % 60 ? ` ${min % 60} min` : ''}`;
  return `${Math.floor(hr / 24)} d${hr % 24 ? ` ${hr % 24} h` : ''}`;
}

/**
 * A Studio window's or test copy's side panel: a short key/value list (a copy's title is its purpose).
 * proc: GET /api/studio-process's answer ({pid, age} or {problem}) plus at
 * (when it was read), null while it loads. from: the copy row's "<place> · <machine>" (its fromWhere).
 * @param {*} map the /api/devices-map answer @param {string} id @param {{now: number, proc?: *, from?: string|null}} o
 * @returns {null|{copy: boolean, title: string, facts: {k: string, v: string, sub?: string|null, mono?: boolean, wrap?: boolean, tip?: string|null, crit?: boolean}[]}}
 */
export function studioFacts(map, id, { now, proc = null, from = null }) {
  const s = id ? (map.studios ?? []).find((/** @type {*} */ x) => x.id === id) ?? null : null;
  const c = findCopy(map, id);
  if (!s && !c) return null;
  const machineId = c?.machine || s?.machine || String(id).slice(0, Math.max(0, String(id).indexOf(':')));
  const status = windowStatus(s, { copy: c, now });
  const pid = proc?.pid ?? s?.pid ?? c?.pid ?? null;
  const age = Number.isFinite(proc?.age) ? proc.age + Math.max(0, (now - (proc.at ?? now)) / 1000) : null;
  const opened = Date.parse(c?.openedAt ?? s?.openedAt ?? '');
  const up = uptimeText(age ?? (Number.isFinite(opened) ? (now - opened) / 1000 : null));
  const placeId = s?.place?.id ?? c?.placeId ?? null;
  const sessionNote = playSessionNote(c?.playSessions ?? s?.playSessions);
  const rojo = [...new Set([
    ...(map.rojo ?? []).filter((/** @type {*} */ r) => (r.syncing?.target_studio_id ?? r.holder?.studioId ?? r.holder?.target_studio_id) === id).map((/** @type {*} */ r) => r.project),
    ...(s?.rojo ?? []),
  ])].map((p) => (map.rojo ?? []).find((/** @type {*} */ r) => r.project === p)?.name || p);
  const facts = [
    { k: 'State', v: status.word, tip: status.tip, crit: status.tone === 'crit' },
    c && from ? { k: 'From', v: from.replace(/^from /, '') } : null,
    sessionNote ? { k: 'Playtest', v: sessionNote.summary, tip: sessionNote.tip } : null,
    { k: 'PID', v: pid ? String(pid) : proc ? 'Not found' : '…', mono: Boolean(pid), tip: !pid && proc?.problem ? String(proc.problem) : null },
    { k: 'Up', v: up ?? '—' },
    { k: 'Machine', v: machineName((map.machines ?? []).find((/** @type {*} */ m) => m.id === machineId)?.label, machineId) },
    s?.place?.name || placeId ? { k: 'Place', v: (c ? copyGame(c, map, s) : null) || gameNameFrom(s?.place?.name) || readableStudioName(s, id) || 'Place', sub: placeId ? String(placeId) : null } : null,
    c?.file ? { k: 'File', v: c.file, mono: true, wrap: true } : null,
    rojo.length ? { k: 'Rojo', v: `Syncing ${rojo.join(', ')}` } : null,
  ].filter(Boolean);
  const startPage = Boolean(s?.owner === 'startPage' || s?.noPlaceOpen);
  return { copy: Boolean(c), startPage, title: c ? copyTitle(c, map, s) : readableStudioName(s, id), facts: /** @type {*} */ (facts) };
}

/**
 * A window panel's buttons: Save, Publish and Restart (POST /api/studio-action)
 * and Close (POST /api/studios/close, close_studio's own checks), each with the
 * one-line reason it can't be used now (null when it can). The user's own windows
 * confirm before Close and Restart (unsaved edits are thrown away) and before
 * Publish (it updates the live game); test copies the gateway opened close and
 * restart at once and are never published. A playtest there never turns a button off (the user 2027-01-01): Close and
 * Restart end it, Save and Publish stop it once the user says so (playing: one runs now, for the confirm's words). publish: the server's answer for
 * this window (GET /api/studio-action/check), undefined while it is being asked; restart: the same answer's restart
 * (off when the gateway can't tell which place or file to reopen; e6c694b). control: whether this dashboard may save,
 * restart and close windows on other machines (devices.canControlStudios; a device always may on its own); mayPublish:
 * devices.canPublish. off: why no button works now, the one line the panel shows under them.
 * @param {*} map the /api/devices-map answer @param {string} id @param {{control: boolean, mayPublish: boolean, now: number, publish?: {off: string|null}, restart?: {off: string|null}|null}} o
 * @returns {null|{copy: boolean, name: string, off?: string|null, playing?: boolean, actions: {key: 'save'|'publish'|'restart'|'stop', label: string, off: string|null, confirm: boolean}[]}}
 */
export function windowActions(map, id, { control, mayPublish, now, publish, restart = null }) {
  const s = id ? (map.studios ?? []).find((/** @type {*} */ x) => x.id === id) ?? null : null;
  const c = findCopy(map, id);
  if (!s && !c) return null;
  const machineId = c?.machine || s?.machine || String(id).slice(0, Math.max(0, String(id).indexOf(':')));
  const machine = (map.machines ?? []).find((/** @type {*} */ m) => m.id === machineId);
  void now;
  /** Why none of them can run, or null. */
  const cant = control || (map.you?.device && map.you.device === machineId) ? null : 'This device can’t control Studio windows on other machines. The hub can allow it in Settings.';
  const busyNow = map.gateway?.mode && map.gateway.mode !== 'full' ? 'The gateway is only watching for now'
      : machine && machine.state !== 'connected' ? `${machineName(machine.label, machineId)} is not connected`
        : c && c.state === 'built' ? 'Not opened yet'
            : null;
  const all = cant ?? busyNow;
  // Only a window that really isn't answering (not one with an old plugin or the relay off: those still save).
  const stuck = s && (s.status === 'quarantined' || s.status === 'unresponsive' || s.health?.reason === 'mcpDisconnected') ? 'Studio is not answering' : null;
  const noPlace = s?.owner === 'startPage' || s?.noPlaceOpen ? 'No place is open in this window' : null;
  const name = c ? copyTitle(c, map, s) : readableStudioName(s, id);
  // A copy still opening (being made, or launched with no window yet) has nothing to press: no buttons, its grey
  // "Opening…" says why (the user 2026-12-08).
  if (c && c.state !== 'built' && (c.state === 'starting' || !c.target)) return { copy: true, name, actions: [] };
  return {
    copy: Boolean(c), name, off: all, playing: Boolean(playInfo(s)),
    actions: [
      { key: 'save', label: 'Save', off: all ?? noPlace ?? stuck, confirm: false },
      // Publish saves first, so a window that can't save can't publish.
      ...(c ? [] : [{ key: /** @type {const} */ ('publish'), label: 'Publish', off: (mayPublish ? null : 'This device can’t publish games') ?? busyNow ?? noPlace ?? stuck ?? (publish ? publish.off : 'Checking the upload key…'), confirm: true }]),
      { key: 'restart', label: 'Restart', off: all ?? noPlace ?? restart?.off ?? null, confirm: !c },
      { key: 'stop', label: 'Close', off: all, confirm: !c },
    ],
  };
}

/**
 * The buttons in a window panel's header row. Restart is left out when the gateway can't tell which place to
 * reopen (restartOff: its one line shows instead) and when the issue banner below offers Restart as its fix
 * (QA 2026-12-06: an old plugin showed Restart twice), so it appears once.
 * @template {{key: string}} A @param {A[]} actions windowActions' actions @param {{restartOff?: string|null, issueFix?: string|null}} o @returns {A[]}
 */
export function headerActions(actions, { restartOff = null, issueFix = null } = {}) {
  return actions.filter((act) => !(act.key === 'restart' && (restartOff || issueFix === 'restart')));
}

/**
 * Whether a sync change asks first (DESIGN.md: "yanking sync from an active agent" confirms): moving the sync
 * into a window in use, or taking it from one (Move elsewhere, Disconnect, None). null: run it at once.
 * @param {{title: string, working?: boolean}|null} target the window it moves to (null: no window)
 * @param {{title: string, working?: boolean}|null} holder the window syncing now
 * @returns {null|{kind: 'move'|'unsync', target: *, from: *, why: string}}
 */
export function syncAsk(target, holder) {
  const yank = Boolean(holder?.working) && holder !== target;
  if (!target?.working && !yank) return null;
  const why = yank ? `${holder?.title} is in use; its sync stops.` : 'This window is in use.';
  return { kind: target ? 'move' : 'unsync', target, from: holder, why };
}

/**
 * What clicking a window panel button asks first, or null to run it at once.
 * Publish always asks (it updates the live game). The user's own windows ask before
 * Restart and Close (unsaved edits are thrown away), also while an agent works
 * there; a test copy restarts and closes at once, its playtest with it. Save asks
 * only while a playtest runs, which it has to stop.
 * @param {{key: string, confirm: boolean}} act @param {{agentWorking: boolean, copy: boolean, playing?: boolean}} o
 * @returns {null|{kind: 'publish'|'restart'|'save'|'stop', win?: null, agentWorking?: boolean}}
 */
export function actionAsk(act, { agentWorking, copy, playing = false }) {
  if (act.key === 'save') return playing ? { kind: 'save' } : null;
  if (act.key === 'publish') return { kind: 'publish' };
  if (act.key === 'restart') return act.confirm ? { kind: 'restart' } : null;
  if (act.key === 'stop') {
    if (copy) return null;
    return act.confirm || agentWorking ? { kind: 'stop', win: null, agentWorking } : null;
  }
  return null;
}

/**
 * The Close confirm's question, naming the exact window from the route's 409
 * (body.window: name, machineLabel), e.g. "Close 'Jungle Base' on the user's
 * MacBook?". Before the route has answered: the panel's name.
 * @param {string} name the panel's name for it @param {*} w the 409's window, or null @returns {string}
 */
export function closeAskText(name, w) {
  const clean = typeof w?.name === 'string' ? w.name.replace(PLACE_ID_SUFFIX, '').trim() : '';
  return `Close '${clean || name}'${w?.machineLabel ? ` on ${machineName(w.machineLabel)}` : ''}?`;
}

/**
 * What a refused or failed Close says (POST /api/studios/close): a playtest
 * there in plain words; any other error as the route gives it, without its
 * "(fixed in code: ...)" tail, which is for agents.
 * @param {*} e the ApiError (status, message, body) @returns {string}
 */
/**
 * What a refused Move here / Disconnect says: one short line naming machines as the user knows them (never 'agent' or
 * 'win'); the gateway's whole sentence is for agents (QA 2026-12-06), never shown (the user 2026-12-15: "remove technical stuff").
 * @param {*} e the ApiError @param {(id: string) => string|null} nameOf a machine id's name, or null when it is not one
 * @returns {{text: string, reason: string|null, action: string|null}}
 */
export function syncRefusal(e, nameOf) {
  const { technical, ...err } = describeError(e, 'Could not move sync.');
  const raw = String(e?.body?.error ?? e?.message ?? '').trim();
  const why = `${e?.body?.reason ?? ''} ${raw}`;
  const name = (/** @type {string} */ id) => nameOf(id) ?? id;
  let text = null;
  if (/ROJO_REMOTE_HOST_LINKS/.test(why)) {
    const m = raw.match(/hosted on '([^']+)'[\s\S]*?hub '([^']+)'/);
    if (m) text = `Syncs only into ${name(m[1])} or ${name(m[2])}`;
  } else if (/ROJO_LINKS_LAN_ENCRYPTED/.test(why)) {
    const m = raw.match(/reaches '([^']+)'/);
    if (m) text = `${name(m[1])} needs its app paired`;
  }
  if (!text && !err.action) {
    // Any other refusal: its first sentence, machine ids in names.
    text = err.text.split(/(?<=[.;])\s+/)[0].replace(/[.;]$/, '').replace(/'([\w.-]+)'/g, (all, id) => nameOf(id) ?? all);
  }
  if (!text) return err;
  return { ...err, text };
}

/**
 * Rojo sync lanes in one machine card, all inside the space right of its rows (the card's padding and the 52 px gap to
 * the next card), so a sync never moves a card: the first lane's distance right of the rows, the widest gap between
 * lanes, and the room the lanes share (many syncs squeeze closer; the 24 px chips sit on their lanes).
 */
const SYNC_LANE_FIRST = 12;
const SYNC_LANE_GAP = 12;
const SYNC_LANE_ROOM = 40;
// A sync arrow that would cross another machine card goes around it instead (syncRoute): its upright runs this far
// inside the gap from the card it passes (each further detour another step), its bottom run this far under the cards.
const MAP_ROW_CARDS = 4;
const SYNC_DETOUR_INSET = 10; const SYNC_DETOUR_STEP = 6; const SYNC_DETOUR_BELOW = 22;

/**
 * A sync arrow between two machine cards (the user 2026-12-06: "move this arrow out of the way thats going across the
 * screen"). Cards next to each other: a short curve through the gap between them. Other cards in between: never over
 * them; out of the source row, down the gap beside the source card, along its own lane under every card it passes,
 * up the gap beside the target card and into the target row, with its chip on that bottom run in clear space.
 * Boxes are scene offsets {x, y, w, h}; cards left to right.
 * @param {{x: number, y: number, w: number, h: number}} a the project row @param {{x: number, y: number, w: number, h: number}} b the window row
 * @param {{x: number, y: number, w: number, h: number}[]} cards every machine card @param {number} [lane] which detour lane (0 innermost)
 * @returns {{d: string, x1: number, y1: number, x2: number, y2: number, right: boolean, detour: boolean, chip: {x: number, y: number}}}
 */
export function syncRoute(a, b, cards, lane = 0) {
  const right = b.x > a.x; const s = right ? 1 : -1;
  const x1 = right ? a.x + a.w : a.x; const y1 = a.y + a.h / 2;
  const x2 = right ? b.x : b.x + b.w; const y2 = b.y + b.h / 2;
  const lo = Math.min(x1, x2); const hi = Math.max(x1, x2);
  const between = cards.filter((c) => c.x >= lo - 1 && c.x + c.w <= hi + 1);
  if (!between.length) {
    const k = (x2 - x1) / 2;
    return { d: `M ${x1 + 3 * s} ${y1} C ${x1 + k} ${y1}, ${x2 - k} ${y2}, ${x2 - 7 * s} ${y2}`, x1, y1, x2, y2, right, detour: false, chip: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 } };
  }
  // Each upright sits near the far side of its gap (the source card's own lanes keep to the near side).
  const inset = SYNC_DETOUR_INSET + lane * SYNC_DETOUR_STEP;
  const near = right ? Math.min(...between.map((c) => c.x)) : Math.max(...between.map((c) => c.x + c.w));
  const xs = near - s * inset; const xt = x2 - s * inset;
  const spanLo = Math.min(a.x, b.x); const spanHi = Math.max(a.x + a.w, b.x + b.w);
  const under = cards.filter((c) => c.x < spanHi && c.x + c.w > spanLo);
  const yb = Math.max(...under.map((c) => c.y + c.h)) + SYNC_DETOUR_BELOW + lane * SYNC_LANE_GAP;
  const r = 8;
  const d = `M ${x1 + 3 * s} ${y1} H ${xs - s * r} Q ${xs} ${y1} ${xs} ${y1 + r} V ${yb - r} Q ${xs} ${yb} ${xs + s * r} ${yb}`
    + ` H ${xt - s * r} Q ${xt} ${yb} ${xt} ${yb - r} V ${y2 + r} Q ${xt} ${y2} ${xt + s * r} ${y2} H ${x2 - 7 * s}`;
  return { d, x1, y1, x2, y2, right, detour: true, chip: { x: (xs + xt) / 2, y: yb } };
}

/**
 * How many machine cards each row of the map holds: one row up to four, then rows of equal size (or one less), so the
 * cards stay large enough to read when the whole map is in view.
 * @param {number} n
 * @returns {number[]}
 */
export function mapRows(n) {
  const rows = Math.max(1, Math.ceil(n / MAP_ROW_CARDS));
  return Array.from({ length: rows }, (_, i) => Math.ceil((n - i) / rows)).filter((size) => size > 0);
}

/**
 * A sync arrow from a card in one row of the map to a card in another: out beside the source card, along the free space
 * between the rows, and in beside the target card. Boxes are scene offsets; `from` and `to` are the two cards.
 * @param {{x: number, y: number, w: number, h: number}} a the project row @param {{x: number, y: number, w: number, h: number}} b the window row
 * @param {{x: number, w: number}} from @param {{x: number, w: number}} to @param {number} yb the height between the rows it runs along
 */
export function syncRowRoute(a, b, from, to, yb) {
  const right = b.x >= a.x; const s = right ? 1 : -1;
  const x1 = right ? a.x + a.w : a.x; const y1 = a.y + a.h / 2;
  const x2 = right ? b.x : b.x + b.w; const y2 = b.y + b.h / 2;
  const xs = (right ? from.x + from.w : from.x) + s * SYNC_DETOUR_INSET;
  const xt = (right ? to.x : to.x + to.w) - s * SYNC_DETOUR_INSET;
  const points = [[x1 + 3 * s, y1], [xs, y1], [xs, yb], [xt, yb], [xt, y2], [x2 - 7 * s, y2]];
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [[px, py], [x, y], [nx, ny]] = [points[i - 1], points[i], points[i + 1]];
    const before = Math.hypot(x - px, y - py); const after = Math.hypot(nx - x, ny - y);
    const r = Math.min(8, before / 2, after / 2);
    if (!r) continue;
    d += ` L ${x - Math.sign(x - px) * r} ${y - Math.sign(y - py) * r} Q ${x} ${y} ${x + Math.sign(nx - x) * r} ${y + Math.sign(ny - y) * r}`;
  }
  const end = points[points.length - 1];
  return { d: `${d} L ${end[0]} ${end[1]}`, x1, y1, x2, y2, right, detour: true, chip: { x: (xs + xt) / 2, y: yb } };
}

/**
 * Moves Syncing chips apart so no two touch (the user 2026-12-06): top to bottom, each goes down past any chip it would
 * overlap, staying on its own arrow's straight part when it can.
 * @param {{el: HTMLElement, x: number, y: number, lo: number, hi: number}[]} chips
 */
export function placeSyncChips(chips) {
  const GAP = 4;
  const boxes = chips.map((c) => {
    const w = c.w ?? (c.el.offsetWidth || 24); const hgt = c.h ?? (c.el.offsetHeight || 24);
    const left = c.x - w / 2;
    return { c, left, right: left + w, h: hgt };
  }).sort((p, q) => p.c.y - q.c.y);
  /** @type {typeof boxes} */
  const placed = [];
  for (const b of boxes) {
    let y = Math.max(b.c.lo, Math.min(b.c.hi, b.c.y));
    for (let moved = true, n = 0; moved && n < 50; n++) {
      moved = false;
      for (const p of placed) {
        if (b.left >= p.right + GAP || p.left >= b.right + GAP) continue;
        const need = (p.h + b.h) / 2 + GAP;
        if (Math.abs(y - p.c.y) < need) { y = p.c.y + need; moved = true; }
      }
    }
    b.c.y = y;
    b.c.el.style.top = `${y}px`;
    placed.push(b);
  }
  return chips;
}

export function closeErrorText(e) {
  // An older gateway's close_studio words for agents (40bfa6a sends userError instead): only Close says "close it".
  if (!e?.body?.userError && /ask the user to close/i.test(String(e?.body?.error ?? e?.message ?? ''))) return 'Could not find the matching Studio process on that machine. Close it directly in Roblox Studio.';
  return humanError(e, 'It could not be closed');
}

/**
 * The "Add project" button in a machine's side panel (and on its Projects card). A device
 * without devices.canManageRojo sees nothing (hub: this dashboard may add projects); a machine that may host
 * (rojo.mayHost: the map's 'rojoHost' role) gets the button; any other a quiet
 * disabled row whose tooltip says where to allow it.
 * @param {*} column a buildModel column @param {{hub: boolean}} o
 * @returns {null|{enabled: true, href: string}|{enabled: false, tip: string}}
 */
export function hostAction(column, { hub }) {
  if (!hub || !column) return null;
  if (column.machine?.roles?.includes('rojoHost')) return { enabled: true, href: `#/host-rojo/${encodeURIComponent(column.id)}` };
  return { enabled: false, tip: `Allow it in Settings › ${column.label} › Machine may host Rojo projects` };
}

/** Whether a non-holding window is compatible with this project (same game's place or unpublished copy). */
function isCompatibleSyncWindow(w) {
  if (typeof w.compatible === 'boolean') return w.compatible;
  if (w.differentGame === true || w.sameGame === false) return false;
  if (w.placeMatches) return true;
  if (w.unpublished === true) return true;
  return false;
}

/**
 * The "Synced window" picker's rows (Devices' project panel and Projects):
 * only the window it currently syncs into and compatible windows (same game's
 * place, by the project's place ids, or an unpublished local file), never windows of a different game and never a
 * test copy (its code comes from sync_test_copy; the user 2026-12-15: "also why am i able to sync test copies"), unless
 * one holds the sync now, so it can be disconnected; each named for a person. Incompatible/disallowed windows go to `refused` and are not
 * listed in the panel.
 * @param {*} picker GET /api/rojo/projects/:id/windows @param {*} map /api/devices-map @param {(machine: string) => string} labelOf
 * @returns {{choices: {id: string, title: string, holds: boolean, placeMatches: boolean, unpublished: boolean, working: boolean}[], refused: {id: string, title: string, why: string}[]}}
 */
/** The gateway's plugin is installed there but stopped in this window: only a restart brings it back. @param {*} s a map studio */
export const pluginStopped = (s) => s?.health?.reason === 'pluginNotLoaded' || s?.pluginProblem?.reason === 'pluginNotLoaded';

export function syncChoices(picker, map, labelOf) {
  const studioOf = (/** @type {string} */ id) => (map?.studios ?? []).find((/** @type {*} */ s) => s.id === id);
  // The places the project serves: the picker's project, else the map's Rojo entry.
  const projectId = picker?.project?.id ?? picker?.holder?.project ?? null;
  const serves = (picker?.project?.placeIds ?? (map?.rojo ?? []).find((/** @type {*} */ r) => r.project === projectId)?.placeIds ?? []).map(String);
  const choices = []; const refused = [];
  // A window being restarted is closed: its reopened window takes its place once it connects (the user 2026-12-06: the
  // restarted window stayed listed here).
  const restarting = new Set((map?.restarting ?? []).map((/** @type {*} */ r) => r.id));
  for (const w of picker?.windows ?? []) {
    if (restarting.has(w.target_studio_id)) continue;
    const s = studioOf(w.target_studio_id);
    const copy = w.kind === 'testCopy' || s?.owner === 'testCopy' || s?.kind === 'testCopy' || s?.kind === 'reference';
    if (copy && !w.holds) continue;
    const title = `${labelOf(w.machine)} · ${studioName(w, s, map)}`;
    // The game a window is of, by its place id (the map's project key for a window is its place id): another game's is
    // never offered.
    const game = s?.project ?? (s?.place?.id != null ? String(s.place.id) : null) ?? (w.placeId != null ? String(w.placeId) : null);
    const working = s ? windowStatus(s, { now: Date.now() })?.tone === 'use' : false;
    if (!w.holds && !w.allowed) { refused.push({ id: w.target_studio_id, title, why: w.why || 'The gateway may not sync this window' }); continue; }
    if (!w.holds && !isCompatibleSyncWindow(w)) { refused.push({ id: w.target_studio_id, title, why: w.why || 'Different game' }); continue; }
    // The user 2026-12-06: nothing of another game, and nothing in use.
    if (!w.holds && !w.placeMatches && game && serves.length && !serves.includes(game)) { refused.push({ id: w.target_studio_id, title, why: 'Different game' }); continue; }
    if (!w.holds && working) { refused.push({ id: w.target_studio_id, title, why: 'In use' }); continue; }
    // Who opened a window is the back end's business (it keeps agents off the user's own windows); the picker never says it.
    choices.push({ id: w.target_studio_id, title, holds: Boolean(w.holds), placeMatches: Boolean(w.placeMatches), unpublished: Boolean(w.unpublished), pickOnly: Boolean(w.pickOnly), working, stopped: pluginStopped(s) });
  }
  choices.sort((a, b) => Number(b.holds) - Number(a.holds) || Number(b.placeMatches) - Number(a.placeMatches));
  return { choices, refused };
}

/**
 * The Synced window section's grey line when the window it syncs into is on a machine that is offline (the picker
 * never lists that machine's windows, HEALTH_MAP_WINDOWS_NEED_LINK); null otherwise.
 * @param {*} holder GET /api/rojo/projects/:id/windows holder @param {(machine: string) => string} labelOf @returns {string|null}
 */
export function holderDownLine(holder, labelOf) {
  if (!holder?.down) return null;
  const where = labelOf(holder.machine);
  const name = typeof holder.name === 'string' && holder.name.trim() ? holder.name.trim() : null;
  return name ? `Synced to ${name} on ${where}, which is offline.` : `Synced to a window on ${where}, which is offline.`;
}

/**
 * A picker row's one quiet line: only what changes the pick (an unpublished
 * copy, one in use). Nothing for the window it syncs now: its
 * radio and Disconnect say so.
 * @param {{holds: boolean, unpublished: boolean, working: boolean, pickOnly?: boolean, stopped?: boolean}} ch
 */
export function choiceSub(ch) {
  if (ch.holds) return '';
  // Its plugin stopped: say so before anyone presses (Move here could not sync it); the row's button is Restart.
  if (ch.stopped) return 'plugin stopped';
  // No "you pick" (the user 2026-12-06: "why does it still say you pick under Second PC?"): a pick-only window is just a row.
  return [ch.unpublished ? 'unpublished' : '', ch.working ? 'in use' : ''].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------ the view (Map only; C's map + A's 384px panel)

/** The last tool call in one window/copy/machine: its intent and time (never who made it: the user 2026-12-07). */
function latestAgentFor(entries, { studioId = null, machineId = null }) {
  for (let i = (entries ?? []).length - 1; i >= 0; i -= 1) {
    const e = entries[i];
    if (e.kind !== 'event' || e.type !== 'call') continue;
    if (studioId && e.studio !== studioId) continue;
    if (!studioId && machineId && e.machine !== machineId) continue;
    if (e.tool === 'list_roblox_studios') continue;
    return {
      summary: e.intent || e.tool || 'Working in Studio',
      at: e.at,
      failed: Boolean(e.isError),
    };
  }
  return null;
}

const HIDDEN_STATUS_WORDS = new Set(['Idle']);
const visibleWord = (w) => (w && !HIDDEN_STATUS_WORDS.has(w) ? w : '');

/**
 * A status's icon, the same on map rows and in side panels: its problem's own icon, else its state's (ui.js STATE_ICONS:
 * one per meaning, the user 2026-12-08 "what does clock mean"), else none (a plain fine state says nothing).
 */
function statusIconName(status) {
  const w = visibleWord(status?.word);
  if (!w) return null;
  const p = rowProblem(status);
  if (p) return problemOf(p.key, p.level).icon;
  if (status?.tone === 'use') return STATE_ICONS.inUse;
  return (status?.state && STATE_ICONS[status.state]) || null;
}

/**
 * A row's problem from its status (its key, ui.js PROBLEMS): critical (red: the window or Rojo server doesn't work),
 * needs (amber: an old plugin, a sync a run needs), fixing (grey: a copy the gateway closes, a sync it reconnects or that
 * waits for Play to end), else none. A broken status with no key of its own is red, a warning one amber.
 * @param {*} status @returns {{key: string, level: Level}|null}
 */
export function rowProblem(status) {
  const key = typeof status?.key === 'string' ? status.key : null;
  if (key && PROBLEMS[key]) return { key, level: PROBLEMS[key].level };
  const tone = status?.tone ?? 'plain';
  if (tone === 'crit') return { key: key ?? 'unknown', level: 'critical' };
  if (tone === 'warn') return { key: key ?? 'unknown', level: 'needs' };
  return null;
}

/** A row's level (rowProblem), fine when nothing is wrong. @param {*} status @returns {Level} */
export function rowLevel(status) {
  return rowProblem(status)?.level ?? 'fine';
}

/** A row's problem icon, or null when it has none. @param {*} status */
function rowProblemIcon(status) {
  const p = rowProblem(status);
  return p ? problemIcon(p.key, p.level) : null;
}

/**
 * A window in Play (the user 2026-12-07: "add a play icon to show what studios are playing"): by the gateway's own
 * playtest turn (heldBy playing), its folded play windows (a server and players), a play-session row, or the mode the
 * gateway last saw (playMode). Its tooltip: "In Play (Server + 1 player)". @param {*} studio @returns {{tip: string}|null}
 */
export function playInfo(studio) {
  if (!studio) return null;
  const sessions = Array.isArray(studio.playSessions) ? studio.playSessions : [];
  const playing = studio.heldBy?.state === 'playing' || sessions.length > 0 || Boolean(studio.playSession) || studio.playMode === 'Play' || studio.playMode === 'Run';
  if (!playing) return null;
  const servers = sessions.filter((/** @type {*} */ p) => p.role === 'server').length;
  const players = sessions.filter((/** @type {*} */ p) => p.role === 'client').length;
  const parts = [servers ? 'Server' : null, players ? plural(players, 'player') : null].filter(Boolean);
  return { tip: parts.length ? `In Play (${parts.join(' + ')})` : studio.playMode === 'Run' ? 'Running' : 'In Play' };
}

/**
 * A window row's right-hand marks, the same on the map and in the side panel: a grey play mark while it is in Play (in
 * place of its in-use or timer mark), then its level icon when it needs the user or is fixing itself. @param {*} studio @param {*} status
 * @returns {HTMLElement[]}
 */
function rightMarks(studio, status) {
  const play = playInfo(studio);
  const level = rowLevel(status);
  const playMark = play ? h('span', { class: 'st ic play', 'aria-label': play.tip }, icon('play', 'dv-stic')) : null;
  const other = level !== 'fine' ? rowProblemIcon(status) : play ? null : statusBadge(status);
  return /** @type {HTMLElement[]} */ ([playMark, other].filter(Boolean));
}

/** Small grey (or coloured when it needs you) status icon for a fine row: its state's own icon, its word for screen readers. */
function statusBadge(status) {
  const w = visibleWord(status?.word);
  const ic = statusIconName(status);
  if (!w || !ic) return null;
  const tone = status?.tone ?? 'plain';
  const cls = `st ic${tone === 'crit' ? ' crit' : tone === 'warn' ? ' warn' : ''}`;
  return h('span', { class: cls, 'aria-label': w }, icon(ic, 'dv-stic'));
}


/** @param {*} ctx */
export async function mount(ctx) {
  ctx.setTitle('Devices');
  const view = ctx.view();
  /** @type {*} */ let data = null;
  /** @type {*[]} */ let activityEntries = [];
  /** @type {string|null} */ let error = null;
  /** @type {null|{kind: 'machine'|'rojo'|'studio'|'copy', id: string, picker?: *, proc?: *, publish?: *, ask?: *, busy?: string|null, said?: *, prev?: *}} */
  let sel = null;
  let zoom = 1; let px = 0; let py = 0; let fittedOnce = false; let lastMapSig = ''; let lastPanelSig = '';
  let lastZoomText = '100%';
  let applyRaf = 0;
  /** @type {{rect: DOMRect, at: number}|null} */ let canvasRectCache = null;
  let setupDone = false;
  let hasFreshData = false;
  /** Cached buildModel() and mapSig keyed by (data, error, minuteBucket) so clicks skip rebuilding both. */
  let memoModelData = null;
  let memoModelError = null;
  let memoModelMin = -1;
  /** @type {ReturnType<typeof buildModel>|null} */ let memoModelVal = null;
  let memoMapSigVal = '';
  /** O(1) element indexes populated by drawMap() / wire() so selection changes never call querySelectorAll. */
  /** @type {Map<string, HTMLElement>} */ const colElsById = new Map();
  /** @type {Map<string, HTMLElement>} */ const rowElsByKey = new Map();
  /** @type {Map<string, Element[]>} */ const syncElsByFrom = new Map();
  /** @type {Map<string, Element[]>} */ const syncElsByTo = new Map();
  /** @type {HTMLElement|null} */ let activeSelEl = null;
  /** @type {Element[]} */ let activeHiEls = [];
  let lastCanvasSize = '';
  let alive = true;
  /** A phone: the machines as a list (devicesPhone.js) in place of the map. */
  const phoneMq = window.matchMedia(PHONE_QUERY);
  /** The machines whose lists show on a phone, by id; null until the first draw (one machine alone starts open). @type {Set<string>|null} */
  let openOnPhone = null;

  const root = h('div', { class: 'dv' });
  const canvas = h('div', { class: 'dv-canvas', role: 'region', 'aria-label': 'Devices map' });
  const scene = h('div', { class: 'dv-scene' });
  canvas.append(scene);
  const pct = h('button', { class: 'pct', onclick: () => zoomAt(1 / zoom) }, '100%');
  const legend = h('div', { class: 'dv-legend' },
    h('span', null, svg('svg', { width: 20, height: 6 }, svg('path', { d: 'M0 3H20', class: 'lg-active' })), 'Active'),
    h('span', null, svg('svg', { width: 20, height: 6 }, svg('path', { d: 'M0 3H20', class: 'lg-standby' })), 'Standby'),
    h('span', null, svg('svg', { width: 24, height: 8 }, svg('circle', { cx: 3, cy: 4, r: 2.3, class: 'lg-rojo-f' }), svg('path', { d: 'M5 4H18', class: 'lg-rojo' }), svg('path', { d: 'M23 4l-5-3v6z', class: 'lg-rojo-f' })), 'Rojo sync'),
    h('span', null, h('i', { class: 'lg-crit' }), 'Not working'),
    h('span', null, h('i', { class: 'lg-err' }), 'Needs you'),
    h('div', { class: 'dv-zoom' },
      h('button', { 'aria-label': 'Zoom out', onclick: () => zoomAt(1 / 1.2) }, '−'),
      pct,
      h('button', { 'aria-label': 'Zoom in', onclick: () => zoomAt(1.2) }, '+'),
      h('button', { class: 'fit', onclick: () => { fittedOnce = false; fit(); } }, icon('fit'), 'Fit')));
  const panelEl = h('aside', { class: 'dv-panel', 'aria-label': 'Details' });
  // A clicked Rojo project: the same inspector Projects opens (the user 2026-12-07: "make it so the side bar is the same").
  const projPanel = projectPanel({
    ctx, hub: can('devices.canManageRojo'),
    // Loaded, not imported: Projects imports this page, and Retry must be able to load a fresh copy of either.
    lib: import('./projects.js').then((P) => ({ ...P, syncChoices, choiceSub, syncAsk, syncRefusal, holderDownLine })),
    onChange: () => { if (alive) { lastPanelSig = ''; draw(); } },
    onClose: () => dismissSel(),
    onMutate: () => refresh(),
    back: (p) => ({ fromLabel: `${p.name} · Devices`, fromHash: `#/devices/rojo/${encodeURIComponent(p.id)}` }),
  });
  // Get started (GET /api/setup, the hub only): a new install's checklist, top left over the map; Hide puts it away
  // (Settings › General shows it again). Each row opens where its step is done.
  const setupEl = h('section', { class: 'dv-setup', 'aria-label': 'Get started' });
  /** @type {*} */ let setup = null;
  let setupSig = '';
  let setupBusy = false;
  const phoneList = h('ul', { class: 'dv-list', 'aria-label': 'Machines' });
  const phoneEl = h('div', { class: 'dv-phone' }, phoneList);
  root.append(canvas, phoneEl, setupEl, legend, panelEl);
  render(view, root);
  /** The map or the list, by the page's width; Get started floats over the map and heads the list. */
  const layOut = () => {
    root.classList.toggle('phone', phoneMq.matches);
    if (phoneMq.matches) phoneEl.prepend(setupEl); else root.insertBefore(setupEl, legend);
  };
  layOut();
  const onPhoneChange = () => { layOut(); fittedOnce = false; lastMapSig = ''; draw(); };
  phoneMq.addEventListener('change', onPhoneChange);

  // Top bar: Map only — + Add machine where this dashboard may pair (devices.canManageMachines;no List toggle, no duplicate Settings button)
  const drawActions = () => render(ctx.actions(),
    can('devices.canManageMachines') ? h('button', { class: 'btn dv-add', onclick: () => ctx.navigate('#/add-machine') }, '+ Add machine') : null);
  drawActions();

  // Pan & zoom (NEVER shrinks when selecting a node!)
  const apply = () => {
    scene.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0) scale(${zoom})`;
    const zText = `${Math.round(zoom * 100)}%`;
    if (zText !== lastZoomText) { lastZoomText = zText; pct.textContent = zText; }
  };
  const scheduleApply = () => {
    if (applyRaf) return;
    applyRaf = requestAnimationFrame(() => { applyRaf = 0; apply(); });
  };
  const getCanvasRect = () => {
    const now = performance.now();
    if (!canvasRectCache || now - canvasRectCache.at > 250) canvasRectCache = { rect: canvas.getBoundingClientRect(), at: now };
    return canvasRectCache.rect;
  };
  function zoomAt(factor, cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2) {
    const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * factor));
    px = cx - ((cx - px) * z) / zoom;
    py = cy - ((cy - py) * z) / zoom;
    zoom = z; apply();
  }
  function panIntoClearArea(el) {
    if (!el || !el.isConnected) return;
    const cr = canvas.getBoundingClientRect();
    canvasRectCache = { rect: cr, at: performance.now() };
    const er = el.getBoundingClientRect();
    if (!er.width && !er.height) return;
    const safeRight = cr.right - PANEL_W - 16;
    if (safeRight <= cr.left + 16) return; // a phone: the panel covers the whole map, so there is nowhere to pan to
    if (er.right > safeRight) {
      px -= (er.right - safeRight);
      apply();
    } else if (er.left < cr.left + 16) {
      px += (cr.left + 16 - er.left);
      apply();
    }
  }
  function fit() {
    canvasRectCache = null;
    const cw = canvas.clientWidth; const ch = canvas.clientHeight - 52;
    const sw = scene.offsetWidth; const sh = scene.offsetHeight;
    if (!cw || !sw) return;
    zoom = Math.min(1, Math.max(ZOOM_MIN, Math.min((cw - 48) / sw, (ch - 32) / sh)));
    px = (cw - sw * zoom) / 2;
    py = Math.max(16, Math.min(36, (ch - sh * zoom) / 2));
    fittedOnce = true;
    apply();
    if (sel) {
      const live = scene.querySelector('.dv-col.sel, .dv-row.sel')?.closest('.dv-col') ?? null;
      if (live) panIntoClearArea(live);
    }
  }

  let drag = null; let dragMoved = false;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || /** @type {HTMLElement} */ (e.target).closest('button, a')) return;
    drag = { x: e.clientX, y: e.clientY, px, py }; dragMoved = false;
  });
  const onMove = (e) => {
    if (!drag || !root.isConnected) return;
    const dx = e.clientX - drag.x; const dy = e.clientY - drag.y;
    if (!dragMoved && Math.hypot(dx, dy) < 4) return;
    dragMoved = true; canvas.classList.add('dragging');
    px = drag.px + dx; py = drag.py + dy; scheduleApply();
  };
  const onUp = () => { if (!drag) return; drag = null; canvas.classList.remove('dragging'); };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  // Capture: the click that ends a drag stops here, before a card under the pointer takes it as "open this machine".
  canvas.addEventListener('click', (e) => {
    if (dragMoved) { e.stopPropagation(); e.preventDefault(); dragMoved = false; }
  }, true);
  canvas.addEventListener('click', (e) => {
    if (!/** @type {HTMLElement} */ (e.target).closest('.dv-col, .dv-lk, .dv-gw') && sel) dismissSel();
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const r = getCanvasRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    } else { px -= e.deltaX; py -= e.deltaY; scheduleApply(); }
  }, { passive: false });
  const onResize = () => { if (!root.isConnected) return; canvasRectCache = null; fit(); };
  window.addEventListener('resize', onResize);

  function hashFor(s) {
    if (!s) return '#/devices';
    const seg = s.kind === 'studio' ? 'window' : s.kind;
    return `#/devices/${seg}/${encodeURIComponent(s.id)}`;
  }

  function applyRoute(rest) {
    if (!rest?.length) return;
    const kindMap = { machine: 'machine', rojo: 'rojo', project: 'rojo', window: 'studio', studio: 'studio', copy: 'copy' };
    const k = kindMap[rest[0]];
    const id = rest[1] ? decodeURIComponent(rest[1]) : null;
    if (k && id) selectThing(k, id, { fromRoute: true });
  }

  /** Whether the open panel shows a Last action (it reads the activity log). */
  function wantsActivity() {
    return sel?.kind === 'machine' || sel?.kind === 'studio' || sel?.kind === 'copy';
  }

  /** The activity log's calls, read at once when a panel that shows its Last action opens. */
  async function loadActivity() {
    const act = await get('/activity?kind=call').catch(() => null);
    if (!alive || !wantsActivity() || !act?.entries) return;
    activityEntries = act.entries;
    draw();
  }

  function selectThing(kind, id, { fromRoute = false, prev = null } = {}) {
    // A second click closes the panel, only when it shows: a click never ends up doing nothing (the user 2026-12-08).
    if (!fromRoute && sel?.kind === kind && sel?.id === id && panelEl.childElementCount) { dismissSel(); return; }
    sel = { kind, id, picker: null, publish: undefined, restart: null, ask: null, busy: null, said: null, prev };
    if (!fromRoute) {
      const target = hashFor(sel);
      panelRoute(target, { open: true });
    }
    if (kind === 'rojo') projPanel.open(id); else projPanel.close();
    lastPanelSig = '';
    draw();
    if (wantsActivity()) void loadActivity();
    requestAnimationFrame(() => {
      const live = scene.querySelector('.dv-col.sel, .dv-row.sel')?.closest('.dv-col') ?? null;
      if (live) panIntoClearArea(live);
    });
    if (kind === 'studio' || kind === 'copy') {
      if (kind === 'studio' && id && (mayControl(id) || can('devices.canPublish'))) void loadPublish(id);
    }
  }

  function dismissSel() {
    sel = null;
    projPanel.close();
    panelRoute('#/devices', { open: false });
    lastPanelSig = '';
    draw();
  }

  const onSubroute = (e) => {
    const r = e.detail;
    if (r?.tab === 'devices') {
      if (!r.rest?.length) { sel = null; lastPanelSig = ''; draw(); }
      else applyRoute(r.rest);
    }
  };
  window.addEventListener('rag:subroute', onSubroute);

  const onKey = (e) => {
    if (!root.isConnected) return;
    if (e.key === 'Escape' && sel && !document.querySelector('#overlay .scrim') && !document.querySelector('#jump .jump-scrim')) {
      if (sel.ask) { sel.ask = null; lastPanelSig = ''; draw(); }
      else if (sel.prev) { const p = sel.prev; selectThing(p.kind, p.id); }
      else dismissSel();
    }
  };
  document.addEventListener('keydown', onKey);

  /** Whether this dashboard may save, restart and close a window: any with devices.canControlStudios, else its own machine's. @param {string} id */
  const mayControl = (id) => can('devices.canControlStudios') || Boolean(data?.you?.device && String(id).startsWith(`${data.you.device}:`));

  // Data loading
  async function loadPublish(id) {
    try {
      const out = await get(`/studio-action/check?id=${encodeURIComponent(id)}`);
      if (sel?.kind === 'studio' && sel.id === id) { sel.publish = out?.publish ?? { off: null }; sel.restart = out?.restart ?? null; lastPanelSig = ''; draw(); }
    } catch { /* ignore */ }
  }

  async function refresh() {
    try {
      // The activity log only while a panel shows its Last action (a machine, a window or a copy), and only its calls:
      // the whole log every 3 s for one line was most of this page's traffic.
      const [m, act, su] = await Promise.all([
        getShared('/devices-map'),
        wantsActivity() ? get('/activity?kind=call').catch(() => null) : null,
        can('devices.canManageMachines') && !setupDone ? get('/setup').catch(() => null) : null,
      ]);
      data = m; error = null; hasFreshData = true;
      if (su !== null) {
        setup = su;
        if (su.hidden || su.complete) setupDone = true;
      }
      drawSetup();
      activityEntries = wantsActivity() ? act?.entries ?? activityEntries : [];
      if (sel && (sel.kind === 'copy' || sel.kind === 'studio')) {
        if (sel.kind === 'copy' && String(sel.id).startsWith('copy:')) {
          const promoted = (data.testCopies ?? []).find((c, i) => c.target && copyId({ ...c, target: '' }, c.machine, i) === sel.id);
          if (promoted?.target) {
            sel.id = promoted.target;
          }
        }
        // A restart's closed window stays selectable while the gateway lists the restart (the user 2026-12-08).
        const exists = (data.studios ?? []).some((s) => s.id === sel.id) || Boolean(findCopy(data, sel.id)) || (data.restarting ?? []).some((/** @type {*} */ r) => r.id === sel.id) || blenderIsOpen(data, sel.id);
        if (!exists) { dismissSel(); return; }
      }
      ctx.read?.(true);
    } catch (e) {
      error = e?.status === 401 ? 'Open the dashboard from the app to see your machines.' : 'Could not read machines.';
      ctx.read?.(false);
    }
    if (!alive) return;
    if (sel?.kind === 'rojo' && data) { projPanel.setData({ map: data }); projPanel.tick(); }
    draw({ polled: true });
  }

  // Actions
  async function runStudioAction(id, action, { saveFirst = false, confirmed = false, stopPlaytest = false, displayName = 'window' } = {}) {
    if (!sel || sel.id !== id) return;
    sel.ask = null; sel.said = null;
    const steps = saveFirst ? ['save', action] : [action];
    for (const step of steps) {
      sel.busy = step; lastPanelSig = ''; draw();
      try {
        const out = step === 'stop'
          ? await post('/studios/close', { target_studio_id: id, ...(confirmed ? { confirm: true } : {}) })
          : await post('/studio-action', { id, action: step, ...(stopPlaytest ? { stop_playtest: true } : {}) });
        if (!sel || sel.id !== id) return;
        if (step === 'stop') {
          showToast(`Closed ${displayName}`);
          notifyShell();
          dismissSel();
          void refresh();
          return;
        }
        if (step === 'restart' && out.target_studio_id) sel.id = out.target_studio_id;
        showToast(out.message || 'Done');
      } catch (e) {
        if (!sel || sel.id !== id) return;
        if (step === 'stop' && e?.status === 409 && e?.body?.needsConfirm) {
          sel.ask = { kind: 'stop', win: e.body.window ?? null };
          break;
        }
        // A playtest started since the map was read: ask before Save or Publish stops it.
        if (e?.body?.needsConfirm && e.body.reason === 'playtest_running') {
          sel.ask = { kind: step, then: step === action ? null : action, playing: true };
          break;
        }
        // Roblox busy (a publish) or other studio action failure: calm plain text; the raw details are in Activity.
        const err = describeError(e, 'That did not work.');
        sel.said = e?.body?.busy
          ? { ok: false, calm: true, retry: step, text: err.text }
          : { ok: false, calm: Boolean(err.technical), text: step === 'stop' ? closeErrorText(e) : err.text };
        break;
      }
    }
    if (sel) { sel.busy = null; lastPanelSig = ''; draw(); }
    void refresh();
  }

  /** Stops a Blender job (POST /api/blender/stop). @param {string} id its row @param {string} job */
  async function stopBlender(id, job) {
    if (!sel || sel.id !== id) return;
    sel.ask = null; sel.said = null; sel.busy = 'stop'; lastPanelSig = ''; draw();
    try {
      await post('/blender/stop', { job });
      showToast('Stopped the Blender job');
    } catch (e) {
      if (sel?.id === id) sel.said = { ok: false, text: humanError(e, 'Could not stop it.') };
    }
    if (sel?.id === id) { sel.busy = null; lastPanelSig = ''; draw(); }
    await refresh();
  }

  /** Installs, updates or removes old Blenders on a machine (blenderPost); its row says how it goes. @param {string} machineId @param {*} offer its blenderOffer */
  async function installBlender(machineId, offer) {
    const k = `${machineId}|install`;
    if (playtestSaid.get(k)?.busy) return;
    playtestSaid.set(k, { busy: true }); lastPanelSig = ''; draw();
    try {
      await post(blenderPost(machineId, offer), {});
      await refresh();
      playtestSaid.delete(k);
    } catch (e) { playtestSaid.set(k, { error: humanError(e, blenderFailed(offer)) }); }
    lastPanelSig = ''; draw();
  }

  /** Re-check sign-in: asks the machine now (POST /machines/:id/sign-in/check) and says what it found. */
  async function recheckSignIn(machineId) {
    if (!sel || sel.kind !== 'machine' || sel.id !== machineId) return;
    sel.busy = 'sign-in'; lastPanelSig = ''; draw();
    try {
      const out = await post(`/machines/${encodeURIComponent(machineId)}/sign-in/check`, {});
      showToast(out?.text || 'Checked');
    } catch (e) {
      showToast(humanError(e, 'Could not check the sign-in.'));
    }
    if (sel && sel.id === machineId) { sel.busy = null; lastPanelSig = ''; draw(); }
    await refresh();
  }

  /** A machine issue's fix result, by "<machine>:<issue key>": {busy} while it runs, then {text, bad}. */
  const fixSaid = new Map();
  /**
   * The machine panel's Mode rows, by `${machine}|${rule}`: a save on its way ({busy, value}: the panel shows that
   * value until the map has been read again) or its refusal ({error}).
   * @type {Map<string, {busy?: boolean, value?: *, error?: string}>}
   */
  const playtestSaid = new Map();

  /**
   * A machine's Mode, Test copies at once or Places agents can't open from its panel (the user 2026-12-15: "have a playtests thing here
   * so you can enable / disable playtests and change the amounts for each device"): the same POST /api/settings the
   * Settings page writes (its checks, its History entry, its Undo), so either place shows the other's change.
   * The panel shows the new value from the click until the map has been read again, so nothing dims or snaps back
   * meanwhile; a refusal puts the map's value back with its line.
   * @param {string} machineId @param {string} rule @param {*} value
   */
  async function savePlaytestSetting(machineId, rule, value) {
    const k = `${machineId}|${rule}`;
    if (playtestSaid.get(k)?.busy) return;
    playtestSaid.set(k, { busy: true, value }); lastPanelSig = ''; draw();
    /** @type {string|null} */
    let refused = null;
    /** @type {*} */
    let change = null; // the change this save made (POST /settings answers it), so Undo never touches another one
    try {
      change = (await post('/settings', { rule, scope: 'machine', target: machineId, value }))?.change ?? null;
    } catch (e) {
      refused = humanError(e, 'Could not save setting.').replace(/^rule [\w.]+: /, '');
    }
    if (refused !== null) { playtestSaid.set(k, { error: refused }); lastPanelSig = ''; draw(); return; }
    // Saved. Nothing from here on may say otherwise: the toast and the next read of the map are best effort (a read
    // that fails leaves the panel to the next poll).
    try {
      notifyShell();
      showToast(`Saved ${PLAYTEST_RULES[rule] ?? rule}`, change?.id ? { undo: () => { void post('/settings/revert', { id: change.id }).then(() => refresh(), (e) => showToast(humanError(e, 'Could not undo it.'))); } } : {});
      await refresh();
    } catch { /* saved all the same */ }
    playtestSaid.delete(k);
    lastPanelSig = ''; draw();
  }
  /**
   * A machine issue's fix button (1fdff27): turnOnMcp → POST /machines/:id/studio-mcp {on: true};
   * updateApp → POST /machines/:id/app-update (the hub readies its version; the app installs it itself).
   * The answer's text replaces the issue's line; a refusal (409) says why and the button goes.
   * @param {string} machineId @param {{key: string, fix: string|null}} it
   */
  async function runMachineFix(machineId, it) {
    const k = `${machineId}:${it.key}`;
    if (fixSaid.get(k)?.busy) return;
    fixSaid.set(k, { busy: true }); lastPanelSig = ''; draw();
    try {
      const res = it.fix === 'turnOnMcp'
        ? await post(`/machines/${encodeURIComponent(machineId)}/studio-mcp`, { on: true })
        : await post(`/machines/${encodeURIComponent(machineId)}/app-update`, {});
      fixSaid.set(k, { text: res?.text || (it.fix === 'turnOnMcp' ? 'Studio MCP is on.' : 'The update is ready.'), bad: false });
      notifyShell();
    } catch (e) {
      fixSaid.set(k, { text: humanError(e, it.fix === 'turnOnMcp' ? 'Could not turn on Studio MCP.' : 'Could not ready the update.'), bad: true });
    }
    lastPanelSig = ''; draw();
    void refresh();
  }

  /** Reconnect a dropped sync from its window's panel: one click, where the user looks (2026-12-06). @param {string} projectId @param {string} studioId */
  async function reconnectSync(projectId, studioId) {
    if (!sel) return;
    sel.busy = 'reconnect'; sel.said = null; lastPanelSig = ''; draw();
    try {
      await post(`/rojo/projects/${encodeURIComponent(projectId)}/sync`, { action: 'move', target_studio_id: studioId });
      showToast('Syncing');
      notifyShell();
    } catch (e) {
      if (sel) sel.said = { ok: false, calm: true, text: humanError(e, 'Could not reconnect the sync.') };
    }
    if (sel) { sel.busy = null; lastPanelSig = ''; draw(); }
    await refresh();
  }

  /** The Get started card: hidden once dismissed or every step is done. */
  function drawSetup() {
    const show = Boolean(setup && !setup.hidden && !setup.complete);
    const sig = JSON.stringify(show ? [setup.steps.map((x) => [x.id, x.done, x.line, x.action?.kind]), setupBusy] : null);
    if (sig === setupSig) return;
    setupSig = sig;
    setupEl.hidden = !show;
    if (!show) { render(setupEl, null); return; }
    const hide = async () => {
      setupBusy = true; drawSetup();
      try { setup = await post('/setup/hidden', { hidden: true }); setupDone = Boolean(setup?.hidden || setup?.complete); } catch (e) { showToast(humanError(e, 'Could not hide it.')); }
      setupBusy = false; drawSetup();
    };
    const turnOn = async (/** @type {*} */ a) => {
      setupBusy = true; drawSetup();
      try { const out = await post(`/machines/${encodeURIComponent(a.machine)}/studio-mcp`, { on: true }); showToast(out?.text ?? 'Turned on.'); } catch (e) { showToast(humanError(e, 'Could not turn it on.')); }
      setupBusy = false; void refresh();
    };
    render(setupEl, [
      h('header', null,
        h('h2', null, 'Get started'),
        h('span', { class: 'dv-setup-n' }, `${setup.done} of ${setup.total}`),
        h('button', { class: 'btn small ghost', disabled: setupBusy, onclick: hide }, 'Hide')),
      h('ol', null, setup.steps.map((/** @type {*} */ st) => h('li', { class: st.done ? 'done' : null },
        h('button', { class: 'dv-setup-row', disabled: st.done || !st.where, onclick: () => ctx.navigate(st.where) },
          h('span', { class: 'dv-setup-mark' }, st.done ? icon('check') : null),
          h('span', { class: 'dv-setup-txt' },
            h('span', { class: 'dv-setup-t' }, st.title, st.optional && !st.done ? h('span', { class: 'dv-setup-opt' }, 'optional') : null),
            st.done ? null : h('span', { class: 'dv-setup-l' }, st.line))),
        st.action && !st.done ? h('button', { class: 'btn small', disabled: setupBusy, onclick: () => void turnOn(st.action) }, st.action.label) : null))),
    ]);
  }

  /** Toggles .sel and .hi in O(1) using direct element indexes — zero querySelectorAll scans on click. */
  function syncSelectionClasses() {
    const nextSelEl = sel
      ? (sel.kind === 'machine' ? colElsById.get(sel.id) : rowElsByKey.get(`${sel.kind}:${sel.id}`)) ?? null
      : null;
    if (activeSelEl !== nextSelEl) {
      activeSelEl?.classList.remove('sel');
      nextSelEl?.classList.add('sel');
      activeSelEl = nextSelEl;
    }
    const nextHiEls = sel
      ? (sel.kind === 'rojo' ? syncElsByFrom.get(sel.id) : (sel.kind === 'studio' || sel.kind === 'copy') ? syncElsByTo.get(sel.id) : null) ?? []
      : [];
    if (activeHiEls !== nextHiEls) {
      for (let i = 0; i < activeHiEls.length; i++) activeHiEls[i].classList.remove('hi');
      for (let i = 0; i < nextHiEls.length; i++) nextHiEls[i].classList.add('hi');
      activeHiEls = nextHiEls;
    }
  }

  /** The box in the panel the user is in, or null. @returns {HTMLInputElement|null} */
  const typingIn = () => {
    const el = /** @type {*} */ (document.activeElement);
    return el && panelEl.contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ? el : null;
  };

  /**
   * @param {{polled?: boolean}} [o] polled: a read of the map, not something the user did. It never rebuilds the panel
   *   under the user's typing, as on Keys: the panel's next change draws once the box is left.
   */
  function draw({ polled = false } = {}) {
    const now = Date.now();
    const minuteBucket = Math.floor(now / 60000);
    let model = null;
    let mapSig = '';
    if (data === memoModelData && error === memoModelError && minuteBucket === memoModelMin) {
      model = memoModelVal;
      mapSig = memoMapSigVal;
    } else {
      model = data ? buildModel(data, now) : null;
      mapSig = JSON.stringify([
        error,
        model?.gateway?.port,
        model?.columns.map((c) => [
          c.id, c.label, c.hub, c.laptop, c.state, c.link?.state,
          linkText(c.machine.reach),
          c.groups.map((g) => [
            g.key, g.name, g.count,
            g.rows.map((r) => [
              r.kind, r.id, r.name, r.status?.word, r.status?.tone, r.status?.key, r.status?.state,
              r.holder, r.holderLabel, r.holds?.length ?? 0, r.holdsNames, Boolean(r.syncDown), Boolean(r.reference),
              r.from, r.studio?.playMode, r.studio?.heldBy?.state,
            ]),
          ]),
        ]),
        model?.syncs,
      ]);
      memoModelData = data;
      memoModelError = error;
      memoModelMin = minuteBucket;
      memoModelVal = model;
      memoMapSigVal = mapSig;
    }
    // The list says how long ago in words, so it is drawn again each minute; the map says none.
    if (phoneMq.matches) mapSig = `${minuteBucket} ${mapSig}`;
    const selMachine = sel?.kind === 'machine' ? (data?.machines ?? []).find((x) => x.id === sel.id) : null;
    const panelExtra = sel?.kind === 'machine'
      ? [
        selMachine?.studioAccount, selMachine?.reach, selMachine?.signIn,
        selMachine?.load?.cpuPercent, selMachine?.load?.memoryPercent, selMachine?.blender,
        selMachine?.mode, selMachine?.agentsMayOpen, selMachine?.testCopiesMax, selMachine?.placesAgentsCantOpen, data?.you?.mayChange, data?.you?.mayChangeOthers, data?.you?.permissions,
        [...fixSaid.entries()].filter(([k]) => k.startsWith(`${sel.id}:`)),
        [...playtestSaid.entries()].filter(([k]) => k.startsWith(`${sel.id}|`)),
      ]
      : sel?.kind === 'studio' || sel?.kind === 'copy'
        ? [(data?.studios ?? []).find((x) => x.id === sel.id)?.place, (data?.rojo ?? []).map((r) => [r.project, r.syncDown?.tries, r.syncDown?.retrying, r.syncDown?.waitingPlay, r.syncing?.target_studio_id])]
        : null;
    const panelSig = JSON.stringify([mapSig, hasFreshData, sel?.kind, sel?.id, sel?.busy, sel?.ask, sel?.said, sel?.publish, sel?.restart, sel?.picker?.holder?.target_studio_id, sel?.picker?.windows?.length, panelExtra, listSig(activityEntries), projPanel.sig()]);
    if (mapSig === lastMapSig && panelSig === lastPanelSig) return;
    const mapChanged = mapSig !== lastMapSig;
    lastMapSig = mapSig;
    lastPanelSig = panelSig;
    if (!model) {
      colElsById.clear(); rowElsByKey.clear(); syncElsByFrom.clear(); syncElsByTo.clear();
      activeSelEl = null; activeHiEls = [];
      render(phoneMq.matches ? phoneList : scene, h(phoneMq.matches ? 'li' : 'div', { class: 'empty' }, error ?? 'Loading…'));
      root.classList.remove('panel-open');
      return;
    }
    if (phoneMq.matches) {
      if (openSelected(model) || mapChanged) drawPhone(model); else syncSelectionClasses();
    } else if (mapChanged) {
      render(phoneList, null);
      drawMap(model);
      if (!fittedOnce) requestAnimationFrame(fit);
    } else {
      syncSelectionClasses();
    }
    const box = typingIn();
    if (box && polled) { lastPanelSig = ''; return; }
    const at = box ? { value: box.value, start: box.selectionStart, end: box.selectionEnd } : null;
    drawOverlayPanel(model);
    // Another save of the user's finished while they type the next one: the redrawn box keeps their text and caret.
    const again = box && at ? /** @type {HTMLInputElement|null} */ (panelEl.querySelector(`input[aria-label="${CSS.escape(box.getAttribute('aria-label') ?? '')}"]`)) : null;
    if (again && at && !again.disabled) { again.value = at.value; again.focus({ preventScroll: true }); again.setSelectionRange(at.start, at.end); }
  }

  const phoneLib = { rowProblem, rowLevel, rightMarks, statusBadge, emptyCardText, linkText, minutesLeft };

  /** Shows the lists of the machine whose row is picked, so the row is there once its panel closes. @param {*} model @returns {boolean} whether that opened one */
  function openSelected(model) {
    openOnPhone ??= new Set(model.columns.length === 1 ? [model.columns[0].id] : []);
    if (!sel || sel.kind === 'machine') return false;
    const owner = model.columns.find((c) => c.groups.some((g) => g.rows.some((r) => r.kind === sel?.kind && r.id === sel?.id)));
    if (!owner || openOnPhone.has(owner.id)) return false;
    openOnPhone.add(owner.id);
    return true;
  }

  /** The machines as a list, in the place it was scrolled to. @param {*} model @param {string|null} [focus] the machine whose show/hide button was pressed */
  function drawPhone(model, focus = null) {
    colElsById.clear(); rowElsByKey.clear(); syncElsByFrom.clear(); syncElsByTo.clear();
    activeSelEl = null; activeHiEls = [];
    render(scene, null);
    const top = phoneEl.scrollTop;
    render(phoneList, phoneOrder(model.columns, (c) => phoneCard(c, phoneLib).level).map((c) => {
      const el = phoneMachine(c, {
        open: Boolean(openOnPhone?.has(c.id)), sel, lib: phoneLib, rowEls: rowElsByKey,
        onOpen: (kind, id) => selectThing(kind, id),
        onToggle: () => {
          if (!openOnPhone?.delete(c.id)) openOnPhone?.add(c.id);
          drawPhone(memoModelVal ?? model, c.id);
        },
      });
      colElsById.set(c.id, el);
      return el;
    }));
    phoneEl.scrollTop = top;
    if (focus) /** @type {HTMLElement|null|undefined} */ (colElsById.get(focus)?.querySelector('.dv-mcard-tog'))?.focus({ preventScroll: true });
    syncSelectionClasses();
  }

  function drawMap(model) {
    colElsById.clear(); rowElsByKey.clear(); syncElsByFrom.clear(); syncElsByTo.clear();
    activeSelEl = null; activeHiEls = [];
    // Where the gateway listens, grey under its name (the user 2026-12-07: "the gateway showed localhost:port underneath").
    const gwPort = model.gateway?.port;
    const gwNode = h('div', { class: `dv-gw${gwPort ? ' two' : ''}` }, icon('hub'),
      h('div', { class: 'gwt' }, h('span', { class: 'nm' }, 'Gateway'), gwPort ? h('span', { class: 'addr' }, `localhost:${gwPort}`) : null));
    let at = 0;
    const cols = h('div', { class: 'dv-cols' }, mapRows(model.columns.length).map((size) => h('div', { class: 'dv-colrow' }, model.columns.slice(at, at += size).map((c) => mapColumn(c)))));
    const wires = svg('svg', { class: 'dv-wires', width: 1, height: 1 });
    const pills = h('div', { class: 'dv-pills' });
    render(scene, gwNode, cols, wires, pills);
    const drawWires = () => wire(model, gwNode, cols, wires, pills);
    drawWires();
    syncSelectionClasses();
    if (document.fonts && document.fonts.status !== 'loaded') {
      document.fonts.ready.then(() => { if (scene.contains(gwNode)) drawWires(); });
    }
  }

  function mapColumn(c) {
    const st = c.state;
    const isSel = Boolean(sel && sel.id && c.id && sel.kind === 'machine' && sel.id === c.id);
    // The whole card opens the machine (the user: "make the whole thing the button, not just the top"): a click anywhere on
    // it that no row takes opens its side panel; each row's own click stops there. The header stays the card's one
    // keyboard stop (a real button, so no button sits inside another); its click bubbles up to the card's.
    const colEl = h('div', {
      class: `dv-col lv-${st.level}${st.offline ? ' off' : ''}${isSel ? ' sel' : ''}`, 'data-machine': c.id,
      onclick: () => selectThing('machine', c.id),
    },
      h('div', { class: `dv-mhead-wrap${st.pairAgain ? ' pair-again' : ''}` },
        h('button', { class: 'dv-mhead', 'aria-label': `${c.label}: details` },
        h('div', { class: 'r1' },
          icon(c.laptop ? 'laptop' : 'monitor'),
          h('span', { class: 'nm' }, c.label),
          c.hub ? h('span', { class: 'tag rt' }, 'Hub') : null,
          // Its level: one icon, no words (the user 2026-12-07: "just do colored icons and change the color of the stroke").
          st.problems[0] ? problemIcon(st.problems[0].key, st.problems[0].level) : levelIcon(st.level)),
        st.level === 'fine' && st.sub ? h('div', { class: 'r2' }, st.sub) : null)),
      h('div', { class: 'dv-mbody' },
        c.groups.length ? c.groups.map((g) => h('div', { class: 'dv-group' },
          // At its limit the count stays grey: nothing for the user to do, the next copy waits its turn (calm UI, the user 2026-12-07 "why does this say 2/2").
          h('div', { class: 'dv-ghead' }, h('span', null, g.name), g.count ? h('span', { class: 'dv-gcount' }, g.count) : null),
          g.rows.map((r) => mapRow(r))))
          : st.level === 'fine' ? h('div', { class: 'dv-none' }, emptyCardText(c.machine, st)) : null));
    colElsById.set(c.id, colEl);
    if (isSel) activeSelEl = colEl;
    return colEl;
  }

  function mapRow(r) {
    const tone = r.status?.tone ?? 'plain';
    const isSel = Boolean(sel && sel.id && r.id && sel.kind === r.kind && sel.id === r.id);
    const level = rowLevel(r.status);
    const badge = level === 'fine' ? statusBadge(r.status) : rowProblemIcon(r.status);

    if (r.kind === 'rojo') {
      const btn = h('button', {
        class: `dv-row pj ${level === 'needs' || level === 'critical' ? level : r.holder && !r.syncDown ? 'use' : 'idle'}${isSel ? ' sel' : ''}`,
        'data-row': `rojo:${r.id}`,
        'data-sel-kind': 'rojo',
        'data-sel-id': r.id,
        onclick: (e) => { e.stopPropagation(); selectThing('rojo', r.id); },
      }, icon('folder'), h('span', { class: 'nm' }, r.name), badge ? h('span', { class: 'r' }, badge) : null);
      rowElsByKey.set(`rojo:${r.id}`, btn);
      if (isSel) activeSelEl = btn;
      // No hover buttons (the user 2026-12-07: "remove all buttons on hover"): a click opens the side panel, where the actions are.
      return h('div', { class: 'dv-row-wrap' }, btn);
    }

    const cls = level === 'needs' || level === 'critical' ? level : tone === 'use' ? 'use' : r.holds?.length && !r.syncDown ? 'sync' : tone === 'idle' ? 'idle' : '';
    const kindKey = r.kind === 'copy' ? 'copy' : 'studio';
    const fromText = r.from ?? '';
    // In Play (the user 2026-12-07: "as a status symbol on the right"): a grey play mark in the status slot, in place of the
    // in-use or timer mark; a problem's icon stays beside it, rightmost.
    const rightIcon = rightMarks(r.studio, r.status);
    const rowTarget = r.kind === 'copy' ? r.target : r.id;
    const btn = h('button', {
      class: `dv-row ${cls}${r.kind === 'copy' && !r.reference ? ' copy' : ''}${fromText ? ' from' : ''}${isSel ? ' sel' : ''}`,
      'data-row': r.branch ? `test:${r.id}` : rowTarget ? `studio:${rowTarget}` : `copy:${r.id}`,
      'data-sel-kind': kindKey,
      'data-sel-id': r.id,
      // Never dead (the user 2026-12-08): a restarting row opens its panel too.
      onclick: (e) => { e.stopPropagation(); selectThing(kindKey, r.opens ?? r.id); },
    },
    r.branch ? icon('user') : r.kind === 'copy' && !r.reference ? h('span', { class: 'ic' }, icon(r.blender ? 'blender' : 'flask')) : icon('studio'),
    fromText ? h('span', { class: 'nm2' }, h('span', { class: 'nm' }, r.name), h('span', { class: 'from' }, fromText)) : h('span', { class: 'nm' }, r.name),
    rightIcon.length ? h('span', { class: 'r' }, rightIcon) : null);
    rowElsByKey.set(`${kindKey}:${r.id}`, btn);
    if (isSel) activeSelEl = btn;

    return h('div', { class: `dv-row-wrap${r.branch ? ' dv-kid' : ''}` }, btn);
  }

  /**
   * The panel of a restart whose window is closed: its name and machine, one banner ("Restarting · 40 s", grey, or red
   * "Didn't reopen" with why), and where to look (Activity). @param {*} row a restartingRow
   */
  /** A machine's fact icon: a laptop or a desktop, as its card on the map. @param {string} id */
  function machineKind(id) {
    return machineIconName((data?.machines ?? []).find((/** @type {*} */ x) => x.id === id)) === 'laptop' ? 'laptop' : 'machine';
  }

  function restartPanel(row) {
    const rs = row.restart;
    const issue = restartIssue(rs);
    const lv = problemOf(issue.key).level;
    const mLabel = machineName((data?.machines ?? []).find((/** @type {*} */ x) => x.id === rs.machine)?.label, rs.machine);
    return [
      panelHead({ pic: 'studio', title: row.name, meta: [{ kind: machineKind(rs.machine), text: mLabel, label: 'Machine', onclick: () => selectThing('machine', rs.machine) }], onClose: dismissSel }),
      h('div', { class: 'dv-pbody' },
        h('div', { class: `dv-banner lv-${lv}`, 'data-issue': issue.key },
          icon(problemOf(issue.key).icon, 'dv-bic'),
          h('div', { class: 'dv-banner-t' }, h('b', null, issue.title, issue.since ? h('span', { class: 'dv-alert-since' }, ` · ${ago(issue.since)}`) : null),
            issue.line ? h('div', { class: 'muted' }, issue.line) : null)),
        h('button', { class: 'tcard-link', onclick: () => ctx.jumpTo(`#/activity?machine=${encodeURIComponent(rs.machine)}`, { fromLabel: `${row.name} · Devices`, fromHash: hashFor(sel) }) }, 'View in Activity ›')),
    ];
  }

  /** The panel of a Blender no job started: its file, machine, version and how long it is open. @param {*} row an openBlenderRow */
  function openBlenderPanel(row) {
    const m = (data?.machines ?? []).find((/** @type {*} */ x) => x.id === row.machine);
    const up = Date.parse(row.openThere.startedAt ?? '');
    const prev = sel?.prev;
    return [
      panelHead({
        pic: 'blender', title: row.name, onClose: dismissSel,
        meta: [
          prev ? { kind: 'back', text: 'Back', onclick: () => selectThing(prev.kind, prev.id) } : null,
          Number.isFinite(up) ? { kind: 'age', text: uptimeText((Date.now() - up) / 1000), label: 'Up' } : null,
          { kind: machineKind(row.machine), text: machineName(m?.label, row.machine), label: 'Machine', onclick: () => selectThing('machine', row.machine, { prev: { kind: 'copy', id: row.id } }) },
          row.openThere.version ? { ic: 'blender', text: `Blender ${row.openThere.version}`, label: 'Runs in' } : null,
        ],
      }),
    ];
  }

  /** A Blender job's panel: what it is for, its machine, Blender, slots and time, and Stop. @param {*} row a blenderRow */
  function blenderPanel(row) {
    const { copy: c, id } = row;
    const m = (data?.machines ?? []).find((/** @type {*} */ x) => x.id === c.machine);
    const up = c.blender?.state === 'running' ? uptimeText((Date.now() - Date.parse(c.openedAt)) / 1000) : null;
    const asking = sel?.ask?.kind === 'stop-blender';
    const askStop = (/** @type {boolean} */ on) => { if (!sel) return; sel.ask = on ? { kind: 'stop-blender' } : null; sel.said = null; lastPanelSig = ''; draw(); };
    const prev = sel?.prev;
    return [
      panelHead({
        pic: 'blender', title: row.name, onClose: dismissSel,
        meta: [
          prev ? { kind: 'back', text: 'Back', onclick: () => selectThing(prev.kind, prev.id) } : null,
          up ? { kind: 'age', text: up, label: 'Up' } : null,
          { kind: machineKind(c.machine), text: machineName(m?.label, c.machine), label: 'Machine', onclick: () => selectThing('machine', c.machine, { prev: { kind: 'copy', id } }) },
          { ic: 'blender', text: row.from, label: 'Runs in' },
        ],
        below: can('devices.canControlStudios') || c.machine === data?.you?.device
          ? [h('div', { class: 'ph-acts' }, h('button', { class: 'btn small', disabled: Boolean(sel?.busy) || asking, onclick: () => askStop(true) }, icon('stop'), sel?.busy ? 'Stopping…' : 'Stop'))] : [],
      }),
      h('div', { class: 'dv-pbody' },
        asking ? h('div', { class: 'inline-ask' },
          h('p', null, h('b', null, 'Stop this Blender job?'), ' Its agent is told. What it wrote so far is kept.'),
          h('div', { class: 'inline-ask-b' },
            h('button', { class: 'btn small danger', onclick: () => void stopBlender(id, c.blender.job) }, 'Stop job'),
            h('button', { class: 'btn small', onclick: () => askStop(false) }, 'Keep'))) : null,
        sel?.said ? h('div', { class: 'dv-pt-err', role: 'alert' }, problemIcon('actionFailed'), sel.said.text) : null,
        h('button', { class: 'tcard-link', onclick: () => ctx.jumpTo(`#/activity?machine=${encodeURIComponent(c.machine)}`, { fromLabel: `${row.name} · Devices`, fromHash: hashFor(sel) }) }, 'View in Activity ›')),
    ];
  }

  function wire(model, gwNode, cols, wires, pills) {
    const off = (el) => {
      let x = 0; let y = 0; let n = el;
      while (n && n !== scene) { x += n.offsetLeft; y += n.offsetTop; n = n.offsetParent; }
      return { x, y, w: el.offsetWidth, h: el.offsetHeight };
    };
    // Phase 1: Batch ALL layout reads before ANY DOM writes to avoid forced synchronous reflow thrashing.
    const sceneW = scene.offsetWidth;
    const sceneH = scene.offsetHeight;
    const g = off(gwNode);
    const rowEls = [...cols.children];
    const colEls = rowEls.flatMap((el) => [...el.children]);
    const cards = colEls.map(off);
    /** Each card's row of the map, and where that row's cards end. */
    const rowOf = rowEls.flatMap((el, i) => [...el.children].map(() => i));
    const rowCards = rowEls.map((_, i) => cards.filter((_c, j) => rowOf[j] === i));
    const rowEnd = rowCards.map((list) => list.reduce((m, c) => Math.max(m, c.y + c.h), 0));
    const cardOf = (r) => cards.findIndex((c) => r.x >= c.x && r.x <= c.x + c.w && r.y >= c.y && r.y <= c.y + c.h);
    const n = colEls.length;
    const step = n > 1 ? Math.min(52, (g.w - 40) / (n - 1)) : 0;

    // Index data-row elements once instead of calling scene.querySelector twice per sync.
    /** @type {Map<string, HTMLElement>} */
    const rowByAttr = new Map();
    if (model.syncs.length) {
      for (const el of scene.querySelectorAll('[data-row]')) {
        const k = el.getAttribute('data-row');
        if (k) rowByAttr.set(k, /** @type {HTMLElement} */ (el));
      }
    }
    const items = [];
    for (const s of model.syncs) {
      const from = rowByAttr.get(`rojo:${s.from}`);
      const to = rowByAttr.get(`studio:${s.to}`);
      if (!from || !to) continue;
      const a = off(from); const b = off(to);
      const ca = cardOf(a); const cb = cardOf(b);
      items.push({ s, a, b, ca, cb, same: ca === cb, lane: 0, gap: 0, span: Math.abs((b.y + b.h / 2) - (a.y + a.h / 2)) });
    }

    const cardLanes = new Map();
    for (const it of items) {
      if (!it.same) continue;
      const key = it.ca;
      let list = cardLanes.get(key);
      if (!list) { list = []; cardLanes.set(key, list); }
      list.push(it);
    }
    for (const list of cardLanes.values()) {
      const gap = list.length > 1 ? Math.min(SYNC_LANE_GAP, SYNC_LANE_ROOM / (list.length - 1)) : 0;
      list.sort((p, q) => p.span - q.span).forEach((it, i) => { it.lane = i; it.gap = gap; });
    }
    // Arrows between cards: those that would cross a card detour under the cards, one lane each, the shortest run
    // innermost (so nested detours never cross); the scene grows at the bottom to hold their lanes.
    const routeOf = (it, lane = 0) => (rowOf[it.ca] === rowOf[it.cb] ? syncRoute(it.a, it.b, rowCards[rowOf[it.ca]], lane)
      : syncRowRoute(it.a, it.b, cards[it.ca], cards[it.cb], rowEnd[Math.min(rowOf[it.ca], rowOf[it.cb])] + SYNC_DETOUR_BELOW + lane * SYNC_LANE_GAP));
    const detours = items.filter((x) => !x.same && routeOf(x).detour)
      .sort((p, q) => Math.abs(p.b.x - p.a.x) - Math.abs(q.b.x - q.a.x));
    detours.forEach((it, i) => { it.lane = i; });

    // Phase 2: Build fragments off-DOM and apply all writes together.
    const wireFrag = document.createDocumentFragment();
    const pillFrag = document.createDocumentFragment();
    for (let i = 0; i < n; i++) {
      const c = model.columns[i];
      if (!c.link) continue;
      const b = cards[i];
      // Left to right along the gateway card, so no two lines cross, whichever row their machines are in.
      const nth = cards.filter((o, j) => o.x + o.w / 2 < b.x + b.w / 2 || (o.x === b.x && j < i)).length;
      const sx = g.x + g.w / 2 + (nth - (n - 1) / 2) * step; const sy = g.y + g.h;
      const ex = b.x + b.w / 2; const ey = b.y;
      // To a lower row: down the gap between the cards above it, then to its card.
      const above = rowCards.slice(0, rowOf[i]);
      const top = above.length ? above[0][0].y : ey;
      const gaps = above.length ? above[above.length - 1].slice(1).map((c2, j) => (above[above.length - 1][j].x + above[above.length - 1][j].w + c2.x) / 2) : [];
      const gx = gaps.length ? gaps.reduce((p, q) => (Math.abs(q - ex) < Math.abs(p - ex) ? q : p)) : ex;
      const dy = Math.max(30, (top - sy) / 2);
      const down = above.length ? ` V ${rowEnd[rowOf[i] - 1]} C ${gx} ${(rowEnd[rowOf[i] - 1] + ey) / 2}, ${ex} ${(rowEnd[rowOf[i] - 1] + ey) / 2}, ${ex} ${ey - 7}` : '';
      const kind = c.link.state === 'inUse' ? 'u' : c.link.state === 'offline' ? 's off' : 's';
      wireFrag.append(svg('path', { class: kind, d: `M ${sx} ${sy} C ${sx} ${sy + dy}, ${gx} ${top - dy}, ${gx} ${top - (down ? 0 : 7)}${down}` }));
      wireFrag.append(svg('path', { class: c.link.state === 'inUse' ? 'ah-u' : 'ah-s', d: `M ${ex} ${ey} l -4.2 -7.2 h 8.4 z` }));
      // How it is reached, grey on the line's middle (brighter while in use); the port in its tooltip.
      const my = (sy + 3 * (sy + dy) + 3 * (top - dy) + top) / 8;
      const word = linkText(c.machine.reach);
      if (word) pillFrag.append(h('span', { class: `dv-lk${c.link.state === 'inUse' ? ' use' : ''}`, style: { left: `${(sx + gx) / 2}px`, top: `${my}px` } }, word));
    }
    syncElsByFrom.clear();
    syncElsByTo.clear();
    activeHiEls = [];
    const registerSyncEl = (s, node) => {
      let a = syncElsByFrom.get(s.from); if (!a) { a = []; syncElsByFrom.set(s.from, a); } a.push(node);
      let b = syncElsByTo.get(s.to); if (!b) { b = []; syncElsByTo.set(s.to, b); } b.push(node);
    };
    /** @type {{el: HTMLElement, x: number, y: number, lo: number, hi: number, w: number, h: number}[]} */
    const chips = [];
    for (const it of items) {
      const { s, a, b, same, lane, gap } = it;
      const hi = (sel?.kind === 'rojo' && sel.id === s.from) || ((sel?.kind === 'studio' || sel?.kind === 'copy') && sel.id === s.to);
      const syncAttrs = { 'data-sync-from': s.from, 'data-sync-to': s.to };
      let d; let mx; let my; let lo; let hiY;
      if (same) {
        const x = a.x + a.w; const y1 = a.y + a.h / 2; const y2 = b.y + b.h / 2;
        const X = x + SYNC_LANE_FIRST + lane * gap; const sg = y2 > y1 ? 1 : -1; const r = Math.min(8, Math.abs(y2 - y1) / 2);
        d = `M ${x + 3} ${y1} H ${X - r} Q ${X} ${y1} ${X} ${y1 + sg * r} V ${y2 - sg * r} Q ${X} ${y2} ${X - r} ${y2} H ${x + 7}`;
        mx = X; my = (y1 + y2) / 2; lo = Math.min(y1, y2) + r; hiY = Math.max(y1, y2) - r;
        const dot = svg('circle', { ...syncAttrs, cx: x, cy: y1, r: 3.2, class: `rojo-f${hi ? ' hi' : ''}` });
        const head = svg('path', { ...syncAttrs, class: `rojo-f${hi ? ' hi' : ''}`, d: `M ${x} ${y2} l 7.2 -4.2 v 8.4 z` });
        registerSyncEl(s, dot); registerSyncEl(s, head);
        wireFrag.append(dot, head);
      } else {
        const route = routeOf(it, lane);
        const { right, x1, y1, x2, y2 } = route;
        d = route.d; mx = route.chip.x; my = route.chip.y;
        // A detour's chip stays on its bottom run; a short curve's may slide along it.
        lo = route.detour ? my : Math.min(y1, y2); hiY = route.detour ? my : Math.max(y1, y2);
        const dot = svg('circle', { ...syncAttrs, cx: x1, cy: y1, r: 3.2, class: `rojo-f${hi ? ' hi' : ''}` });
        const head = svg('path', { ...syncAttrs, class: `rojo-f${hi ? ' hi' : ''}`, d: right ? `M ${x2} ${y2} l -7.2 -4.2 v 8.4 z` : `M ${x2} ${y2} l 7.2 -4.2 v 8.4 z` });
        registerSyncEl(s, dot); registerSyncEl(s, head);
        wireFrag.append(dot, head);
      }
      // A lease its window isn't confirming draws dashed (syncLink): pointed there, not syncing.
      const live = !s.link || s.link === 'connected';
      const line = svg('path', { ...syncAttrs, class: `rojo${hi ? ' hi' : ''}${live ? '' : ' pend'}`, d });
      registerSyncEl(s, line);
      wireFrag.append(line);
      // Its chip: a round grey R on its own arrow ("Syncing" in its tooltip), small enough for the gap between cards.
      const el = h('button', {
        ...syncAttrs,
        class: `dv-lk rojo dot${hi ? ' hi' : ''}`, style: { left: `${mx}px`, top: `${my}px` },
        'aria-label': live ? 'Syncing' : s.link === 'paused' ? 'Paused for Play' : 'Not syncing',
        onclick: (e) => { e.stopPropagation(); selectThing('rojo', s.project); },
      }, rojoMark(12));
      registerSyncEl(s, el);
      pillFrag.append(el);
      chips.push({ el, x: mx, y: my, lo, hi: hiY, w: 24, h: 24 });
    }
    placeSyncChips(chips);
    const padBottom = detours.length ? `${40 + SYNC_DETOUR_BELOW + detours.length * SYNC_LANE_GAP}px` : '';
    if (scene.style.paddingBottom !== padBottom) scene.style.paddingBottom = padBottom;
    const contentH = cards.reduce((m, c) => Math.max(m, c.y + c.h), g.y + g.h);
    const wireH = detours.length ? Math.max(sceneH, contentH + 40 + SYNC_DETOUR_BELOW + detours.length * SYNC_LANE_GAP) : sceneH;
    wires.setAttribute('width', String(sceneW));
    wires.setAttribute('height', String(wireH));
    wires.replaceChildren(wireFrag);
    pills.replaceChildren(pillFrag);
  }

  /**
   * The machine panel's Mode section, above its Studio windows (the user 2026-12-19: "actual like modes for each
   * device"; it replaced 2026-12-15's Playtests here switch; this look is the design council's, 2026-12-20): Off,
   * Developer or Playtest (machines.mode; Both only where it is set already, modeChoices). Off adds its one line. Then
   * Agents may open places here, and Can open Blender (with the versions the machine has, or that it has none, and an
   * Install or Update row under it while something is missing there) in every Mode but Off, Test copies at once in Playtest and Both and where Blender is on, and Places agents can't open
   * while agents may open places here: each place id a chip with its remove button always showing, then a form with the add box and
   * its Add button (Enter and Add are the same submit). Grey and quiet; a refusal is one line under the rows. A click
   * shows as chosen at once and falls back if the save is refused, so nothing dims while it saves.
   * The hub's own dashboard changes them on every machine; a paired device changes its own Mode and Test copies at
   * once (deviceMayChange, DEVICES_OWN_MACHINE_SETTINGS), and more with devices.canChangeOtherModes or devices.canChangeSettings, as in Settings. What the viewer may not change shows as
   * plain values, never dimmed controls: "View only" on the heading and the chosen Mode in a quiet fill, the number as
   * text, the places without their remove buttons or the add box (on a device's own panel, "Edited on hub" there).
   * @param {*} c a model column @param {*} m its map machine @param {boolean} hub
   */
  function playtestSection(c, m, hub) {
    const may = (/** @type {string} */ rule) => hub || deviceMayChange(data?.you, rule, c.id);
    const said = (/** @type {string} */ rule) => playtestSaid.get(`${c.id}|${rule}`) ?? null;
    const busy = (/** @type {string} */ rule) => Boolean(said(rule)?.busy);
    const placesRule = 'studio.launch.placesAgentsCantOpen';
    const copiesRule = 'testCopies.maxPerMachine';
    /** A row's value: the one on its way while its save runs, else the map's. @param {string} rule @param {*} mapValue */
    const held = (rule, mapValue) => { const e = said(rule); return e?.busy && 'value' in e ? e.value : mapValue; };
    const mode = /** @type {string|null} */ (held('machines.mode', typeof m.mode === 'string' ? m.mode : null));
    const openRule = 'studio.launch.agentsMayOpen';
    const opens = held(openRule, m.agentsMayOpen === true) === true;
    const blenderRule = 'blender.allowed';
    const blender = held(blenderRule, m.blender?.allowed === true) === true;
    const show = modeRows(mode, blender);
    const showPlaces = show.places && opens;
    const offer = blenderOffer(m.blender);
    // "Not installed" is said once: by the row with the Install button, where there is one.
    const blenderNote = offer?.text === 'Not installed' ? '' : blenderSays(m.blender);
    const installSaid = playtestSaid.get(`${c.id}|install`);
    const installError = installSaid?.error ?? offer?.error ?? null;
    const mayInstall = can('devices.canManageMachines') || c.id === data?.you?.device;
    const max = /** @type {number|null} */ (held(copiesRule, typeof m.testCopiesMax === 'number' ? m.testCopiesMax : null));
    const places = /** @type {string[]} */ (held(placesRule, Array.isArray(m.placesAgentsCantOpen) ? m.placesAgentsCantOpen.map(String) : []));
    const error = Object.keys(PLAYTEST_RULES).map((rule) => said(rule)?.error).find(Boolean) || null;
    const mayMode = may('machines.mode');
    const mayPlaces = may(placesRule);
    // While a Mode save is in flight its rows can redraw away, so they wait for it (a draft typed into them would be lost).
    const modeBusy = busy('machines.mode');
    // The places are the hub's to edit: a device that changes its own Mode here is told where they change.
    const placesOnHub = !mayPlaces && mayMode;
    const addBox = mayPlaces ? /** @type {HTMLInputElement} */ (h('input', {
      class: 'field mono', type: 'text', placeholder: 'Place id or game link', 'aria-label': `Add to ${PLAYTEST_RULES[placesRule]}`,
      disabled: modeBusy || busy(placesRule),
    })) : null;
    const addPlace = (/** @type {Event} */ e) => {
      e.preventDefault();
      if (!addBox) return;
      const id = panelPlaceId(addBox.value);
      if (!id) return;
      addBox.value = '';
      if (!places.includes(id)) void savePlaytestSetting(c.id, placesRule, [...places, id]);
    };
    return h('div', { class: 'dv-psec-group dv-pt', 'data-section': 'mode' },
      h('div', { class: 'dv-psec' },
        h('span', { class: 'dv-pt-head' }, h('h3', null, PLAYTEST_RULES['machines.mode']), h('span', { class: 'dv-pt-cap' }, 'What it is for')),
        mayMode ? null : h('span', { class: 'dv-pt-ro' }, icon('lock'), 'View only')),
      h('div', { class: `seg dv-mode${mayMode ? '' : ' ro'}`, role: 'radiogroup', 'aria-label': PLAYTEST_RULES['machines.mode'] },
        modeChoices(mode).map((o) => h('button', {
          type: 'button', role: 'radio', 'aria-checked': o.value === mode ? 'true' : 'false', class: o.value === mode ? 'on' : null,
          disabled: !may('machines.mode') || busy('machines.mode'),
          onclick: () => { if (o.value !== mode) void savePlaytestSetting(c.id, 'machines.mode', o.value); },
        }, o.label))),
      mode === 'off' ? h('div', { class: 'dv-pt-line' }, MODES.find((o) => o.value === mode)?.line ?? null) : null,
      show.copies || show.places || show.blender ? h('div', { class: 'dv-pt-rows' },
        show.places ? h('div', { class: 'dv-pt-row', 'data-rule': openRule },
          icon('studio'),
          h('span', { class: 'dv-pt-l' }, PLAYTEST_RULES[openRule]),
          may(openRule) ? h('button', {
            type: 'button', class: `switch${opens ? ' on' : ''}`, role: 'switch', 'aria-checked': String(opens), 'aria-label': PLAYTEST_RULES[openRule],
            disabled: modeBusy || busy(openRule), onclick: () => void savePlaytestSetting(c.id, openRule, !opens),
          }) : h('span', { class: 'dv-pt-v' }, opens ? 'On' : 'Off')) : null,
        show.blender && m.blender ? h('div', { class: 'dv-pt-row', 'data-rule': blenderRule },
          icon('blender'),
          h('span', { class: 'dv-pt-l' }, PLAYTEST_RULES[blenderRule]),
          offer ? h('span', { class: 'dv-pt-v', role: 'status' }, offer.text) : blenderNote ? h('span', { class: 'dv-pt-v' }, blenderNote) : null,
          offer?.button && mayInstall ? h('button', { type: 'button', class: 'btn small', disabled: Boolean(installSaid?.busy), onclick: () => void installBlender(c.id, offer) }, offer.button) : null,
          may(blenderRule) ? h('button', {
            type: 'button', class: `switch${blender ? ' on' : ''}`, role: 'switch', 'aria-checked': String(blender), 'aria-label': PLAYTEST_RULES[blenderRule],
            disabled: modeBusy || busy(blenderRule), onclick: () => void savePlaytestSetting(c.id, blenderRule, !blender),
          }) : blender ? null : h('span', { class: 'dv-pt-v' }, 'Off')) : null,
        show.blender && installError ? h('div', { class: 'dv-pt-err', role: 'alert' }, problemIcon('actionFailed'), installError) : null,
        show.copies ? h('div', { class: 'dv-pt-row', 'data-rule': copiesRule },
          icon('flask'),
          h('span', { class: 'dv-pt-l' }, PLAYTEST_RULES[copiesRule]),
          may('testCopies.maxPerMachine') ? h('input', {
            class: 'field mono dv-pt-n', type: 'text', inputmode: 'numeric', value: max === null ? '' : String(max), 'aria-label': PLAYTEST_RULES[copiesRule],
            disabled: modeBusy || busy(copiesRule),
            onchange: (/** @type {*} */ e) => {
              const text = String(e.target.value).trim();
              const n = Number(text);
              // As the Settings page reads a number (parseShown); the range is the setting's own check, on the hub.
              if (!text || !Number.isFinite(n)) { playtestSaid.set(`${c.id}|${copiesRule}`, { error: 'Give a number.' }); lastPanelSig = ''; draw(); return; }
              if (n !== max) void savePlaytestSetting(c.id, copiesRule, n);
            },
            onkeydown: (/** @type {*} */ e) => { if (e.key === 'Enter') e.target.blur(); },
          }) : h('span', { class: 'dv-pt-v mono' }, max === null ? '' : String(max))) : null) : null,
      error ? h('div', { class: 'dv-pt-err', role: 'alert' }, problemIcon('actionFailed'), error) : null);
  }

  function drawOverlayPanel(model) {
    root.classList.toggle('panel-open', Boolean(sel && model));
    if (!sel || !model) { render(panelEl); return; }
    const hub = isHub();

    // ---- 1. Machine panel
    if (sel.kind === 'machine') {
      const c = model.columns.find((x) => x.id === sel.id);
      if (!c) { if (hasFreshData) dismissSel(); else render(panelEl); return; }
      const m = c.machine;
      const rows = c.groups.flatMap((g) => g.rows);
      const host = hostAction(c, { hub: can('devices.canManageRojo') });
      const agentInfo = latestAgentFor(activityEntries, { machineId: c.id });
      const studioRows = rows.filter((r) => r.kind === 'studio' || r.reference);
      const copyRows = rows.filter((r) => r.kind === 'copy' && !r.reference && !r.openThere);
      const blenderRows = rows.filter((r) => r.openThere);
      const rojoRows = rows.filter((r) => r.kind === 'rojo');
      const panelSection = (title, items) => (items.length ? h('div', { class: 'dv-psec-group' },
        h('div', { class: 'dv-psec' }, h('h3', null, title)),
        h('ul', { class: 'dv-open' }, items.map((r) => {
          const k = r.kind === 'rojo' ? 'rojo' : r.kind === 'copy' ? 'copy' : 'studio';
          const fromText = r.kind === 'copy' ? r.from ?? '' : '';
          return h('li', r.branch ? { class: 'dv-kid' } : null, h('button', {
            class: `dv-open-b${fromText ? ' two' : ''}`,
            onclick: () => selectThing(k, r.opens ?? r.id, { prev: { kind: 'machine', id: c.id } }),
          },
          r.branch ? icon('user') : r.kind === 'rojo' ? icon('folder') : r.kind === 'copy' && !r.reference ? icon(r.blender ? 'blender' : 'flask') : icon('studio'),
          fromText
            ? h('span', { class: 'nm2' }, h('span', { class: 'nm' }, r.name), h('span', { class: 'from' }, fromText))
            : h('span', { class: 'nm' }, r.name),
          h('span', { class: 'r' }, r.kind === 'rojo' && r.holder && !r.syncDown ? h('span', { 'aria-label': 'Syncing' }, rojoMark(12)) : rightMarks(r.studio, r.status))));
        }))) : null);
      // One banner: its worst problem, one short line and one button (the user 2026-12-07: "why do we have so many i feel
      // many of them overlap"); the rest show once it clears, and the gateway's sentences are list_devices'.
      const problems = c.state.problems ?? [];
      // A fix's answer is forgotten once its problem clears, so a later return starts fresh with its button.
      for (const k of [...fixSaid.keys()]) if (k.startsWith(`${c.id}:`) && !problems.some((it) => `${c.id}:${it.key}` === k) && !fixSaid.get(k)?.busy) fixSaid.delete(k);
      const top = problems[0] ?? null;
      const acct = m.studioAccount ?? null;
      // The user 2026-12-06: short facts, one per quiet line under the title. The raw words behind them (Studio's MCP
      // server and why, each route's failure, other problems) are list_devices' for agents (the user 2026-12-15: "remove
      // technical stuff"). Each with its icon (the user 2026-12-08), the same block as every panel's (ui.js metaRows).
      const machineMeta = [
        c.hub ? { kind: 'hub', text: 'Hub' } : linkText(m.reach) ? { kind: 'reach', text: linkText(m.reach), label: 'Reached by' } : null,
        // SIGN_IN_ACCOUNT_CHANGED: since when, and the account before (information only).
        acct?.account ? { kind: 'account', text: acct.changedAt ? `${acct.account} since ${localTime(acct.changedAt)}` : String(acct.account), label: 'Studio account' } : null,
        m.load?.cpuPercent != null && m.load.memoryPercent != null ? { ic: 'gauge', text: `Processor ${m.load.cpuPercent}% · Memory ${m.load.memoryPercent}%`, label: 'Load' } : null,
        routeFailLine(m.reach) ? { kind: 'reach', text: /** @type {string} */ (routeFailLine(m.reach)), label: 'Route' } : null,
        m.signIn === 'notSignedIn' ? { ic: 'signedOut', text: 'Not signed in' } : null,
      ];
      /** The banner's one button. @param {Problem} it */
      const problemButton = (it) => {
        const said = fixSaid.get(`${c.id}:${it.key}`) ?? null;
        if (it.button === 'activity') return h('button', { class: 'btn small', onclick: () => ctx.jumpTo(`#/activity?machine=${encodeURIComponent(c.id)}`, { fromLabel: `${c.label} · Devices`, fromHash: hashFor(sel) }) }, 'See what failed');
        if (!can('devices.canManageMachines') && !(it.button === 'recheckSignIn' && c.id === data?.you?.device)) return null;
        if (it.button === 'pair') return h('button', { class: 'btn small', onclick: () => ctx.navigate(`#/add-machine/code/${encodeURIComponent(c.id)}`) }, 'Pair again');
        if (it.button === 'recheckSignIn') return h('button', { class: 'btn small', disabled: sel?.busy === 'sign-in', onclick: () => void recheckSignIn(c.id) }, sel?.busy === 'sign-in' ? 'Checking…' : 'Re-check');
        const label = it.button === 'turnOnMcp' ? 'Turn on MCP' : it.button === 'updateApp' ? 'Update app' : null;
        if (!label || (said && !said.busy)) return null;
        return h('button', { class: 'btn small', disabled: Boolean(said?.busy), onclick: () => void runMachineFix(c.id, { key: it.key, fix: it.button }) }, said?.busy ? `${label}…` : label);
      };
      const topSaid = top ? fixSaid.get(`${c.id}:${top.key}`) ?? null : null;
      render(panelEl,
        panelHead({
          pic: c.laptop ? 'laptop' : 'monitor',
          title: c.label,
          meta: machineMeta,
          below: [h('div', { class: 'ph-acts' },
            host?.enabled ? h('button', { class: 'btn small', onclick: () => ctx.navigate(host.href) }, icon('plus'), 'Add project') : null,
            h('button', { class: 'btn small', onclick: () => ctx.navigate(`#/settings/machine/${encodeURIComponent(c.id)}`) }, 'Settings'))],
          onClose: dismissSel,
        }),
        h('div', { class: 'dv-pbody' },
          // The banner: red when it stops the machine working, amber when it still works but the user acts (its button
          // beside it), grey when the gateway is on it or the machine is offline; the problem's own icon, as on the map.
          top ? h('div', { class: `dv-banner lv-${top.level}`, 'data-issue': top.key },
            icon(problemOf(top.key, top.level).icon, 'dv-bic'),
            h('div', { class: 'dv-banner-t' },
              h('b', null, topSaid?.text || top.line),
              top.since && !topSaid?.text ? h('span', { class: 'dv-alert-since' }, ` · ${ago(top.since)}`) : null,
              PROBLEMS[top.key]?.help && !topSaid?.text ? h('div', { class: 'dv-banner-help' }, PROBLEMS[top.key].help) : null),
            problemButton(top)) : null,
          agentInfo ? h('div', { class: 'dv-agent-box' },
            h('div', { class: 'dv-agent-h' },
              h('span', { class: 'dv-agent-who' }, 'Last action'),
              h('span', { class: 'muted' }, localTime(agentInfo.at))),
            h('div', { class: 'dv-agent-last' }, agentInfo.summary),
            h('div', { class: 'dv-agent-foot' },
              h('span'),
              h('button', { class: 'tcard-link', onclick: () => ctx.jumpTo(`#/activity?machine=${encodeURIComponent(c.id)}`, { fromLabel: `${c.label} · Devices`, fromHash: hashFor(sel) }) }, 'View in Activity ›'))) : null,
          playtestSection(c, m, hub),
          panelSection('Studio windows', studioRows),
          panelSection('Tasks', copyRows),
          panelSection('Blender', blenderRows),
          panelSection('Rojo projects', rojoRows)));
      return;
    }

    // ---- 2. Rojo Project panel (Option A's panel, NO "N others can't sync" line!)
    if (sel.kind === 'rojo') {
      projPanel.setData({ map: data });
      render(panelEl, projPanel.view(Date.now()));
      return;
    }

    // ---- 3. Test Copy / Studio Window panel (the user's EXACT order:
    //   1. Less technical info at top (name, game, machine, short state)
    //   2. Save / Publish / Restart / Close buttons
    //   3. Divider line
    //   4. A's "Claude Code" agent card (who is working, last action, View in Activity)
    //   no Technical fold: the user 2026-12-15 "remove technical stuff")
    const modelRow = model.columns.flatMap((col) => col.groups.flatMap((g) => g.rows)).find((r) => r.kind === sel.kind && r.id === sel.id) ?? null;
    const studioId = modelRow?.kind === 'copy' ? (modelRow.target ?? null) : (sel.kind === 'studio' || !String(sel.id).startsWith('copy:') ? sel.id : null);
    const s = studioId ? (data?.studios ?? []).find((x) => x.id === studioId) ?? null : null;
    const c = modelRow?.copy ?? findCopy(data, sel.id);
    // A restart whose window is closed (the user 2026-12-08: "i cant click on it"): its own short panel, never a dead row.
    if (!s && !c && modelRow?.restart) { render(panelEl, restartPanel(modelRow)); return; }
    if (modelRow?.blender) { render(panelEl, modelRow.openThere ? openBlenderPanel(modelRow) : blenderPanel(modelRow)); return; }
    if (!s && !c) { if (hasFreshData) dismissSel(); else render(panelEl); return; }
    const mId = c?.machine || s?.machine || (studioId ? String(studioId).slice(0, Math.max(0, String(studioId).indexOf(':'))) : '');
    const machine = (data?.machines ?? []).find((x) => x.id === mId);
    const machineLabel = machineName(machine?.label, mId);
    const machineSignedOut = machine?.signIn === 'signed_out';
    const status = windowStatus(s, { copy: c, now: Date.now() });
    // A reopened window still loading is called by the place it restarts, as its row is.
    const displayName = c ? copyTitle(c, data, s) : modelRow?.restart && modelRow.name ? modelRow.name : readableStudioName(s, studioId || sel.id);
    const gameName = (c ? copyGame(c, data, s) : null) || gameNameFrom(s?.place?.name) || '';
    const startPage = Boolean(s?.noPlaceOpen || s?.owner === 'startPage');
    const sessionNote = playSessionNote(modelRow?.sessions?.length ? modelRow.sessions : c?.playSessions ?? s?.playSessions);
    const opened = Date.parse(c?.openedAt ?? s?.openedAt ?? '');
    const up = uptimeText(Number.isFinite(opened) ? (Date.now() - opened) / 1000 : null);
    // One run over several copies: which part this is, and the run's other copies as links to their panels.
    const runPart = runPartText(c);
    /** @type {Map<string, *>} */
    const sameRun = new Map();
    if (runPart) {
      for (const r of model.columns.flatMap((col) => col.groups.flatMap((g) => g.rows))) {
        if (r.kind === 'copy' && r.id !== sel.id && r.copy?.run === c.run && runPartText(r.copy)) sameRun.set(r.id, r);
      }
    }
    const runRows = [...sameRun.values()].sort((a, b) => a.copy.runPart.index - b.copy.runPart.index);
    const droppedRojo = studioId ? (data?.rojo ?? []).find((r) => r.syncDown?.studioId === studioId) ?? null : null;
    const syncedRojo = studioId ? (data?.rojo ?? []).find((r) => (r.syncing?.target_studio_id ?? r.holder?.studioId ?? r.holder?.target_studio_id) === studioId) ?? null : null;
    const agentInfo = studioId ? latestAgentFor(activityEntries, { studioId }) : null;
    const control = can('devices.canControlStudios') || Boolean(mId && mId === data?.you?.device);
    const mayRojo = can('devices.canManageRojo');
    const wa = windowActions(data ?? {}, sel.id, { control, mayPublish: can('devices.canPublish'), now: Date.now(), publish: sel.publish, restart: sel.restart });
    // The gateway can't tell which place to reopen (e6c694b): no Restart anywhere, its one line instead.
    const restartOff = sel.restart?.off ?? null;
    // health (MCP disconnected / old plugin), else the older pluginProblem: one plain line + its fix.
    const winIssue = s?.health?.reason
      ? { key: s.health.reason, title: problemWord(s.health.reason), line: s.health.text || '', fix: s.health.fix ?? null, since: s.health.since ?? null }
      : pluginStopped(s)
        ? { key: 'pluginNotLoaded', title: 'Plugin stopped', line: s.pluginProblem?.text || '', fix: 'restart', since: null }
      : s?.pluginProblem || s?.pluginRestart
        ? { key: 'pluginOld', title: 'Old plugin', line: s.pluginProblem?.text || 'This window runs an old plugin. Restart it to sync.', fix: 'restart', since: null }
        // Restarting (its reopened window still loading) or didn't reopen: the same banner as its closed-window panel.
        : modelRow?.restart ? restartIssue(modelRow.restart)
        // Not answering (red for a window of yours, grey for a copy the gateway closes): the same banner, no button.
        : status.key === 'notAnswering' || status.key === 'copyNotAnswering'
          ? { key: status.key, title: status.key === 'copyNotAnswering' ? 'Not answering · closes by itself' : 'Not answering', line: status.tip, fix: null, since: null }
          : null;
    const busy = Boolean(sel.busy);
    // In use there, even while a red health word takes the status line.
    const agentWorking = status.tone === 'use' || Boolean(s?.inUse);

    const onActionClick = (act) => {
      const ask = actionAsk(act, { agentWorking, copy: Boolean(wa?.copy), playing: Boolean(wa?.playing) });
      if (ask) { sel.ask = ask; sel.said = null; lastPanelSig = ''; draw(); return; }
      void runStudioAction(sel.id, act.key, { displayName });
    };

    const askBox = () => {
      const ask = sel.ask;
      if (!ask) return null;
      // A playtest there ends with the answer: said in the question, never a button turned off (the user 2027-01-01).
      const playing = Boolean(ask.playing || wa?.playing);
      const stops = playing ? ' The playtest running here stops.' : '';
      const cancel = () => h('button', { class: 'btn small', onclick: () => { sel.ask = null; lastPanelSig = ''; draw(); } }, 'Cancel');
      if (ask.kind === 'save') {
        // then: Save first, before the Restart or Close already asked for.
        return h('div', { class: 'inline-ask' },
          h('p', null, h('b', null, `Stop the playtest and save '${displayName}'?`)),
          h('div', { class: 'inline-ask-b' },
            h('button', { class: 'btn small primary', onclick: () => void runStudioAction(sel.id, ask.then ?? 'save', { saveFirst: Boolean(ask.then), confirmed: Boolean(ask.then), stopPlaytest: true, displayName }) }, 'Stop and save'),
            cancel()));
      }
      if (ask.kind === 'restart') {
        return h('div', { class: 'inline-ask bad' },
          // Place unknown (STUDIO_USER_RESTART_START_PAGE): Studio comes back on its Start Page, the user picks the place.
          h('p', null, h('b', null, `Restart '${displayName}'?`), `${stops} Unsaved changes${sel.restart?.startPage ? ' will be lost. Studio reopens on its Start Page.' : ' in Studio will be lost.'}`),
          h('div', { class: 'inline-ask-b' },
            h('button', { class: 'btn small', onclick: () => void runStudioAction(sel.id, 'restart', { saveFirst: true, stopPlaytest: playing, displayName }) }, 'Save first'),
            h('button', { class: 'btn small danger', onclick: () => void runStudioAction(sel.id, 'restart', { displayName }) }, 'Restart'),
            cancel()));
      }
      if (ask.kind === 'stop') {
        return h('div', { class: 'inline-ask bad' },
          h('p', null, ask.agentWorking && !playing ? 'In use right now. ' : null,
            h('b', null, closeAskText(displayName, ask.win)), `${stops} Unsaved changes in Studio will be lost.`),
          h('div', { class: 'inline-ask-b' },
            !startPage ? h('button', { class: 'btn small', onclick: () => void runStudioAction(sel.id, 'stop', { saveFirst: true, confirmed: true, stopPlaytest: playing, displayName }) }, 'Save first') : null,
            h('button', { class: 'btn small danger', onclick: () => void runStudioAction(sel.id, 'stop', { confirmed: true, displayName }) }, 'Close window'),
            cancel()));
      }
      if (ask.kind === 'publish') {
        return h('div', { class: 'inline-ask' },
          h('p', null, h('b', null, `Publish ${displayName}?`), `${stops} This updates the live Roblox game.`),
          h('div', { class: 'inline-ask-b' },
            h('button', { class: 'btn small primary', onclick: () => void runStudioAction(sel.id, 'publish', { stopPlaytest: playing, displayName }) }, 'Publish'),
            cancel()));
      }
      return null;
    };

    // "In use" is the last-action card's green dot below; the header doesn't repeat it.
    // A window with an issue banner below doesn't say it here too (the user 2026-12-06: "you don't need old plugin
    // underneath the title because you already have that banner").
    const stateText = winIssue ? '' : startPage ? '' : status.tone === 'use' ? '' : visibleWord(status.word);
    const stateIc = startPage ? null : statusIconName(status);
    const backTo = sel.prev;
    // Every fact on its own line with its icon (the user 2026-12-08), the same as every other panel (ui.js metaRows).
    const winMeta = [
      backTo ? { kind: 'back', text: 'Back', onclick: () => selectThing(backTo.kind, backTo.id) } : null,
      up ? { kind: 'age', text: up, label: 'Up' } : null,
      startPage ? { kind: 'game', text: 'No place open' } : gameName && !displayName.includes(gameName) ? { kind: 'game', text: gameName, label: 'Game' } : null,
      { kind: machineKind(mId), text: machineLabel, label: 'Machine', onclick: () => selectThing('machine', mId, { prev: { kind: sel.kind, id: sel.id } }) },
      stateText ? { ic: stateIc ?? undefined, text: stateText, tone: status.tone === 'crit' ? 'crit' : status.tone === 'warn' ? 'warn' : null } : null,
      sessionNote ? { ic: 'play', text: `Playtest ${sessionNote.summary}` } : null,
      runPart ? { kind: 'run', text: runPart, label: 'Run' } : null,
      // The R in the facts' grey, drawn like Settings' Rojo icon (Rojo red stays on the map's Syncing pill). A dropped
      // sync (the lease is kept while the gateway reconnects it) is never shown as if it syncs.
      syncedRojo ? {
        mark: rojoMark(13),
        text: `${syncedRojo.name || syncedRojo.project}${syncedRojo.syncDown?.studioId === studioId ? (syncedRojo.syncDown.waitingPlay ? ' · paused for Play' : ' · not syncing') : ''}`,
        onclick: () => selectThing('rojo', syncedRojo.project, { prev: { kind: sel.kind, id: sel.id } }),
      } : null,
    ];

    render(panelEl,
      panelHead({
        pic: c && !(modelRow?.reference || s?.kind === 'reference' || isReferenceCopy(c, data)) ? 'flask' : 'studio',
        title: displayName,
        meta: winMeta,
        below: [!sel.ask ? h('div', { class: 'ph-acts' }, headerActions(wa?.actions ?? [], { restartOff, issueFix: winIssue?.fix }).map((act) => h('button', {
          class: 'btn small',
          disabled: busy || Boolean(act.off) || (act.key === 'publish' && machineSignedOut),
          onclick: () => onActionClick(act),
        }, sel.busy === act.key ? `${act.label}…` : act.label))) : null],
        onClose: dismissSel,
      }),
      h('div', { class: 'dv-pbody' },
        sel.ask ? askBox() : null,
        sel.said?.calm ? h('div', { class: 'dv-said-calm' },
          h('p', { class: 'dv-said' }, sel.said.text),
          sel.said.retry ? h('button', { class: 'btn small', onclick: () => { if (!sel) return; const step = sel.said?.retry; sel.said = null; if (step === 'publish') sel.ask = { kind: 'publish' }; lastPanelSig = ''; draw(); } }, 'Try again') : null)
          : sel.said ? h('p', { class: `dv-said${sel.said.ok ? '' : ' bad'}` }, sel.said.text) : null,
        // Why every button is grey (the user 2026-12-26: "why cant i close this"), never grey buttons alone.
        wa?.off && !winIssue ? h('p', { class: 'dv-said dv-actions-off' }, wa.off) : null,
        restartOff && !wa?.off && !(winIssue?.fix === 'restart') ? h('p', { class: 'dv-said dv-restart-off' }, restartOff) : null,
        // One banner (the user 2026-12-07): a few words and its button; the gateway's sentence is its tooltip.
        winIssue ? h('div', { class: `dv-banner lv-${problemOf(winIssue.key).level}`, 'data-issue': winIssue.key },
          icon(problemOf(winIssue.key).icon, 'dv-bic'),
          h('div', { class: 'dv-banner-t' },
            h('b', null, problemTodo(winIssue.key) ?? winIssue.title, winIssue.since ? h('span', { class: 'dv-alert-since' }, ` · ${ago(winIssue.since)}`) : null),
            // Its fix can't run: the gateway's line says why.
            winIssue.fix === 'restart' && restartOff ? h('div', { class: 'muted' }, restartOff) : null),
          winIssue.fix === 'restart' && control && studioId && !restartOff ? h('button', {
            class: 'btn small',
            disabled: busy || machineSignedOut,
            // The user's own window confirms first, as the header's Restart does (unsaved edits are thrown away).
            onclick: () => { if (wa && !wa.copy && studioId === sel.id) { sel.ask = { kind: 'restart' }; sel.said = null; lastPanelSig = ''; draw(); } else void runStudioAction(studioId, 'restart', { displayName }); },
          }, sel.busy === 'restart' ? 'Restarting…' : 'Restart') : null) : null,
        windowNoteLine(s) ? h('p', { class: 'dv-note', 'data-note': s.note.key }, windowNoteLine(s)) : null,
        droppedRojo ? (() => {
          const sd = droppedRojo.syncDown;
          const proj = droppedRojo.name || droppedRojo.project;
          const st = syncDownStatus(sd, proj);
          if (syncDownLoud(sd)) {
            if (winIssue) return null; // one banner: the window's own problem first
            return h('div', { class: 'dv-banner lv-needs' }, icon(problemOf(st.key).icon, 'dv-bic'),
              h('div', { class: 'dv-banner-t' }, h('b', null, `${proj}: sync needed`)),
              mayRojo ? h('button', { class: 'btn small', disabled: busy, onclick: () => void reconnectSync(droppedRojo.project, studioId) }, sel.busy === 'reconnect' ? 'Reconnecting…' : 'Reconnect') : null);
          }
          // Quiet (the user 2026-12-06: "what if i just dont want to sync right now"): one grey line, Reconnect beside it.
          return h('div', { class: 'dv-sync-off' },
            h('span', null, rojoMark(11), sd.waitingPlay ? ` ${proj} resumes after Play` : sd.retrying ? ` Reconnecting ${proj}…` : ` Not syncing ${proj}`),
            sd.waitingPlay || !mayRojo ? null : h('button', {
              class: 'btn small', disabled: busy,
              onclick: () => void reconnectSync(droppedRojo.project, studioId),
            }, sel.busy === 'reconnect' ? 'Reconnecting…' : 'Reconnect'));
        })() : null,
        // The run's other copies (its parts on other machines or this one), each a link to its panel.
        runRows.length ? h('div', { class: 'dv-psec-group dv-same-run' },
          h('div', { class: 'dv-psec' }, h('h3', null, 'Same run')),
          h('ul', { class: 'dv-open' }, runRows.map((r) => {
            const where = machineName((data?.machines ?? []).find((x) => x.id === r.copy.machine)?.label, r.copy.machine);
            return h('li', null, h('button', {
              class: 'dv-open-b two',
              onclick: () => selectThing('copy', r.id, { prev: { kind: sel.kind, id: sel.id } }),
            }, icon('flask'),
            h('span', { class: 'nm2' }, h('span', { class: 'nm' }, where), h('span', { class: 'from' }, runPartText(r.copy))),
            h('span', { class: 'r' }, rightMarks(r.studio, r.status))));
          }))) : null,
        // A signed-out machine says so once, on its own card and panel; here only its buttons wait (their tooltips say why).
        // The last-action card (below the header and buttons); none when no tool call has been here. It never names who
        // made the call (the user 2026-12-07: nothing tells apart what an agent did from what a person did).
        (agentInfo || agentWorking) ? h('div', { class: 'dv-agent-box' },
          h('div', { class: 'dv-agent-h' },
            h('span', { class: 'dv-agent-who' },
              agentWorking ? h('span', { class: 'dot good' }) : null,
              agentWorking ? 'In use' : 'Last action'),
            agentInfo ? h('span', { class: 'muted' }, localTime(agentInfo.at)) : null),
          agentInfo ? h('div', { class: 'dv-agent-last' }, agentInfo.summary) : null,
          h('div', { class: 'dv-agent-foot' },
            h('span'),
            studioId ? h('button', {
              class: 'tcard-link',
              onclick: () => ctx.jumpTo(`#/activity?studio=${encodeURIComponent(studioId)}&label=${encodeURIComponent(displayName)}`, { fromLabel: `${displayName} · Devices`, fromHash: hashFor(sel) }),
            }, 'View in Activity ›') : null)) : null));
  }

  const onSetupChanged = (/** @type {*} */ e) => {
    setupDone = false;
    if (e.detail) { setup = e.detail; if (setup.hidden || setup.complete) setupDone = true; drawSetup(); }
  };
  const onShellRefresh = () => { setupDone = false; };
  const onTabResume = (/** @type {*} */ e) => {
    if (e.detail?.tab !== 'devices' || !root.isConnected) return;
    canvasRectCache = null;
    const sz = `${canvas.clientWidth}x${canvas.clientHeight}`;
    if (fittedOnce && lastCanvasSize && sz !== lastCanvasSize) fit();
    lastCanvasSize = sz;
  };
  window.addEventListener('rag:setup-changed', onSetupChanged);
  window.addEventListener('rag:refresh-shell', onShellRefresh);
  window.addEventListener('rag:tab-resume', onTabResume);

  applyRoute(ctx.rest);
  // Paint immediately from the shell's shared cache when switching back to Devices, while fresh data loads.
  const cachedMap = peekShared('/devices-map');
  if (cachedMap) {
    data = cachedMap;
    if (sel?.kind === 'rojo') projPanel.setData({ map: data });
    draw();
  }
  lastCanvasSize = `${canvas.clientWidth}x${canvas.clientHeight}`;
  const stop = poll(refresh, POLL_MS, { active: () => root.isConnected });
  return () => {
    alive = false;
    if (applyRaf) { cancelAnimationFrame(applyRaf); applyRaf = 0; }
    stop();
    projPanel.destroy();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('resize', onResize);
    phoneMq.removeEventListener('change', onPhoneChange);
    window.removeEventListener('rag:subroute', onSubroute);
    window.removeEventListener('rag:setup-changed', onSetupChanged);
    window.removeEventListener('rag:refresh-shell', onShellRefresh);
    window.removeEventListener('rag:tab-resume', onTabResume);
    document.removeEventListener('keydown', onKey);
  };
}
