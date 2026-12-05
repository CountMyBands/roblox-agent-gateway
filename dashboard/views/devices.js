// Devices: every machine the gateway reaches, and what is open on each.
// Map: a pan/zoom canvas with the gateway on top, a curved link to each
// machine, and one column per machine grouped by project (Rojo project →
// the place's Studio → its test copies). List: the same data as a plain,
// accessible list. Click a machine for what it is, how it connects and
// what's open, and (the hub only) "Host a Rojo project here" where it may
// host (hostRojo.js); click a Rojo project, on whichever machine hosts it, to
// choose which window it syncs into; click a Studio window or test copy for its
// basics (PID, uptime, place, state, file).
// Data: GET /api/devices-map every 3 s (paused while the page is hidden); a
// window's panel asks GET /api/studio-process once when it opens (PID, age).
import { h, render, icon, rojoMark, poll, svg, ago, STATUS } from '../ui.js';
import { get, post, isHub } from '../api.js';

const POLL_MS = 3000;
const ZOOM_MIN = 0.3;
const ZOOM_MAX = 1.6;
const MODE_KEY = 'rag.devices.mode';
const PANEL_W = 390; // the side panel's width (devices.css .dv-panel)

// ------------------------------------------------------------ the model (pure: tested in test/dashboard-devices.test.mjs)

/** @param {number} n @param {string} one @param {string} [many] */
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "This PC", "App" (paired by code), "SSH · Tailscale", "SSH · LAN" or "SSH". @param {{kind: string, via?: string}} reach */
export function linkText(reach) {
  if (reach?.kind === 'thisPC') return 'This PC';
  if (reach?.kind === 'device') return 'App';
  const via = { tailscale: 'Tailscale', lan: 'LAN' }[reach?.via ?? ''];
  return via ? `SSH · ${via}` : 'SSH';
}

/**
 * A window still running an older Studio plugin than the one now on its
 * machine (the gateway restarts its own idle windows; never the user's or an
 * unsaved one): a small grey tag, the full sentence in its tooltip.
 * @param {*} studio a /devices-map studios row (or null)
 */
export function updateTag(studio) {
  return studio?.pluginRestart ? h('span', { class: 'tag upd', tabindex: 0, 'data-tip': 'Restart Studio to finish the update' }, 'Restart to update') : null;
}

/** Minutes until a copy closes by itself, at least 1. @param {string|null|undefined} closesAt @param {number} now */
export function minutesLeft(closesAt, now) {
  const t = Date.parse(String(closesAt ?? ''));
  return Number.isFinite(t) ? Math.max(1, Math.ceil((t - now) / 60000)) : null;
}

/** Raw machine-prefixed Studio id (e.g. "agent:84261289-..."), never shown as a window title. */
const RAW_TARGET_ID = /^[a-z0-9_.-]+:[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i;
const GENERIC_DATAMODEL_NAME = /^(?:place\d*|game)$/i;
const PLACE_ID_SUFFIX = /\s*\(placeId:\s*\d+\)\s*$/i;

/**
 * Whether a studio row is a Studio the user genuinely opened himself (only those
 * get tagged "Yours"). Legacy fixtures without owner/kind keep 'user'.
 * @param {*} studio
 */
export function isUserOwned(studio) {
  if (!studio) return false;
  if (studio.owner) return studio.owner === 'user';
  if (studio.kind && studio.kind !== 'user') return false;
  return true;
}

/**
 * Plain human-readable name for a Studio window, never a raw agent:<uuid> id.
 * @param {*} studio @param {string} id @returns {string}
 */
export function readableStudioName(studio, id) {
  const clean = (/** @type {*} */ v) => {
    if (typeof v !== 'string') return null;
    const trimmed = v.trim();
    if (!trimmed || trimmed === id || RAW_TARGET_ID.test(trimmed)) return null;
    return trimmed.replace(PLACE_ID_SUFFIX, '').trim() || null;
  };
  const place = clean(studio?.place?.name);
  const own = clean(studio?.name);
  if (place && !GENERIC_DATAMODEL_NAME.test(place)) return place;
  if (own && !GENERIC_DATAMODEL_NAME.test(own)) return own;
  if (place) return place;
  if (own) return own;
  const owner = studio?.owner ?? studio?.kind ?? null;
  if (owner === 'startPage' || studio?.noPlaceOpen) return 'Studio Start Page';
  if (owner === 'playSession' || studio?.playSession) {
    const role = studio?.playSession?.role;
    const num = studio?.playSession?.playerNumber;
    if (role === 'server') return 'Playtest server';
    if (role === 'client') return num ? `Playtest player ${num}` : 'Playtest client';
    return 'Playtest window';
  }
  return 'Studio window';
}

/**
 * Quiet note for play-session windows folded into a test copy or Studio row
 * (e.g. "+2 players"), with their names and PIDs on hover.
 * @param {*[]|null|undefined} sessions @returns {null|{text: string, tip: string, summary: string}}
 */
export function playSessionNote(sessions) {
  if (!Array.isArray(sessions) || !sessions.length) return null;
  const clients = sessions.filter((s) => s.role === 'client');
  const servers = sessions.filter((s) => s.role === 'server');
  const labelOf = (/** @type {*} */ s) => (s.role === 'server' ? 'Server' : s.role === 'client' ? (s.playerNumber ? `Player ${s.playerNumber}` : 'Client') : 'Playtest');
  const ordered = [
    ...servers,
    ...[...clients].sort((a, b) => (a.playerNumber ?? 999) - (b.playerNumber ?? 999)),
    ...sessions.filter((s) => s.role !== 'server' && s.role !== 'client'),
  ];
  const summary = ordered.map(labelOf).join(', ');
  const tip = `Playtest windows: ${ordered.map((s) => `${labelOf(s)}${s.pid ? ` (pid ${s.pid})` : ''}`).join(', ')}`;
  if (clients.length > 0) return { text: `+${plural(clients.length, 'player')}`, tip, summary };
  if (servers.length > 0) return { text: '+Server', tip, summary };
  return { text: `+${plural(sessions.length, 'window')}`, tip, summary };
}

/**
 * The status word, its tooltip and its tone for one window.
 * tone: 'use' (an agent works in it), 'crit' (broken), 'idle', 'plain'.
 * @param {*} studio a /devices-map studios row (or undefined) @param {{copy?: *, holds?: boolean, now: number}} o
 * @returns {{word: string, tip: string, tone: 'use'|'crit'|'idle'|'plain'}}
 */
export function windowStatus(studio, { copy = null, now }) {
  if (studio && (studio.status === 'quarantined' || studio.status === 'unresponsive')) return { word: 'Not answering', tip: 'This Studio stopped answering: the gateway holds calls to it for now', tone: 'crit' };
  if (studio?.inUse) return { ...STATUS.agentWorking, tone: 'use' };
  if (copy) {
    if (copy.state === 'starting') return { word: 'Opening', tip: 'Studio is opening this playtest copy', tone: 'idle' };
    if (copy.state === 'built') return { word: 'Not opened', tip: 'The copy is made but not opened yet', tone: 'idle' };
    const min = minutesLeft(copy.closesAt, now);
    return min !== null ? { ...STATUS.closesIn(min), tone: 'idle' } : { ...STATUS.idle, tone: 'idle' };
  }
  if (studio && !studio.lastAgentCallAt && isUserOwned(studio)) return { ...STATUS.yours, tone: 'plain' };
  return { ...STATUS.idle, tone: 'idle' };
}

/**
 * The machine's state for its header: an error (red border + dot + word) or a calm subtitle.
 * hidden: Rojo projects the map leaves out (not syncing, no window open), said quietly after the rest.
 * @param {*} m a machines row @param {{studios: number, copies: number, rojo: number, hidden?: number, hub: boolean, now: number}} counts
 * @returns {{error: null|{word: string, tip: string}, sub: string, offline: boolean}}
 */
export function machineState(m, { studios, copies, rojo, hidden = 0, hub, now }) {
  void now; void rojo;
  const more = hidden ? ` · ${hidden} more ${hidden === 1 ? 'project' : 'projects'}` : '';
  if (!m.enabled) return { error: null, sub: 'Off', offline: true };
  if (m.state !== 'connected') {
    if (m.state === 'connecting' && !m.downSince) return { error: null, sub: 'Connecting…', offline: true };
    const since = m.downSince ? ago(m.downSince) : 'now';
    return { error: STATUS.unreachable(since), sub: '', offline: true };
  }
  if (m.signIn === 'signed_out') return { error: STATUS.signedOut, sub: '', offline: false };
  if (hub) return { error: null, sub: `${plural(studios, 'Studio')}${more}`, offline: false };
  if (m.roles?.includes('playtests')) return { error: null, sub: `Playtest copies · ${copies}${Number.isFinite(m.testCopiesMax) ? ` of ${m.testCopiesMax}` : ''}${more}`, offline: false };
  return { error: null, sub: `${studios ? plural(studios, 'Studio') : 'No Studio open'}${more}`, offline: false };
}

/**
 * Turns /api/devices-map into what the map and the list draw: one column per
 * machine (hub first), each with project groups of rows in drawing order, and
 * the Rojo syncs (folder row → its one holding window).
 * @param {*} map the /api/devices-map answer @param {number} [now]
 */
export function buildModel(map, now = Date.now()) {
  const studios = new Map((map.studios ?? []).map((s) => [s.id, s]));
  const rojo = map.rojo ?? [];
  const holderOf = (/** @type {*} */ r) => r.syncing?.target_studio_id ?? r.holder?.studioId ?? r.holder?.target_studio_id ?? null;
  /** A project key's name: a window's place, else a Rojo project's name. @param {string|null} key */
  const nameOf = (key) => {
    if (key === null) return 'Other windows';
    // Not a test copy's own window: Studio names an unpublished copy after its file ("jungle-base-….v3.rbxl").
    for (const s of studios.values()) if (s.project === key && s.place?.name && s.kind !== 'testCopy') return s.place.name;
    const r = rojo.find((x) => x.project === key || (x.placeIds ?? []).map(String).includes(key));
    return r?.name ?? `Place ${key}`;
  };
  const labelOf = (/** @type {string} */ id) => (map.machines ?? []).find((m) => m.id === id)?.label || id;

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
    const hosted = rojo.filter((r) => r.host === m.id);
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
    const testCopies = { key: '__copies', name: 'Test copies', source: { studios: [], testCopies: [] }, rows: /** @type {*[]} */ ([]), active: false };
    for (const g of groups) {
      const placed = new Set();
      const studioRow = (/** @type {string} */ id) => {
        const s = studios.get(id);
        const holds = rojo.filter((r) => holderOf(r) === id).map((r) => r.project);
        const sessionNote = playSessionNote(sessionsFor(id, null, s));
        placed.add(id);
        studioCount += 1;
        return { kind: 'studio', id, name: readableStudioName(s, id), status: windowStatus(s, { now }), holds, sessionNote, studio: s ?? null };
      };
      for (const r of hosted.filter((x) => rojoGroup.get(x) === g)) {
        const holder = holderOf(r);
        const running = r.state === 'running';
        const status = r.state === 'error' ? { word: 'Failed', tip: 'This Rojo server stopped with an error', tone: 'crit' }
          : !running ? { word: r.state === 'starting' ? 'Starting' : 'Stopped', tip: r.state === 'starting' ? 'The Rojo server is starting' : 'The Rojo server is not running', tone: 'idle' }
            : holder ? { word: '', tip: '', tone: 'use' } : { ...STATUS.idle, tip: 'Serving, no window syncs it', tone: 'idle' };
        g.rows.push({ kind: 'rojo', id: r.project, name: r.name || r.project, port: r.port, status, holder, holderLabel: holder ? `${labelOf(holder.slice(0, holder.indexOf(':')))} · ${readableStudioName(studios.get(holder) ?? { name: r.syncing?.name }, holder)}` : null });
        if (holder) g.active = true;
        // Its holder right below it, when the holder is in this group (a short straight sync wire).
        if (holder && (g.source.studios ?? []).includes(holder) && !folded.has(holder)) {
          g.rows.at(-1).inlineHolder = true;
          g.rows.push(studioRow(holder));
        }
      }
      const copies = (g.source.testCopies ?? []).map((/** @type {*} */ entry) => {
        // closesAt comes with the full copy record in map.testCopies.
        const c = { ...(map.testCopies ?? []).find((x) => x.target === entry.target && entry.target), ...entry };
        const s = studios.get(c.target);
        const sessions = sessionsFor(c.target, c, s);
        const studioForStatus = s && sessions.some((x) => x.inUse) && !s.inUse ? { ...s, inUse: true } : s;
        copyCount += 1;
        placed.add(c.target);
        return { kind: 'copy', id: c.target, name: c.purpose || readableStudioName(s, c.target) || 'Playtest copy', game: c.project && !/^\d+$/.test(String(c.project)) ? String(c.project) : null, status: windowStatus(studioForStatus, { copy: c, now }), sessionNote: playSessionNote(sessions), studio: s ?? null };
      });
      for (const id of g.source.studios ?? []) if (!placed.has(id) && !folded.has(id)) g.rows.push(studioRow(id));
      // Every test copy goes in the machine's one "Test copies" group (the user,
      // 2026-12-04), saying which place it was copied from and where that
      // place is open: this machine first, else wherever it is.
      if (copies.length) {
        const copyIds = new Set((map.testCopies ?? []).map((/** @type {*} */ x) => x.target));
        const opens = [...studios.values()].filter((s) => g.key && s.project === g.key && !s.testCopy && !copyIds.has(s.id));
        const open = opens.find((s) => String(s.id).startsWith(`${m.id}:`)) ?? opens[0];
        const where = open ? ` · ${labelOf(String(open.id).slice(0, String(open.id).indexOf(':')))}` : '';
        // The row's second line is just the game (the user, 2026-12-05); the panel's From also says where it is open.
        // The game's name (never the copy's own file name, see nameOf); the copy's Rojo project only when the place has no name.
        for (const c of copies) { const game = /^Place \d+$/.test(g.name) && c.game ? c.game : g.name; testCopies.rows.push({ ...c, nested: false, solo: false, from: game, fromWhere: `${game}${where}` }); }
        testCopies.active ||= copies.some((x) => x.status?.tone === 'use');
      }
      g.active ||= g.rows.some((x) => x.status?.tone === 'use');
    }
    groups.sort((a, b) => Number(b.active) - Number(a.active) || Number(b.rows.some((x) => x.kind === 'rojo')) - Number(a.rows.some((x) => x.kind === 'rojo')) || a.name.localeCompare(b.name));
    if (testCopies.rows.length) groups.push(testCopies); // always last, in one place
    // Only active projects on the map and list (the user, 2026-12-05: "a Studio
    // window and projects that are syncing"): a group shows when it has a
    // window or copy, a project syncing, or a Rojo server that failed (it needs
    // him). Idle and stopped projects stay in the side panel and the pickers.
    const shows = (/** @type {*} */ g) => g.rows.some((/** @type {*} */ r) => r.kind !== 'rojo' || r.holder || r.status?.tone === 'crit');
    const filled = groups.filter((g) => g.rows.length);
    const hidden = filled.filter((g) => !shows(g));
    // Separate lists (the user, 2026-12-05): the machine's Rojo projects, its
    // Studio windows, then its test copies. A syncing project's wire runs to
    // its window wherever that is (the Syncing pill).
    const shown = filled.filter(shows).filter((g) => g !== testCopies).flatMap((g) => g.rows);
    const projects = shown.filter((r) => r.kind === 'rojo').map((r) => ({ ...r, inlineHolder: false }));
    const windows = shown.filter((r) => r.kind === 'studio');
    const lists = [
      { key: '__projects', name: 'Rojo projects', source: { studios: [], testCopies: [] }, rows: projects, active: projects.some((r) => r.holder) },
      { key: '__windows', name: 'Studio windows', source: { studios: [], testCopies: [] }, rows: windows, active: windows.some((r) => r.status?.tone === 'use') },
      testCopies,
    ].filter((g) => g.rows.length);
    const state = machineState(m, { studios: studioCount, copies: copyCount, rojo: hosted.length, hidden: hidden.length, hub, now });
    const link = (map.links ?? []).find((l) => l.machineId === m.id) ?? null;
    return {
      id: m.id, label: m.label || m.id, hub, machine: m, link, groups: lists, state,
      // The projects left off the map: the side panel lists them, a click opens the project's picker.
      hidden: hidden.flatMap((g) => g.rows),
      laptop: /macbook|laptop/i.test(m.label || ''),
    };
  });
  const syncs = rojo.filter((r) => r.host && holderOf(r)).map((r) => ({ project: r.project, from: r.project, to: holderOf(r), host: r.host }));
  return { columns, syncs, gateway: map.gateway ?? {}, hub: map.hub };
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
  const s = (map.studios ?? []).find((/** @type {*} */ x) => x.id === id) ?? null;
  const c = (map.testCopies ?? []).find((/** @type {*} */ x) => x.target === id) ?? null;
  if (!s && !c) return null;
  const machineId = String(id).slice(0, Math.max(0, String(id).indexOf(':')));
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
    { k: 'Machine', v: (map.machines ?? []).find((/** @type {*} */ m) => m.id === machineId)?.label || machineId },
    s?.place?.name || placeId ? { k: 'Place', v: s?.place?.name || (c?.project && !/^\d+$/.test(String(c.project)) ? String(c.project) : readableStudioName(s, id) || 'Place'), sub: placeId ? String(placeId) : null } : null,
    c?.file ? { k: 'File', v: c.file, mono: true, wrap: true } : null,
    rojo.length ? { k: 'Rojo', v: `Syncing ${rojo.join(', ')}` } : null,
  ].filter(Boolean);
  const startPage = Boolean(s?.owner === 'startPage' || s?.noPlaceOpen);
  return { copy: Boolean(c), startPage, title: c ? (c.purpose || readableStudioName(s, id)) : readableStudioName(s, id), facts: /** @type {*} */ (facts) };
}

/**
 * A window panel's buttons: Save, Publish and Restart (POST /api/studio-action)
 * and Close (POST /api/studios/close, close_studio's own checks), each with the
 * one-line reason it can't be used now (null when it can). the user's own windows
 * confirm before Close and Restart (unsaved edits are thrown away) and before
 * Publish (it updates the live game); test copies the gateway opened close and
 * restart at once and are never published. publish: the server's answer for
 * this window (GET /api/studio-action/check), undefined while it is being asked.
 * @param {*} map the /api/devices-map answer @param {string} id @param {{hub: boolean, now: number, publish?: {off: string|null}}} o
 * @returns {null|{copy: boolean, name: string, actions: {key: 'save'|'publish'|'restart'|'stop', label: string, off: string|null, confirm: boolean}[]}}
 */
export function windowActions(map, id, { hub, now, publish }) {
  const s = (map.studios ?? []).find((/** @type {*} */ x) => x.id === id) ?? null;
  const c = (map.testCopies ?? []).find((/** @type {*} */ x) => x.target === id) ?? null;
  if (!s && !c) return null;
  const machineId = String(id).slice(0, Math.max(0, String(id).indexOf(':')));
  const machine = (map.machines ?? []).find((/** @type {*} */ m) => m.id === machineId);
  const status = windowStatus(s, { copy: c, now });
  const playing = Boolean(s?.heldBy);
  /** Why none of them can run, or null. */
  const all = !hub ? 'Only the hub PC can do this'
    : map.gateway?.mode && map.gateway.mode !== 'full' ? 'The gateway is only watching for now'
      : machine && machine.state !== 'connected' ? `${machine.label || machineId} is not connected`
        : c && (c.state === 'starting' || c.state === 'built') ? 'Still opening'
          : playing ? 'A playtest is running: stop it first'
            : null;
  const stuck = status.tone === 'crit' ? 'Studio is not answering' : null;
  const noPlace = s?.owner === 'startPage' || s?.noPlaceOpen ? 'No place is open in this window' : null;
  const name = c ? (c.purpose || readableStudioName(s, id)) : readableStudioName(s, id);
  return {
    copy: Boolean(c), name,
    actions: [
      { key: 'save', label: 'Save', off: all ?? noPlace ?? stuck, confirm: false },
      // Publish saves first, so a window that can't save can't publish.
      ...(c ? [] : [{ key: /** @type {const} */ ('publish'), label: 'Publish', off: all ?? noPlace ?? stuck ?? (publish ? publish.off : 'Checking the upload key…'), confirm: true }]),
      { key: 'restart', label: 'Restart', off: all ?? noPlace, confirm: !c },
      { key: 'stop', label: 'Close', off: all, confirm: !c },
    ],
  };
}

/**
 * The Close confirm's question, naming the exact window from the route's 409
 * (body.window: name, machineLabel, pid), e.g. "Close 'Jungle Base' on the user's
 * MacBook (pid 6553)?". Before the route has answered: the panel's name.
 * @param {string} name the panel's name for it @param {*} w the 409's window, or null @returns {string}
 */
export function closeAskText(name, w) {
  const clean = typeof w?.name === 'string' ? w.name.replace(PLACE_ID_SUFFIX, '').trim() : '';
  return `Close '${clean || name}'${w?.machineLabel ? ` on ${w.machineLabel}` : ''}${Number.isFinite(w?.pid) ? ` (pid ${w.pid})` : ''}?`;
}

/**
 * What a refused or failed Close says (POST /api/studios/close): a playtest
 * there in plain words; any other error as the route gives it, without its
 * "(fixed in code: ...)" tail, which is for agents.
 * @param {*} e the ApiError (status, message, body) @returns {string}
 */
export function closeErrorText(e) {
  if (e?.body?.reason === 'playtest_running') return 'A playtest is running in this window';
  const text = String(e?.body?.error ?? e?.message ?? '');
  const cut = text.indexOf(' (fixed in code');
  return (cut >= 0 ? text.slice(0, cut) : text) || 'It could not be closed';
}

/**
 * The "Host a Rojo project here" row in a machine's side panel. Only the hub
 * adds projects, so a paired device sees nothing; a machine that may host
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

/** A gateway id for a Studio nobody could identify: "agent:84261289-fca0-…" (a machine, then a long hex id). */
const RAW_STUDIO_ID = /^[\w.-]+:[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i;

/**
 * A Studio window's human name, never a raw id (the user, 2026-12-05): a copy's
 * purpose, else its place, else its window name; "Unidentified Studio" when
 * all the gateway has is an id.
 * @param {{target_studio_id?: string, name?: string, kind?: string}} w @param {*} [s] its /api/devices-map studio row
 */
export function studioName(w, s) {
  const id = String(w.target_studio_id ?? s?.id ?? '');
  if (w.kind === 'testCopy' && s?.purpose && s.purpose !== id && !RAW_STUDIO_ID.test(String(s.purpose))) return String(s.purpose);
  // One naming rule (readableStudioName); its plain last resort reads "Unidentified Studio" here (the user, via the orchestrator).
  const name = readableStudioName({ ...(s ?? {}), name: s?.name ?? w.name }, id);
  return name === 'Studio window' ? 'Unidentified Studio' : name;
}

/**
 * The "Synced window" picker's rows (Devices' project panel and Projects):
 * the window it syncs into, then the ones it may move to (the place's own
 * first), each named for a person; the windows it can't sync to folded apart
 * ("N others can't sync", the user 2026-12-05).
 * @param {*} picker GET /api/rojo/projects/:id/windows @param {*} map /api/devices-map @param {(machine: string) => string} labelOf
 * @returns {{choices: {id: string, title: string, holds: boolean, placeMatches: boolean, kind: string, working: boolean}[], refused: {id: string, title: string, why: string}[]}}
 */
export function syncChoices(picker, map, labelOf) {
  const studioOf = (/** @type {string} */ id) => (map?.studios ?? []).find((/** @type {*} */ s) => s.id === id);
  const choices = []; const refused = [];
  for (const w of picker?.windows ?? []) {
    const s = studioOf(w.target_studio_id);
    const title = `${labelOf(w.machine)} · ${studioName(w, s)}`;
    if (!w.holds && !w.allowed) { refused.push({ id: w.target_studio_id, title, why: w.why || 'The gateway may not sync this window' }); continue; }
    const kind = w.kind === 'testCopy' ? 'Playtest copy' : w.kind === 'opened' ? 'Opened by an agent' : 'Your Studio';
    choices.push({ id: w.target_studio_id, title, holds: Boolean(w.holds), placeMatches: Boolean(w.placeMatches), kind, working: s ? windowStatus(s, { now: Date.now() })?.tone === 'use' : false });
  }
  choices.sort((a, b) => Number(b.holds) - Number(a.holds) || Number(b.placeMatches) - Number(a.placeMatches));
  return { choices, refused };
}

// ------------------------------------------------------------ the view

/** @param {*} ctx */
export async function mount(ctx) {
  ctx.setTitle('Devices');
  const view = ctx.view();
  /** @type {*} */ let data = null;
  /** @type {string|null} */ let error = null;
  let mode = sessionStorage.getItem(MODE_KEY) === 'list' ? 'list' : 'map';
  /** @type {null|{kind: 'machine', id: string}|{kind: 'project', id: string, picker: *, error: string|null, busy: boolean}|{kind: 'studio', id: string, proc: *}} */
  let panel = null;
  let zoom = 1; let px = 0; let py = 0; let moved = false; let lastSig = ''; let lastCount = -1;

  const root = h('div', { class: 'dv' });
  const canvas = h('div', { class: 'dv-canvas', role: 'region', 'aria-label': 'Devices map' });
  const scene = h('div', { class: 'dv-scene' });
  canvas.append(scene);
  const pct = h('button', { class: 'pct', 'data-tip': 'Back to 100%', onclick: () => zoomAt(1 / zoom) }, '100%');
  const legend = h('div', { class: 'dv-legend' },
    h('span', null, svg('svg', { width: 22, height: 6 }, svg('path', { d: 'M0 3H22', class: 'lg-active' })), 'Active'),
    h('span', null, svg('svg', { width: 22, height: 6 }, svg('path', { d: 'M0 3H22', class: 'lg-standby' })), 'Standby'),
    h('span', null, svg('svg', { width: 26, height: 8 }, svg('circle', { cx: 3, cy: 4, r: 2.6, class: 'lg-rojo-f' }), svg('path', { d: 'M5 4H20', class: 'lg-rojo' }), svg('path', { d: 'M25 4l-5.5-3.2v6.4z', class: 'lg-rojo-f' })), 'Rojo sync (1 window)'),
    h('span', null, h('i', { class: 'lg-err' }), 'Error'),
    h('span', null, h('i', { class: 'lg-pill' }), 'Machine link'),
    h('div', { class: 'dv-zoom' },
      h('button', { 'aria-label': 'Zoom out', onclick: () => zoomAt(1 / 1.2) }, '−'),
      pct,
      h('button', { 'aria-label': 'Zoom in', onclick: () => zoomAt(1.2) }, '+'),
      h('button', { class: 'fit', onclick: () => { moved = false; fit(); } }, icon('fit'), 'Fit')));
  const listEl = h('div', { class: 'dv-list' });
  const panelEl = h('aside', { class: 'dv-panel', 'aria-label': 'Details' });
  root.append(canvas, legend, listEl, panelEl);
  render(view, root);

  // ---------------------------------------------------------- top bar
  const drawActions = () => render(ctx.actions(),
    // Only the hub pairs machines: a paired device's dashboard has no Add machine (the user's default, 2026-12-04).
    isHub() ? h('button', { class: 'btn', onclick: () => ctx.navigate('#/add-machine') }, '+ Add machine') : null,
    h('button', { class: 'btn', onclick: () => ctx.navigate('#/settings') }, 'Settings ›'),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'View' },
      h('button', { class: mode === 'map' ? 'on' : null, 'aria-pressed': String(mode === 'map'), onclick: () => setMode('map') }, 'Map'),
      h('button', { class: mode === 'list' ? 'on' : null, 'aria-pressed': String(mode === 'list'), onclick: () => setMode('list') }, 'List')));
  const setMode = (/** @type {'map'|'list'} */ m) => { mode = m; sessionStorage.setItem(MODE_KEY, m); lastSig = ''; drawActions(); draw(); };
  drawActions();

  // ---------------------------------------------------------- pan and zoom
  const apply = () => {
    scene.style.transform = `translate(${Math.round(px)}px, ${Math.round(py)}px) scale(${zoom})`;
    pct.textContent = `${Math.round(zoom * 100)}%`;
  };
  /** Zooms by factor around a canvas point (default: the canvas centre). */
  function zoomAt(factor, cx = canvas.clientWidth / 2, cy = canvas.clientHeight / 2) {
    const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom * factor));
    px = cx - ((cx - px) * z) / zoom;
    py = cy - ((cy - py) * z) / zoom;
    zoom = z; moved = true; apply();
  }
  function fit() {
    const cw = canvas.clientWidth - (panel ? PANEL_W : 0); const ch = canvas.clientHeight - 56;
    const sw = scene.offsetWidth; const sh = scene.offsetHeight;
    if (!cw || !sw) return;
    zoom = Math.min(1, Math.max(ZOOM_MIN, Math.min((cw - 48) / sw, (ch - 24) / sh)));
    px = (cw - sw * zoom) / 2;
    py = Math.max(12, Math.min(28, (ch - sh * zoom) / 2));
    apply();
  }
  let drag = null; let dragMoved = false;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, px, py }; dragMoved = false;
  });
  const onMove = (/** @type {PointerEvent} */ e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x; const dy = e.clientY - drag.y;
    if (!dragMoved && Math.hypot(dx, dy) < 4) return;
    dragMoved = true; moved = true;
    canvas.classList.add('dragging');
    px = drag.px + dx; py = drag.py + dy; apply();
  };
  const onUp = () => { drag = null; canvas.classList.remove('dragging'); };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  canvas.addEventListener('click', (e) => { if (dragMoved) { e.stopPropagation(); e.preventDefault(); dragMoved = false; } }, true);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    else { px -= e.deltaX; py -= e.deltaY; moved = true; apply(); }
  }, { passive: false });
  const onResize = () => { if (!moved) fit(); };
  window.addEventListener('resize', onResize);

  // ---------------------------------------------------------- data
  async function refresh() {
    try { data = await get('/devices-map'); error = null; } catch (e) { error = e?.status === 401 ? 'Open the dashboard from the app to see your machines.' : 'Could not read the machines.'; }
    draw();
    if (panel?.kind === 'project' && !panel.busy) await loadPicker(panel.id);
  }
  const stop = poll(refresh, POLL_MS);
  // From the Projects page: #/devices/project/<id> opens that project's picker.
  if (ctx.rest?.[0] === 'project' && ctx.rest[1]) openPanel({ kind: 'project', id: decodeURIComponent(ctx.rest[1]) });

  function draw() {
    const now = Date.now();
    const model = data ? buildModel(data, now) : null;
    const sig = JSON.stringify([mode, error, model && model.columns.map((c) => [c.id, c.label, c.state, c.link?.state, c.groups.map((g) => [g.name, g.rows.map((r) => [r.kind, r.id, r.name, r.status?.word, r.sessionNote?.text ?? null, r.port, r.holder, r.nested])])]), model?.gateway, panelSig()]);
    if (sig === lastSig) return;
    lastSig = sig;
    root.classList.toggle('list-mode', mode === 'list');
    if (!model) {
      render(scene); render(listEl, h('div', { class: 'empty' }, error ?? 'Loading…'));
      root.classList.add('list-mode');
      drawPanel(null);
      return;
    }
    if (mode === 'map') {
      drawMap(model);
      if (!moved && model.columns.length !== lastCount) requestAnimationFrame(fit);
      lastCount = model.columns.length;
    } else drawList(model);
    drawPanel(model);
  }

  // ---------------------------------------------------------- the map
  /** @param {ReturnType<typeof buildModel>} model */
  function drawMap(model) {
    const gw = model.gateway;
    const gwNode = h('div', { class: 'dv-gw' }, icon('hub'), h('span', { class: 'nm' }, 'Gateway'), h('span', { class: 'sep' }, '·'), h('span', { class: 'mono' }, `${gw.host ?? '127.0.0.1'}:${gw.port ?? ''}`));
    const cols = h('div', { class: 'dv-cols' }, model.columns.map(column));
    const wires = svg('svg', { class: 'dv-wires', width: 1, height: 1 });
    const pills = h('div', { class: 'dv-pills' });
    render(scene, gwNode, cols, wires, pills);
    const drawWires = () => wire(model, gwNode, cols, wires, pills);
    drawWires();
    document.fonts?.ready.then(() => { if (scene.contains(gwNode)) { drawWires(); if (!moved) fit(); } });
  }

  /** @param {*} c a column */
  function column(c) {
    const st = c.state;
    return h('div', { class: `dv-col${st.error ? ' crit' : ''}${st.offline ? ' off' : ''}`, 'data-machine': c.id },
      h('button', { class: 'dv-mhead', 'aria-label': `${c.label}: details`, onclick: () => openPanel({ kind: 'machine', id: c.id }) },
        h('div', { class: 'r1' }, icon(c.laptop ? 'laptop' : 'monitor'), h('span', { class: 'nm' }, c.label), c.hub ? h('span', { class: 'tag rt', 'data-tip': 'The hub: your own PC, where your Studio and repos live' }, 'Hub') : null),
        st.error
          ? h('div', { class: 'r2 crit' }, h('span', { class: 'dot bad' }), h('span', { 'data-tip': st.error.tip }, st.error.word))
          : h('div', { class: 'r2' }, st.sub)),
      h('div', { class: 'dv-mbody' },
        c.groups.length ? c.groups.map((g) => h('div', { class: 'dv-group' },
          h('div', { class: 'dv-ghead' }, g.name),
          g.rows.map((r) => row(r)))) : h('div', { class: 'dv-none' }, st.offline ? 'Can\'t see its Studios' : 'No Studio open')));
  }

  /** One row of a column. @param {*} r */
  function row(r) {
    const tone = r.status?.tone ?? 'plain';
    const word = r.status?.word
      ? h('span', { class: `st${tone === 'crit' ? ' crit' : ''}`, tabindex: 0, 'data-tip': r.status.tip }, tone === 'crit' ? h('span', { class: 'dot bad' }) : null, r.status.word)
      : null;
    if (r.kind === 'rojo') {
      return h('button', {
        class: `dv-row pj ${r.holder ? 'use' : tone === 'crit' ? 'crit' : 'idle'}${r.inlineHolder ? ' syncsrc' : ''}`, 'data-row': `rojo:${r.id}`,
        'aria-label': `Rojo project ${r.name}: choose the window it syncs into`, onclick: (e) => { e.stopPropagation(); openPanel(/** @type {*} */ (rowTarget(r))); },
      }, icon('folder'), h('span', { class: 'nm' }, r.name), h('span', { class: 'r' }, r.port ? h('span', { class: 'mono' }, `:${r.port}`) : null, word ? h('span', { class: 'sep' }, '·') : null, word));
    }
    const cls = tone === 'crit' ? 'crit' : tone === 'use' ? 'use' : r.holds?.length ? 'sync' : tone === 'idle' ? 'idle' : '';
    const on = panel?.kind === 'studio' && panel.id === r.id;
    const el = h('button', {
      class: `dv-row ${cls}${r.kind === 'copy' ? ' copy' : ''}${r.nested ? ` nested${r.solo ? ' solo' : ''}` : ''}${r.from ? ' from' : ''}${on ? ' on' : ''}`, 'data-row': `studio:${r.id}`,
      'aria-label': `${r.kind === 'copy' ? 'Playtest copy' : 'Studio'} ${r.name}: details`, onclick: (/** @type {Event} */ e) => { e.stopPropagation(); openPanel(/** @type {*} */ (rowTarget(r))); },
    },
      r.kind === 'copy' ? h('span', { class: 'ic', 'data-tip': 'Playtest copy' }, icon('flask')) : icon('studio'),
      r.from ? h('span', { class: 'nm2' },
        h('span', { class: 'nm' }, r.name),
        h('span', { class: 'from', title: r.sessionNote ? `${r.from} · ${r.sessionNote.text}` : r.from },
          r.from,
          r.sessionNote ? h('span', { class: 'sep' }, ' · ') : null,
          r.sessionNote ? h('span', { class: 'sess', 'data-tip': r.sessionNote.tip }, r.sessionNote.text) : null))
        : h('span', { class: 'nm' }, r.name),
      h('span', { class: 'r' }, !r.from && r.sessionNote ? h('span', { class: 'tag sess', tabindex: 0, 'data-tip': r.sessionNote.tip }, r.sessionNote.text) : null, updateTag(r.studio), word));
    return el;
  }

  /** Measures the laid-out scene (untransformed offsets) and draws every wire and pill. */
  function wire(model, gwNode, cols, wires, pills) {
    const off = (/** @type {HTMLElement} */ el) => {
      let x = 0; let y = 0; let n = el;
      while (n && n !== scene) { x += n.offsetLeft; y += n.offsetTop; n = /** @type {HTMLElement} */ (n.offsetParent); }
      return { x, y, w: el.offsetWidth, h: el.offsetHeight };
    };
    wires.replaceChildren(); pills.replaceChildren();
    wires.setAttribute('width', String(scene.offsetWidth)); wires.setAttribute('height', String(scene.offsetHeight));
    const g = off(gwNode);
    const colEls = [...cols.children];
    const n = colEls.length;
    const step = n > 1 ? Math.min(52, (g.w - 40) / (n - 1)) : 0;
    colEls.forEach((el, i) => {
      const c = model.columns[i];
      if (!c.link) return;
      const b = off(/** @type {HTMLElement} */ (el));
      const sx = g.x + g.w / 2 + (i - (n - 1) / 2) * step; const sy = g.y + g.h;
      const ex = b.x + b.w / 2; const ey = b.y;
      const dy = Math.max(30, (ey - sy) / 2);
      const kind = c.link.state === 'inUse' ? 'u' : c.link.state === 'offline' ? 's off' : 's';
      wires.append(svg('path', { class: kind, d: `M ${sx} ${sy} C ${sx} ${sy + dy}, ${ex} ${ey - dy}, ${ex} ${ey - 7}` }));
      wires.append(svg('path', { class: c.link.state === 'inUse' ? 'ah-u' : 'ah-s', d: `M ${ex} ${ey} l -4.2 -7.2 h 8.4 z` }));
      const my = (sy + 3 * (sy + dy) + 3 * (ey - dy) + ey) / 8;
      const tip = c.link.state === 'inUse' ? 'An agent is working on this machine now' : c.link.state === 'offline' ? 'Not connected' : 'Connected, nothing running';
      pills.append(h('span', { class: `dv-lk${c.link.state === 'inUse' ? ' use' : ''}`, style: { left: `${(sx + ex) / 2}px`, top: `${my}px` }, 'data-tip': tip }, linkText(c.machine.reach)));
    });
    // Rojo: one wire from the project to the one window that holds it.
    for (const s of model.syncs) {
      const from = scene.querySelector(`[data-row="rojo:${CSS.escape(s.from)}"]`);
      const to = scene.querySelector(`[data-row="studio:${CSS.escape(s.to)}"]`);
      if (!from || !to) continue;
      const a = off(/** @type {HTMLElement} */ (from)); const b = off(/** @type {HTMLElement} */ (to));
      let d; let mx; let my;
      if (from.classList.contains('syncsrc') && from.nextElementSibling === to) {
        // Straight down to the window right below it.
        const x = a.x + a.w / 2; const y1 = a.y + a.h; const y2 = b.y;
        d = `M ${x} ${y1 + 3} V ${y2 - 7}`; mx = x; my = (y1 + y2) / 2;
        wires.append(svg('circle', { cx: x, cy: y1, r: 3.4, class: 'rojo-f' }));
        wires.append(svg('path', { class: 'rojo-f', d: `M ${x} ${y2} l -4.4 -7.5 h 8.8 z` }));
      } else if (Math.abs(a.x - b.x) < 4) {
        // Same column, elsewhere: around the right edge.
        const x = a.x + a.w; const y1 = a.y + a.h / 2; const y2 = b.y + b.h / 2;
        d = `M ${x + 3} ${y1} C ${x + 44} ${y1}, ${x + 44} ${y2}, ${x + 7} ${y2}`; mx = x + 33; my = (y1 + y2) / 2;
        wires.append(svg('circle', { cx: x, cy: y1, r: 3.4, class: 'rojo-f' }));
        wires.append(svg('path', { class: 'rojo-f', d: `M ${x} ${y2} l 7.5 -4.4 v 8.8 z` }));
      } else {
        const right = b.x > a.x;
        const x1 = right ? a.x + a.w : a.x; const y1 = a.y + a.h / 2;
        const x2 = right ? b.x : b.x + b.w; const y2 = b.y + b.h / 2;
        const k = (x2 - x1) / 2;
        d = `M ${x1 + (right ? 3 : -3)} ${y1} C ${x1 + k} ${y1}, ${x2 - k} ${y2}, ${x2 + (right ? -7 : 7)} ${y2}`; mx = (x1 + x2) / 2; my = (y1 + y2) / 2;
        wires.append(svg('circle', { cx: x1, cy: y1, r: 3.4, class: 'rojo-f' }));
        wires.append(svg('path', { class: 'rojo-f', d: right ? `M ${x2} ${y2} l -7.5 -4.4 v 8.8 z` : `M ${x2} ${y2} l 7.5 -4.4 v 8.8 z` }));
      }
      wires.append(svg('path', { class: 'rojo', d }));
      pills.append(h('button', {
        class: 'dv-lk rojo', style: { left: `${mx}px`, top: `${my}px` }, 'data-tip': 'Rojo syncs this project into one window at a time',
        'aria-label': `Rojo is syncing ${s.project}: choose the window`, onclick: (e) => { e.stopPropagation(); openPanel({ kind: 'project', id: s.project }); },
      }, rojoMark(13), h('span', { class: 'lbl' }, 'Syncing')));
    }
  }

  // ---------------------------------------------------------- the list
  /** @param {ReturnType<typeof buildModel>} model */
  function drawList(model) {
    render(listEl, h('div', { class: 'dv-list-in' }, model.columns.map((c) => h('section', { class: `card dv-litem${c.state.error ? ' err-border' : ''}`, 'aria-label': c.label },
      h('h2', null,
        h('button', { class: 'dv-lname', onclick: () => openPanel({ kind: 'machine', id: c.id }) }, icon(c.laptop ? 'laptop' : 'monitor'), c.label),
        c.hub ? h('span', { class: 'tag' }, 'Hub') : null,
        h('span', { class: 'muted dv-lhow' }, linkText(c.machine.reach)),
        c.state.error ? h('span', { class: 'dv-lerr' }, h('span', { class: 'dot bad' }), h('span', { 'data-tip': c.state.error.tip }, c.state.error.word)) : h('span', { class: 'muted' }, c.state.sub)),
      c.groups.length ? c.groups.map((g) => h('div', { class: 'dv-lgroup' },
        h('h3', null, g.name),
        h('ul', null, g.rows.map((r) => h('li', { class: r.nested ? 'nested' : null },
          r.kind === 'rojo' ? icon('folder') : r.kind === 'copy' ? icon('flask') : icon('studio'),
          r.kind === 'rojo'
            ? h('button', { class: 'dv-lproj', onclick: () => openPanel(/** @type {*} */ (rowTarget(r))) }, r.name, r.port ? h('span', { class: 'mono muted' }, ` :${r.port}`) : null)
            : h('button', { class: `dv-lproj${r.from ? ' two' : ''}`, onclick: () => openPanel(/** @type {*} */ (rowTarget(r))) },
              // A copy's title, then its game (muted), as on the map.
              r.from ? h('span', { class: 'nm' }, r.name) : r.name,
              r.from ? h('span', { class: 'from muted', title: r.fromWhere ?? r.from }, r.from) : null,
              r.kind === 'copy' ? h('span', { class: 'sr-only' }, ' (playtest copy)') : null),
          h('span', { class: 'r' },
            r.kind === 'rojo' && r.holder ? h('span', { class: 'dv-lsync' }, rojoMark(12), `Syncing to ${r.holderLabel}`) : null,
            r.kind === 'rojo' ? null : r.sessionNote ? h('span', { class: 'muted', 'data-tip': r.sessionNote.tip }, r.sessionNote.text) : null,
            r.kind === 'rojo' ? null : updateTag(r.studio),
            r.status?.word ? h('span', { class: r.status.tone === 'crit' ? 'crit' : null, 'data-tip': r.status.tip }, r.status.word) : null)))))) : h('p', { class: 'muted' }, c.state.offline ? 'Can\'t see its Studios' : 'No Studio open')))));
  }

  /** The window's Save / Restart / Close row, the confirm that replaces it, and the last answer. @param {string} id */
  function actionsRow(id) {
    const a = windowActions(data ?? {}, id, { hub: isHub(), now: Date.now(), publish: panel?.kind === 'studio' ? panel.publish : undefined });
    if (!a || panel?.kind !== 'studio') return null;
    const p = panel;
    const busyWord = { save: 'Saving…', publish: 'Publishing…', restart: 'Restarting…', stop: 'Closing…' };
    const said = p.said ? h('p', { class: `dv-said${p.said.ok ? '' : ' bad'}` }, p.said.text) : null;
    const asking = p.ask ? a.actions.find((x) => x.key === p.ask) : null;
    if (asking?.key === 'publish') {
      // Publish saves first on its own, so there is no "Save first" here.
      return h('div', { class: 'dv-acts' },
        h('div', { class: 'dv-ask' },
          h('p', null, h('b', null, `Publish ${a.name}?`), ' This updates the live game.'),
          h('div', { class: 'dv-ask-b' },
            h('button', { class: 'btn', onclick: () => act(id, 'publish') }, 'Publish'),
            h('button', { class: 'btn', onclick: () => { p.ask = null; draw(); } }, 'Cancel'))));
    }
    if (asking) {
      const verb = asking.key === 'stop' ? 'Close' : 'Restart';
      return h('div', { class: 'dv-acts' },
        h('div', { class: 'dv-ask' },
          h('p', null, h('b', null, asking.key === 'stop' ? closeAskText(a.name, p.closeWin) : `${verb} ${a.name}?`), ' Unsaved changes are lost.'),
          h('div', { class: 'dv-ask-b' },
            h('button', { class: 'btn', disabled: Boolean(a.actions[0].off), 'data-tip': a.actions[0].off || null, onclick: () => act(id, asking.key, { saveFirst: true, confirmed: true }) }, 'Save first'),
            h('button', { class: 'btn', onclick: () => act(id, asking.key, { confirmed: true }) }, `${verb} anyway`),
            h('button', { class: 'btn', onclick: () => { p.ask = null; p.closeWin = null; draw(); } }, 'Cancel'))));
    }
    return h('div', { class: 'dv-acts' },
      h('div', { class: 'dv-act-b' }, a.actions.map((x) => {
        const button = h('button', {
          class: 'btn', disabled: Boolean(x.off || p.busy),
          onclick: () => { if (x.confirm && x.key !== 'stop') { p.ask = x.key; p.said = null; draw(); } else void act(id, x.key); },
        }, p.busy === x.key ? busyWord[x.key] : x.label);
        // The reason sits on a wrapper: a disabled button gets no hover.
        return x.off ? h('span', { class: 'dv-act-off', tabindex: 0, 'data-tip': x.off }, button) : button;
      })),
      // Each reason once, as a quiet line (a hover tip alone gets cut off at the panel's edge); not the brief 'Checking…'.
      [...new Set(a.actions.map((x) => x.off).filter((x) => x && !x.endsWith('…')))].map((why) => h('p', { class: 'dv-said muted' }, why)),
      said);
  }

  // ---------------------------------------------------------- the side panel
  function panelSig() {
    if (!panel) return null;
    if (panel.kind === 'project') return [panel.kind, panel.id, panel.error, panel.busy, JSON.stringify(panel.picker)];
    // A window's panel: its process, its file and the minute (the uptime ticks).
    if (panel.kind === 'studio') return [panel.kind, panel.id, JSON.stringify(panel.proc), panel.ask, panel.busy, JSON.stringify(panel.said), JSON.stringify(panel.publish), JSON.stringify(panel.closeWin ?? null), Math.floor(Date.now() / 60000), JSON.stringify((data?.testCopies ?? []).find((/** @type {*} */ c) => c.target === panel?.id) ?? null), JSON.stringify((data?.studios ?? []).find((/** @type {*} */ s) => s.id === panel?.id) ?? null)];
    return [panel.kind, panel.id];
  }
  /** @param {*} p */
  function openPanel(p) {
    panel = p.kind === 'project' ? { ...p, picker: null, error: null, busy: false } : p.kind === 'studio' ? { ...p, proc: null, ask: null, busy: null, said: null, publish: undefined, closeWin: null } : p;
    lastSig = '';
    draw();
    if (!moved) requestAnimationFrame(fit);
    if (panel.kind === 'project') void loadPicker(panel.id);
    if (panel.kind === 'studio') { void loadProcess(panel.id); if (isHub()) void loadPublish(panel.id); }
  }

  /** The window's OS process (PID and how long it has run), read once when its panel opens. @param {string} id */
  async function loadProcess(id) {
    let proc;
    try { proc = await get(`/studio-process?id=${encodeURIComponent(id)}`); } catch (e) { proc = { problem: e?.message ?? 'Could not read it' }; }
    if (panel?.kind !== 'studio' || panel.id !== id) return;
    panel.proc = { ...proc, at: Date.now() };
    draw();
  }
  /** Asks whether Publish can be used on the window (GET /api/studio-action/check). @param {string} id */
  async function loadPublish(id) {
    let out;
    try { out = (await get(`/studio-action/check?id=${encodeURIComponent(id)}`))?.publish ?? { off: null }; } catch (e) { out = { off: e?.message ?? 'Could not check the upload key' }; }
    if (panel?.kind !== 'studio' || panel.id !== id) return;
    panel.publish = out;
    draw();
  }
  /**
   * Runs one of the window's buttons. Save first: save, then the confirmed action. Save, Publish and Restart go
   * through POST /api/studio-action; Close through POST /api/studios/close (the rebuild's route, close_studio's
   * checks): confirm: true once the user said yes; a window it still wants confirmed (409 needsConfirm: his own, or
   * unsaved edits) asks here first.
   * @param {string} id @param {'save'|'publish'|'restart'|'stop'} action @param {{saveFirst?: boolean, confirmed?: boolean}} [o]
   */
  async function act(id, action, { saveFirst = false, confirmed = false } = {}) {
    if (panel?.kind !== 'studio' || panel.id !== id) return;
    panel.ask = null; panel.said = null;
    const steps = saveFirst ? /** @type {const} */ (['save', action]) : [action];
    for (const step of steps) {
      panel.busy = step; draw();
      try {
        const name = windowActions(data ?? {}, id, { hub: isHub(), now: Date.now() })?.name ?? 'the window';
        const out = step === 'stop'
          ? await post('/studios/close', { target_studio_id: id, ...(confirmed ? { confirm: true } : {}) })
          : await post('/studio-action', { id, action: step });
        if (panel?.kind !== 'studio' || panel.id !== id) return;
        panel.said = { ok: true, text: step === 'stop' ? `Closed ${name}` : out.message ?? 'Done' };
        // A restarted window comes back under a new id: follow it once it shows.
        if (step === 'restart' && out.target_studio_id) panel.id = out.target_studio_id;
      } catch (e) {
        if (panel?.kind !== 'studio' || panel.id !== id) return;
        // The close route wants a yes first (the user's own window, or unsaved edits in a copy): ask, as for his windows.
        // (Its window names the exact one in the confirm: name, machine, pid.)
        if (step === 'stop' && e?.status === 409 && e?.body?.needsConfirm) { panel.ask = 'stop'; panel.closeWin = e.body.window ?? null; break; }
        panel.said = { ok: false, text: step === 'stop' ? closeErrorText(e) : e?.message ?? 'It did not work' };
        break;
      }
    }
    panel.busy = null; draw();
    void refresh();
  }
  function closePanel() { panel = null; lastSig = ''; draw(); if (!moved) requestAnimationFrame(fit); }
  const onKey = (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Escape' && panel && !['settings', 'add-machine', 'connect', 'host-rojo'].some((o) => location.hash.includes(o))) closePanel(); };
  document.addEventListener('keydown', onKey);

  /** Reads the project's windows; a failed read shows its message, an earlier refusal stays until the next choice. @param {string} id */
  async function loadPicker(id) {
    try {
      const picker = await get(`/rojo/projects/${encodeURIComponent(id)}/windows`);
      if (panel?.kind !== 'project' || panel.id !== id) return;
      panel.picker = picker;
    } catch (e) {
      if (panel?.kind === 'project' && panel.id === id) panel.error = e?.message ?? 'Could not read the project.';
    }
    draw();
  }

  async function pick(id, body) {
    if (panel?.kind !== 'project') return;
    panel.busy = true; panel.error = null; lastSig = ''; draw();
    try {
      await post(`/rojo/projects/${encodeURIComponent(id)}/sync`, body);
    } catch (e) {
      if (panel?.kind === 'project') panel.error = e?.message ?? 'The gateway refused that.';
    }
    if (panel?.kind === 'project') panel.busy = false;
    lastSig = '';
    await refresh();
  }

  /** @param {ReturnType<typeof buildModel>|null} model */
  function drawPanel(model) {
    root.classList.toggle('panel-open', Boolean(panel && model));
    if (!panel || !model) { render(panelEl); return; }
    const head = (/** @type {*} */ ic, /** @type {*} */ title, /** @type {*} */ sub) => h('div', { class: 'dv-phead' },
      h('div', { class: 'pic' }, ic), h('div', { class: 'pt' }, h('div', { class: 'ptitle' }, title), h('div', { class: 'psub' }, sub)),
      h('button', { class: 'btn small dv-pclose', 'aria-label': 'Close', onclick: closePanel }, icon('close')));
    if (panel.kind === 'machine') {
      const c = model.columns.find((x) => x.id === panel.id);
      if (!c) { render(panelEl); return; }
      const m = c.machine;
      const signWord = m.signIn === 'signed_out' ? 'Signed out' : m.signIn === 'signed_in' ? 'Signed in' : 'Not checked yet';
      const rows = c.groups.flatMap((g) => g.rows);
      const projectRows = rows.filter((r) => r.kind === 'rojo');
      const windowRows = rows.filter((r) => r.kind !== 'rojo');
      /** One short list: the icon, the name, the state on the right; a click opens the row's own panel. @param {*[]} list */
      const openList = (list) => h('ul', { class: 'dv-open' }, list.map((r) => h('li', null,
        h('button', { class: 'dv-open-b', onclick: () => openPanel(/** @type {*} */ (rowTarget(r))) },
          r.kind === 'rojo' ? icon('folder') : r.kind === 'copy' ? icon('flask') : icon('studio'),
          h('span', { class: 'nm' }, r.name, r.kind === 'rojo' && r.port ? h('span', { class: 'mono muted' }, ` :${r.port}`) : null),
          h('span', { class: `r${r.status?.tone === 'crit' ? ' crit' : ''}`, 'data-tip': r.status?.tip || null }, r.kind === 'rojo' && r.holder ? 'Syncing' : r.status?.word ?? '')))));
      const host = hostAction(c, { hub: isHub() });
      const hostLabel = [rojoMark(13), 'Host a Rojo project here'];
      render(panelEl,
        head(icon(c.laptop ? 'laptop' : 'monitor'), c.label, c.hub ? 'Hub · This PC' : linkText(m.reach)),
        h('div', { class: 'dv-pbody' },
          h('h3', null, 'How it connects'),
          h('dl', { class: 'dv-kv' },
            h('dt', null, 'Link'), h('dd', null, linkText(m.reach)),
            h('dt', null, 'Gateway'), h('dd', null, c.state.offline && c.state.error ? h('span', { class: 'crit' }, h('span', { class: 'dot bad' }), c.state.error.word) : c.state.offline ? c.state.sub : 'Connected'),
            h('dt', null, 'Studio'), h('dd', null, m.signIn === 'signed_out' ? h('span', { class: 'crit' }, h('span', { class: 'dot bad' }), `${signWord}${m.signInSince ? ` · ${ago(m.signInSince)}` : ''}`) : signWord)),
          m.signIn === 'signed_out' ? h('p', { class: 'dv-hint' }, `Open Roblox Studio on ${c.label} and sign in. Launches there wait until then.`) : null,
          h('h3', null, 'Studio windows'),
          windowRows.length ? openList(windowRows) : h('p', { class: 'muted' }, c.state.offline ? 'Can\'t see its Studios right now.' : 'No Studio open.'),
          // Active projects only (syncing, or their place open here); the rest are on the Projects page.
          projectRows.length || c.hidden?.length || host ? h('h3', null, 'Rojo projects') : null,
          projectRows.length ? openList(projectRows) : null,
          c.hidden?.length ? h('a', { class: 'dv-more', href: '#/projects' }, `${c.hidden.length} more on Projects`) : null,
          // Hosting a Rojo project on this machine: the hub's action, a small dialog (#/host-rojo/<machine>, hostRojo.js).
          host ? h('div', { class: 'dv-host' }, host.enabled
            ? h('button', { class: 'btn', onclick: () => ctx.navigate(host.href) }, hostLabel)
            // The tip sits on a wrapper: a disabled button gets no hover.
            : h('span', { class: 'dv-host-off', tabindex: 0, 'data-tip': host.tip }, h('button', { class: 'btn', disabled: true }, hostLabel))) : null));
      return;
    }
    if (panel.kind === 'studio') {
      // A Studio window or test copy: the basics, grey labels (the user, 2026-12-04).
      const id = panel.id;
      const r = model.columns.flatMap((c) => c.groups.flatMap((g) => g.rows)).find((x) => x.id === id && x.kind !== 'rojo');
      const f = studioFacts(data ?? {}, id, { now: Date.now(), proc: panel.proc, from: r?.fromWhere ?? null });
      if (!f) {
        // After Close or Restart: what was done (a restarted window shows again once it connects).
        render(panelEl, head(icon('studio'), 'Closed', 'Studio window'), h('div', { class: 'dv-pbody' }, h('p', { class: 'muted' }, panel.said?.ok ? `${panel.said.text}.` : 'This window is closed.')));
        return;
      }
      render(panelEl,
        head(f.copy ? icon('flask') : icon('studio'), f.title, f.copy ? 'Playtest copy' : f.startPage ? 'No place open' : 'Studio window'),
        h('div', { class: 'dv-pbody' },
          h('dl', { class: 'dv-kv dv-win' }, f.facts.flatMap((x) => [
            h('dt', null, x.k),
            h('dd', { class: x.wrap ? 'wrap' : null },
              h('span', { class: `${x.mono ? 'mono' : ''}${x.crit ? ' crit' : ''}`.trim() || null, tabindex: x.tip ? 0 : null, 'data-tip': x.tip || null }, x.crit ? h('span', { class: 'dot bad' }) : null, x.v),
              x.sub ? h('span', { class: 'mono muted' }, ` ${x.sub}`) : null),
          ])),
          actionsRow(id)));
      return;
    }
    // A Rojo project: which window it syncs into.
    const entry = (data?.rojo ?? []).find((r) => r.project === panel.id);
    const hostLabel = model.columns.find((c) => c.id === entry?.host)?.label ?? entry?.host ?? '';
    const picker = panel.picker;
    const hub = isHub();
    const labelOf = (/** @type {string} */ id) => model.columns.find((c) => c.id === id)?.label ?? id;
    const disabled = panel.busy || !hub;
    const onlyHub = hub ? null : 'Only the hub PC can move a sync';
    const choice = (/** @type {*} */ o) => h('div', { class: `dv-choice${o.on ? ' on' : ''}${o.refused ? ' refused' : ''}` },
      h('span', { class: `radio${o.on ? ' on' : ''}`, 'aria-hidden': 'true' }),
      h('div', { class: 'ct' }, h('div', { class: 'ctitle' }, o.title), h('div', { class: 'csub', 'data-tip': o.tip || null }, o.sub)),
      o.button);
    const holderId = picker?.holder?.target_studio_id ?? null;
    const { choices, refused } = syncChoices(picker, data, labelOf);
    const pid = panel.id;
    render(panelEl,
      h('div', { class: 'dv-phead' },
        h('div', { class: 'pic' }, icon('folder')),
        h('div', { class: 'pt' },
          h('div', { class: 'ptitle' }, h('span', null, entry?.name ?? pid, entry?.port ? h('span', { class: 'mono muted' }, ` :${entry.port}`) : null)),
          h('div', { class: 'psub' }, h('span', { class: 'rojo-sub', 'data-tip': hostLabel ? `Its folder and Rojo server are on ${hostLabel}` : null }, rojoMark(12), hostLabel ? `Rojo project · on ${hostLabel}` : 'Rojo project')),
          // the user, 2026-12-05: "this should have a button on it, say 'View in Projects'": Projects opens with it expanded.
          h('div', { class: 'dv-phead-acts' },
            h('button', { class: 'btn small dv-pview', 'data-tip': 'Start, stop, logs and details on the Projects page', onclick: () => ctx.navigate(`#/projects/${encodeURIComponent(pid)}`) }, 'View in Projects ↗'))),
        h('button', { class: 'btn small dv-pclose', 'aria-label': 'Close', onclick: closePanel }, icon('close'))),
      h('div', { class: 'dv-pbody' },
        h('div', { class: 'dv-psec' }, h('h3', null, 'Synced window'), h('span', { class: 'muted' }, '1 at a time')),
        !picker && !panel.error ? h('p', { class: 'muted' }, 'Loading…') : null,
        picker ? h('div', { class: 'dv-choices' },
          choices.map((c) => (c.holds
            ? choice({ on: true, title: c.title, sub: `Syncing${picker.holder?.userStudio ? ' · your Studio' : ''}`,
              button: h('button', { class: 'btn small', disabled, 'data-tip': onlyHub, onclick: () => pick(pid, { action: 'disconnect' }) }, 'Disconnect') })
            : choice({ title: c.title, sub: `${c.kind}${c.working ? ' · agent working' : ''}`,
              button: h('button', { class: `btn small${c.placeMatches ? ' primary' : ''}`, disabled, 'data-tip': onlyHub, onclick: () => pick(pid, { action: 'move', target_studio_id: c.id }) }, 'Move here') }))),
          choice({ on: !holderId, title: 'None', sub: 'Keep serving, sync no window',
            button: holderId ? h('button', { class: 'btn small', disabled, 'data-tip': onlyHub, onclick: () => pick(pid, { action: 'none' }) }, 'Choose') : null })) : null,
        // The windows it can't sync to, folded: one quiet line, each reason on hover once open.
        picker && refused.length ? h('details', { class: 'dv-refused' },
          h('summary', null, `${refused.length} other${refused.length === 1 ? '' : 's'} can't sync`),
          h('ul', null, refused.map((r) => h('li', { 'data-tip': r.why, tabindex: 0 }, r.title)))) : null,
        panel.error ? h('div', { class: 'dv-err', role: 'alert' }, h('span', { class: 'dot bad' }), h('span', null, panel.error)) : null));
  }

  return () => {
    stop();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('keydown', onKey);
  };
}
