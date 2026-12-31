// @ts-check
// Naming a Studio the gateway cannot ask. A Studio MCP proxy lists every
// window it is connected to, but its name can be missing (the window has no
// title yet) and the place read through execute_luau fails when the Studio
// does not answer. What is left is the machine's Studio processes (pid, window
// title, the place or file on its command line, how long it has run). The
// proxy's id does not appear in any of them, so a process is matched to an
// unknown Studio by elimination: processes that belong to the Studios whose
// place is known are set aside, and what remains is the answer (one process)
// or the candidates (several). Pure. Which process a window is (its launch's
// pid, its place, file or title, its play-session role) is asked of
// launch/processMatch.js, the one matcher close_studio also uses.
// v2: lib/studio-identity.js (whole file).
import { HEALTH_IDENTITY_MAX_CANDIDATES, HEALTH_STARTING_WINDOW_SECONDS, HEALTH_WINDOW_BEFORE_PROCESS_SLACK_MS } from '../../constants/health.js';
import { isTestCopyFile, sameFile } from '../../machines/placeHost.js';
import { claimsProcess, isLaunchedProcess, parseProcessRole, titledPlace } from '../launch/processMatch.js';
import { TEST_COPIES_AGENT_NAME, TEST_COPIES_AGENT_NAME_PURPOSE_MAX_CHARS, TEST_COPIES_REFERENCE_AGENT_NAME } from '../../constants/testCopies.js';

export { claimsProcess, parseProcessRole };

/**
 * @typedef {{pid: number, title?: string|null, file?: string|null, placeId?: number|null, age?: number|null, commandLine?: string|null}} StudioProcess
 *   one Studio process on a machine, as the machine's OS adapter lists it
 * @typedef {{target_studio_id: string, placeId?: number|null, file?: string|null, names?: (string|null|undefined)[], unpublished?: boolean, playSessionRole?: 'server'|'client'|null}} KnownStudio
 * @typedef {{pid: number, title?: string, file?: string, launchPlaceId?: number, processUptimeSeconds?: number, role?: 'server'|'client', editPid?: number, playerNumber?: number}} ProcessSummary
 * @typedef {ProcessSummary | {candidates: ProcessSummary[]}} Identity
 * @typedef {'testCopy'|'playSession'|'agent'|'user'|'startPage'|'unknown'} StudioOwner
 * @typedef {{role: 'server'|'client'|'unknown', parentStudioId: string|null, parentTestCopy: string|null, parentName: string|null, playerNumber: number|null, pid: number|null, sessionGuid: string|null}} PlaySessionInfo
 * @typedef {{target_studio_id: string, listedName?: string|null, placeId?: number|null, placeName?: string|null, reportedName?: string|null, unpublished?: boolean, noPlaceOpen?: boolean, runContext?: 'edit'|'server'|'client'|null, hadEdit?: boolean, localPlayer?: string|null, testCopy?: {target?: string, file?: string|null, processFile?: string|null, pid?: number|null, launchedAt?: number|null, purpose?: string|null, placeId?: string|number|null, project?: string|null, kind?: 'test'|'reference', reference?: string|null}|null, openedAs?: {launched?: boolean, homeScreen?: boolean, pid?: number|null, launchedAt?: number|null, processFile?: string|null, file?: string|null, placeId?: number|null}|null, listedForSeconds?: number|null, firstSeenAt?: number|null, unresponsive?: boolean}} ResolvableStudio
 * @typedef {{process: StudioProcess|null, pid: number|null, identity: Identity|null, owner: StudioOwner, playSession: PlaySessionInfo|null, displayName: string, agentName: string|null, fileName: string|null}} ResolvedStudio
 */

const MINUTE = 60; // not-a-rule: seconds per minute
const HOUR = 60; // not-a-rule: minutes per hour
const DAY = 24; // not-a-rule: hours per day
const SECOND_MS = 1000; // not-a-rule: ms per second, a process's age is in seconds
const GENERIC_PLACE_NAME = /^(?:place\d*|game)$/i;
const PLACE_FILE_NAME = /\.rbxlx?$/i;
const FALLBACK_PLACE_ID_NAME = /^Place\s+\d+$/i;
const PLAYER_NAME = /^player\s*(\d+)$/i;

/** @param {*} file */
const baseName = (file) => String(file || '').split(/[\\/]/).pop() ?? '';
/** @param {*} text */
const lower = (text) => String(text || '').toLowerCase();
/** @param {*} value @returns {number|null} */
const posInt = (value) => { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null; };

/**
 * True when a DataModel name is Roblox's generic placeholder ("Place1", "Game")
 * rather than a real place title.
 * @param {*} name
 */
export const isGenericPlaceName = (name) => GENERIC_PLACE_NAME.test(String(name ?? '').trim());

/**
 * Removes StudioMCP's trailing "(placeId: N)" suffix from a window name.
 * @param {*} text @returns {string|null}
 */
export function stripPlaceIdSuffix(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const cleaned = raw.replace(/\s*\(placeId:\s*\d+\)\s*$/i, '').trim();
  return cleaned || null;
}

/**
 * A place title without its "(placeId: N)" suffix, or null for a file name / empty string.
 * @param {*} listedName @returns {string|null}
 */
export function listedPlaceTitle(listedName) {
  const raw = String(listedName ?? '').trim();
  if (!raw || /\.rbxlx?$/i.test(raw)) return null;
  return stripPlaceIdSuffix(raw);
}

/**
 * Clean human-readable place name (the place's published title on Roblox):
 * prefers StudioMCP's "<Published Title> (placeId: N)" title when present and
 * non-generic (game.Name is often overwritten by Rojo or left as "Place1"),
 * and never returns a .rbxl file name or "(placeId: N)" suffix.
 * @param {string|null|undefined} placeName @param {string|null|undefined} listedName @returns {string|null}
 */
export function cleanPlaceName(placeName, listedName) {
  const listed = listedPlaceTitle(listedName);
  const hasListedPlaceId = Boolean(placeFromListedName(listedName).placeId);
  const rawPlace = typeof placeName === 'string' ? stripPlaceIdSuffix(placeName) : null;
  const place = rawPlace && !PLACE_FILE_NAME.test(rawPlace) ? rawPlace : null;
  if (hasListedPlaceId && listed && !isGenericPlaceName(listed)) return listed;
  if (place && !isGenericPlaceName(place) && !FALLBACK_PLACE_ID_NAME.test(place)) return place;
  if (listed && !isGenericPlaceName(listed)) return listed;
  return place || listed || null;
}

/** @param {'server'|'client'|'unknown'} role @param {number|null} playerNumber @param {string|null} parentName */
export function playSessionLabel(role, playerNumber, parentName) {
  const part = role === 'server' ? 'Server'
    : role === 'client' ? (playerNumber ? `Player ${playerNumber}` : 'Client')
      : 'Playtest';
  if (parentName) return `${parentName} (${part})`;
  if (role === 'server') return 'Playtest server';
  if (role === 'client') return playerNumber ? `Playtest player ${playerNumber}` : 'Playtest client';
  return 'Playtest window';
}

/** "45s", "3m", "2h5m", "1d3h". @param {number} totalSeconds */
export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (s < MINUTE) return `${s}s`;
  const m = Math.floor(s / MINUTE);
  if (m < HOUR) return `${m}m`;
  const h = Math.floor(m / HOUR);
  if (h < DAY) return `${h}h${m % HOUR ? `${m % HOUR}m` : ''}`;
  return `${Math.floor(h / DAY)}d${h % DAY ? `${h % DAY}h` : ''}`;
}

/**
 * What a proxy's own name says: "Name (placeId: 123)" or a place file name.
 * @param {*} name @returns {{placeId: number|null, file: string|null}}
 */
export function placeFromListedName(name) {
  const text = String(name || '');
  const id = /\(placeId:\s*(\d+)\)/i.exec(text);
  return { placeId: id ? Number(id[1]) : null, file: /\.rbxlx?$/i.test(text.trim()) ? baseName(text.trim()) : null };
}

/** @param {KnownStudio} studio */
const namesOf = (studio) => /** @type {string[]} */ ((studio.names || []).filter(Boolean));
/** @param {KnownStudio} studio */
const isKnown = (studio) => Boolean(studio.placeId || studio.file || namesOf(studio).length);

/** @param {StudioProcess} proc @returns {ProcessSummary} */
export function processSummary(proc) {
  const parsed = parseProcessRole(proc);
  const role = parsed.role === 'server' || parsed.role === 'client' ? parsed.role : undefined;
  const launchPlaceId = posInt(proc.placeId);
  return {
    pid: proc.pid,
    ...(proc.title ? { title: proc.title } : {}),
    ...(proc.file ? { file: proc.file } : {}),
    ...(launchPlaceId ? { launchPlaceId } : {}),
    ...(proc.age !== null && proc.age !== undefined ? { processUptimeSeconds: proc.age } : {}),
    ...(role ? { role } : {}),
    ...(parsed.editPid ? { editPid: parsed.editPid } : {}),
    ...(parsed.playerNumber ? { playerNumber: parsed.playerNumber } : {}),
  };
}

/**
 * Every Studio listed on one machine, and that machine's Studio processes.
 * Returns target_studio_id → identity for each Studio nothing is known about:
 * {pid, ...} when one process is left, {candidates: [...]} when several are.
 * @param {KnownStudio[]} studios @param {StudioProcess[]|null|undefined} processes
 * @returns {Map<string, Identity>}
 */
export function identifyStudios(studios, processes) {
  /** @type {Map<string, Identity>} */
  const identities = new Map();
  if (!Array.isArray(processes) || !processes.length) return identities;
  const known = studios.filter(isKnown);
  const unknown = studios.filter((s) => !isKnown(s));
  if (!unknown.length) return identities;
  const left = processes.filter((proc) => !known.some((studio) => claimsProcess(studio, proc)));
  if (!left.length) return identities;
  if (unknown.length === 1 && left.length === 1) {
    identities.set(unknown[0].target_studio_id, processSummary(left[0]));
    return identities;
  }
  const candidates = left.slice(0, HEALTH_IDENTITY_MAX_CANDIDATES).map(processSummary);
  for (const studio of unknown) identities.set(studio.target_studio_id, { candidates });
  return identities;
}

/**
 * The name a process gives its place: the file it opened, else its window
 * title ("<place or file path> - Roblox Studio"). Null when it says nothing.
 * @param {StudioProcess|null|undefined} proc @returns {string|null}
 */
export function processPlaceName(proc) {
  if (proc?.file) return baseName(proc.file);
  const title = String(proc?.title || '').replace(/\s+-\s+Roblox Studio$/i, '').trim();
  return title && lower(title) !== 'roblox studio' ? baseName(title) : null;
}

/**
 * An unpublished place reports the DataModel's generic name ("Game"), so it is
 * named after its file instead, by the same elimination: a name is given only
 * when one unpublished Studio and one unclaimed, non-published process are left.
 * @param {KnownStudio[]} studios @param {StudioProcess[]|null|undefined} processes
 * @returns {Map<string, string>}
 */
export function nameUnpublishedStudios(studios, processes) {
  /** @type {Map<string, string>} */
  const names = new Map();
  if (!Array.isArray(processes) || !processes.length) return names;
  const unpublished = studios.filter((s) => s.unpublished);
  if (unpublished.length !== 1) return names;
  const known = studios.filter((s) => !s.unpublished && isKnown(s));
  const left = processes.filter((proc) => !proc.placeId && !known.some((studio) => claimsProcess(studio, proc)));
  const name = left.length === 1 ? processPlaceName(left[0]) : null;
  if (name) names.set(unpublished[0].target_studio_id, name);
  return names;
}

/** @param {ProcessSummary} proc */
function processLabel(proc) {
  const parts = [`pid ${proc.pid}`];
  if (proc.title) parts.push(`"${proc.title}"`);
  if (proc.file) parts.push(baseName(proc.file));
  else if (proc.launchPlaceId) parts.push(`launched for place ${proc.launchPlaceId}`);
  if (proc.processUptimeSeconds !== undefined) parts.push(`up ${formatDuration(proc.processUptimeSeconds)}`);
  return parts.join(' ');
}

/**
 * A name for a Studio that has none, built only from what the gateway knows
 * without asking the Studio. Never just the id.
 * @param {{unresponsive: boolean, identity?: Identity|null, listedForSeconds?: number|null}} o
 */
export function describeUnknownStudio({ unresponsive, identity, listedForSeconds }) {
  const details = [];
  if (identity && 'pid' in identity) details.push(processLabel(identity));
  else if (identity && 'candidates' in identity && identity.candidates.length) details.push(`one of: ${identity.candidates.map(processLabel).join('; ')}`);
  if (listedForSeconds !== null && listedForSeconds !== undefined) details.push(`listed for ${formatDuration(listedForSeconds)}`);
  return `${unresponsive ? 'Unresponsive' : 'Unidentified'} Studio${details.length ? ` (${details.join(', ')})` : ''}`;
}

/**
 * Full per-machine Studio identification: ties every listed Studio connection
 * to its OS process, owner (testCopy, playSession, agent, user, startPage, or
 * unknown), parent play-session link, and clean readable name. Pure.
 * A launch's recorded pid is pinned only while that process is still the launch's (processMatch.js
 * isLaunchedProcess): its age is judged against listedAt, when the process list was taken (none: not judged).
 * A Start Page window is never given a process that started after the window was first listed (firstSeenAt).
 * @param {ResolvableStudio[]} studios
 * @param {StudioProcess[]|null|undefined} processes
 * @param {{listedAt?: number|null}} [o]
 * @returns {Map<string, ResolvedStudio>}
 */
export function resolveStudios(studios, processes, { listedAt = null } = {}) {
  const procs = (Array.isArray(processes) ? processes : []).map((proc) => ({ proc, info: parseProcessRole(proc) }));
  /** @type {Set<number>} */
  const claimedPids = new Set();
  /** @type {Map<string, {proc: StudioProcess, info: ReturnType<typeof parseProcessRole>}>} */
  const bound = new Map();
  /** @type {Map<string, string>} */
  const fileNames = new Map();
  /** @type {Map<string, Identity>} */
  const identities = new Map();
  /** @type {Map<string, PlaySessionInfo>} */
  const playSessions = new Map();

  const bind = (/** @type {string} */ id, /** @type {{proc: StudioProcess, info: ReturnType<typeof parseProcessRole>}} */ entry) => {
    bound.set(id, entry);
    claimedPids.add(entry.proc.pid);
  };
  const unclaimed = () => procs.filter((p) => !claimedPids.has(p.proc.pid));
  const isPlayProc = (/** @type {{info: ReturnType<typeof parseProcessRole>}} */ p) => p.info.role === 'server' || p.info.role === 'client';
  const fileMatches = (/** @type {string|null|undefined} */ a, /** @type {string|null|undefined} */ b) => Boolean(a && b && (sameFile(a, b) || lower(baseName(a)) === lower(baseName(b))));
  /** @param {ResolvableStudio} s */
  const knownOf = (s) => {
    const fromName = placeFromListedName(s.listedName);
    const title = listedPlaceTitle(s.listedName);
    return {
      target_studio_id: s.target_studio_id,
      placeId: posInt(s.placeId) || posInt(fromName.placeId) || posInt(s.openedAs?.placeId),
      file: s.testCopy?.file || s.openedAs?.file || fromName.file,
      names: [s.placeName, s.reportedName, title].filter(Boolean),
    };
  };
  /** @param {ResolvableStudio} s */
  const playerNumberOf = (s) => {
    const m = PLAYER_NAME.exec(String(s.localPlayer || '').trim()) || PLAYER_NAME.exec(String(s.reportedName || '').trim());
    return m ? Number(m[1]) : null;
  };
  /** @param {ResolvableStudio} s */
  const isConfirmedServer = (s) => !s.testCopy && !s.openedAs?.launched && !s.hadEdit && !s.listedName
    && (s.runContext === 'server' || lower(s.reportedName) === 'server');
  /** @param {ResolvableStudio} s */
  const isConfirmedClient = (s) => !s.testCopy && !s.openedAs?.launched && !s.hadEdit && s.runContext === 'client';
  /** @param {ResolvableStudio} s */
  const parentDisplayName = (s) => {
    if (s.testCopy?.purpose) return s.testCopy.purpose;
    const clean = cleanPlaceName(s.placeName, s.listedName);
    if (clean) return clean;
    const file = s.testCopy?.file || s.openedAs?.file || fileNames.get(s.target_studio_id) || bound.get(s.target_studio_id)?.proc.file;
    return file ? baseName(file) : null;
  };

  // Pass 1: Pin known PIDs (test copies and open_place launches), else their unique non-play-session process by file/place.
  for (const s of studios) {
    const knownPid = posInt(s.testCopy?.pid) || posInt(s.openedAs?.pid);
    if (knownPid) {
      // Only while that pid is still the launch's: not younger than it, not showing another place or file.
      const launch = posInt(s.testCopy?.pid)
        ? { launchedAt: s.testCopy?.launchedAt ?? null, processFile: s.testCopy?.processFile ?? null, place: { file: s.testCopy?.file ?? null } }
        : { launchedAt: s.openedAs?.launchedAt ?? null, processFile: s.openedAs?.processFile ?? null, place: { file: s.openedAs?.file ?? null, place_id: s.openedAs?.placeId ?? null } };
      const hit = unclaimed().find((p) => p.proc.pid === knownPid && isLaunchedProcess(p.proc, launch, listedAt ?? Number.NaN, sameFile));
      if (hit) { bind(s.target_studio_id, hit); continue; }
    }
    const ownFile = s.testCopy?.file || s.openedAs?.file;
    if (ownFile) {
      const matches = unclaimed().filter((p) => !isPlayProc(p) && fileMatches(p.proc.file, ownFile));
      if (matches.length === 1) { bind(s.target_studio_id, matches[0]); continue; }
    }
    const ownPlace = posInt(s.openedAs?.placeId);
    if (ownPlace && !s.testCopy) {
      const matches = unclaimed().filter((p) => !isPlayProc(p) && posInt(p.proc.placeId) === ownPlace);
      if (matches.length === 1) bind(s.target_studio_id, matches[0]);
    }
  }

  // Pass 2: Match known regular (Edit / published / file) Studios to unclaimed non-play-session processes.
  for (const s of studios) {
    if (bound.has(s.target_studio_id) || s.noPlaceOpen || isConfirmedServer(s) || isConfirmedClient(s)) continue;
    const k = knownOf(s);
    if (!isKnown(k)) continue;
    const matches = unclaimed().filter((p) => !isPlayProc(p) && claimsProcess(k, p.proc));
    if (matches.length === 1) bind(s.target_studio_id, matches[0]);
  }
  // Unpublished local place opened by hand: name after its file by elimination against non-play-session, non-published processes.
  const unpublished = studios.filter((s) => !bound.has(s.target_studio_id) && s.unpublished && !s.testCopy && !s.noPlaceOpen && !isConfirmedServer(s) && !isConfirmedClient(s));
  if (unpublished.length === 1) {
    const left = unclaimed().filter((p) => !isPlayProc(p) && !posInt(p.proc.placeId) && !p.info.startPage && Boolean(processPlaceName(p.proc)));
    if (left.length === 1) {
      bind(unpublished[0].target_studio_id, left[0]);
      const name = processPlaceName(left[0].proc);
      if (name) fileNames.set(unpublished[0].target_studio_id, name);
    }
  }

  // Pass 3: Match Start Page Studios ("Place is not open") to unclaimed non-place, non-play-session processes.
  const startPages = studios.filter((s) => !bound.has(s.target_studio_id) && s.noPlaceOpen);
  if (startPages.length) {
    // One whose title names a place has it open, whatever its command line leaves out. With no window left (its tool link
    // never came back) it would be a second answer for every home screen after it.
    const startProcs = unclaimed().filter((p) => !isPlayProc(p) && !posInt(p.proc.placeId) && !p.proc.file && !titledPlace(p.proc));
    // One left on its Start Page by a place that never opened names that place on its command line, so its process is
    // not among these: without the times, the next empty Studio's process was taken for its window.
    const couldBe = (/** @type {ResolvableStudio} */ s, /** @type {{proc: StudioProcess}} */ p) => !(listedAt && s.firstSeenAt && p.proc.age != null
      && s.firstSeenAt < listedAt - p.proc.age * SECOND_MS - HEALTH_WINDOW_BEFORE_PROCESS_SLACK_MS);
    let pairs = startPages.flatMap((s) => startProcs.filter((p) => couldBe(s, p)).map((p) => ({ s, p })));
    // A Studio with a place on its command line that no window has yet may be one of these windows (see above).
    const hidden = unclaimed().some((p) => !isPlayProc(p) && (posInt(p.proc.placeId) || p.proc.file));
    const onlyOne = (/** @type {ResolvableStudio} */ s) => pairs.filter((x) => x.s === s).length === 1;
    // As many windows as there are processes any of them can be: those processes are all theirs, whichever is whose, so no
    // other window's. Without this, two empty Studios left open together kept every later one unknown.
    const dropSharedOut = () => {
      for (const one of startPages) {
        const own = new Set(pairs.filter((x) => x.s === one).map((x) => x.p));
        const sharing = new Set(startPages.filter((s) => pairs.some((x) => x.s === s) && pairs.every((x) => x.s !== s || own.has(x.p))));
        if (own.size && sharing.size === own.size) pairs = pairs.filter((x) => sharing.has(x.s) || !own.has(x.p));
      }
    };
    for (;;) {
      if (!hidden) dropSharedOut();
      // Never a guess between two. A window that can be only one process has it, though a later window could be it too:
      // that one is then told by what is left. Without this, one empty Studio left open kept every later one unknown.
      const sure = pairs.filter(({ s, p }) => onlyOne(s) && !pairs.some((x) => x.p === p && x.s !== s && (hidden || onlyOne(x.s))));
      if (!sure.length) break;
      for (const { s, p } of sure) bind(s.target_studio_id, p);
      if (hidden) break;
      pairs = pairs.filter((x) => !sure.some(({ s, p }) => x.s === s || x.p === p));
    }
  }

  /** Find which open Studio spawned a play-session process (via -editpid, -localProjectFile, server's -parentPid, or unique placeId). */
  const findParentForProc = (/** @type {{proc: StudioProcess, info: ReturnType<typeof parseProcessRole>}} */ entry) => {
    const { proc, info } = entry;
    let editPid = info.editPid;
    if (!editPid && info.parentPid) {
      const serverProc = procs.find((p) => p.proc.pid === info.parentPid);
      if (serverProc?.info.editPid) editPid = serverProc.info.editPid;
    }
    if (editPid) {
      const byPid = studios.find((s) => bound.get(s.target_studio_id)?.proc.pid === editPid || posInt(s.testCopy?.pid) === editPid || posInt(s.openedAs?.pid) === editPid);
      if (byPid) return byPid;
    }
    if (proc.file) {
      const byFile = studios.find((s) => fileMatches(s.testCopy?.file, proc.file) || fileMatches(s.openedAs?.file, proc.file) || fileMatches(bound.get(s.target_studio_id)?.proc.file, proc.file));
      if (byFile) return byFile;
    }
    const pidPlace = posInt(proc.placeId);
    if (pidPlace) {
      const byPlace = studios.filter((s) => !isConfirmedServer(s) && !isConfirmedClient(s) && !s.noPlaceOpen && (posInt(s.placeId) === pidPlace || posInt(placeFromListedName(s.listedName).placeId) === pidPlace));
      if (byPlace.length === 1) return byPlace[0];
    }
    return null;
  };

  /** Record a play-session link from a bound or matched process (and/or role). */
  const recordPlaySession = (/** @type {ResolvableStudio} */ s, /** @type {'server'|'client'|'unknown'} */ role, /** @type {{proc: StudioProcess, info: ReturnType<typeof parseProcessRole>}|null} */ entry, /** @type {ResolvableStudio|null} */ parent) => {
    const playerNumber = playerNumberOf(s) ?? entry?.info.playerNumber ?? null;
    playSessions.set(s.target_studio_id, {
      role,
      parentStudioId: parent?.target_studio_id ?? null,
      parentTestCopy: parent?.testCopy ? parent.target_studio_id : null,
      parentName: parent ? parentDisplayName(parent) : null,
      playerNumber,
      pid: entry?.proc.pid ?? null,
      sessionGuid: entry?.info.sessionGuid ?? null,
    });
  };

  // Pass 4a: Match confirmed play-session Server Studios to StartServer processes.
  const serverStudios = studios.filter((s) => !bound.has(s.target_studio_id) && isConfirmedServer(s));
  for (const s of serverStudios) {
    const candidates = unclaimed().filter((p) => p.info.role === 'server');
    const sPlace = posInt(s.placeId);
    const byPlace = sPlace ? candidates.filter((p) => posInt(p.proc.placeId) === sPlace || posInt(findParentForProc(p)?.placeId) === sPlace) : candidates;
    const pool = byPlace.length ? byPlace : candidates;
    if (pool.length === 1) {
      bind(s.target_studio_id, pool[0]);
      recordPlaySession(s, 'server', pool[0], findParentForProc(pool[0]));
    } else if (pool.length > 1) {
      const parents = new Set(pool.map((p) => findParentForProc(p)?.target_studio_id ?? null));
      const onlyParent = parents.size === 1 ? findParentForProc(pool[0]) : null;
      recordPlaySession(s, 'server', null, onlyParent);
    } else {
      recordPlaySession(s, 'server', null, null);
    }
  }

  // Pass 4b: Match confirmed play-session Client Studios (Player 1, Player 2, ...) to StartClient processes.
  const clientStudios = studios.filter((s) => !bound.has(s.target_studio_id) && isConfirmedClient(s));
  for (const s of clientStudios) {
    const num = playerNumberOf(s);
    const candidates = unclaimed().filter((p) => p.info.role === 'client');
    if (num !== null) {
      const exact = candidates.filter((p) => p.info.playerNumber === num);
      if (exact.length === 1) {
        bind(s.target_studio_id, exact[0]);
        recordPlaySession(s, 'client', exact[0], findParentForProc(exact[0]));
        continue;
      }
    }
    if (candidates.length === 1) {
      bind(s.target_studio_id, candidates[0]);
      recordPlaySession(s, 'client', candidates[0], findParentForProc(candidates[0]));
      continue;
    }
    if (candidates.length > 1) {
      const parents = new Set(candidates.map((p) => findParentForProc(p)?.target_studio_id ?? null));
      const onlyParent = parents.size === 1 ? findParentForProc(candidates[0]) : null;
      recordPlaySession(s, 'client', null, onlyParent);
    } else {
      recordPlaySession(s, 'client', null, null);
    }
  }

  // Pass 4c: Still-booting / unprobed untitled Studios when EVERY remaining process is a play-session child of one parent.
  const unprobedUntitled = studios.filter((s) => !bound.has(s.target_studio_id) && !playSessions.has(s.target_studio_id)
    && !s.testCopy && !s.openedAs?.launched && !s.listedName && !posInt(s.placeId) && !s.noPlaceOpen && !s.hadEdit);
  if (unprobedUntitled.length) {
    const left = unclaimed();
    if (left.length && left.every(isPlayProc)) {
      const parents = new Set(left.map((p) => findParentForProc(p)?.target_studio_id ?? null));
      const onlyParent = parents.size === 1 ? findParentForProc(left[0]) : null;
      if (unprobedUntitled.length === 1 && left.length === 1) {
        const entry = left[0];
        bind(unprobedUntitled[0].target_studio_id, entry);
        recordPlaySession(unprobedUntitled[0], entry.info.role === 'server' || entry.info.role === 'client' ? entry.info.role : 'unknown', entry, findParentForProc(entry));
      } else if (onlyParent) {
        const roles = new Set(left.map((p) => p.info.role));
        const sharedRole = roles.size === 1 && (left[0].info.role === 'server' || left[0].info.role === 'client') ? left[0].info.role : 'unknown';
        for (const s of unprobedUntitled) recordPlaySession(s, sharedRole, null, onlyParent);
      }
    }
  }

  // Pass 5: Remaining unknown Studios get elimination identity from genuinely unclaimed processes.
  const remainingUnknown = studios.filter((s) => !bound.has(s.target_studio_id) && !playSessions.has(s.target_studio_id) && !s.noPlaceOpen && !isKnown(knownOf(s)));
  if (remainingUnknown.length) {
    const left = unclaimed();
    if (remainingUnknown.length === 1 && left.length === 1) {
      bind(remainingUnknown[0].target_studio_id, left[0]);
      identities.set(remainingUnknown[0].target_studio_id, processSummary(left[0].proc));
    } else if (left.length) {
      const candidates = left.slice(0, HEALTH_IDENTITY_MAX_CANDIDATES).map((p) => processSummary(p.proc));
      for (const s of remainingUnknown) identities.set(s.target_studio_id, { candidates });
    }
  }

  // Pass 6: Finalize owner, identity and clean human-readable names for every Studio.
  /** @type {Map<string, ResolvedStudio>} */
  const out = new Map();
  for (const s of studios) {
    const id = s.target_studio_id;
    const entry = bound.get(id) ?? null;
    const proc = entry?.proc ?? null;
    const ps = playSessions.get(id) ?? null;
    const fileName = fileNames.get(id) ?? null;
    const fromName = placeFromListedName(s.listedName);
    const cleanPlace = cleanPlaceName(s.placeName, s.listedName);
    const procFile = proc?.file || s.testCopy?.file || s.openedAs?.file || fromName.file || fileName || null;
    const copyFile = isTestCopyFile(procFile) || isTestCopyFile(s.listedName);

    /** @type {StudioOwner} */
    let owner;
    if (s.testCopy) owner = 'testCopy';
    else if (ps) owner = 'playSession';
    // A Studio kept open between copies: its command line still names the last copy's file, but no place is open.
    else if (s.openedAs?.homeScreen) owner = 'startPage';
    else if (s.openedAs?.launched || copyFile) owner = 'agent';
    else if (s.noPlaceOpen) owner = 'startPage';
    else if (cleanPlace || posInt(s.placeId) || posInt(fromName.placeId) || procFile || (proc && processPlaceName(proc))) owner = 'user';
    else owner = 'unknown';

    const identity = identities.get(id) ?? (proc && (owner === 'startPage' || owner === 'playSession') ? processSummary(proc) : null);

    /** @type {string} */
    let displayName;
    /** @type {string|null} */
    let agentName = null;
    if (owner === 'testCopy' && s.testCopy?.kind === 'reference' && s.testCopy.reference) {
      // TEST_COPIES_REFERENCE_COPIES: a reference copy is named after its place file, never its project.
      displayName = String(s.testCopy.reference);
      const purpose = String(s.testCopy.purpose ?? '').trim();
      agentName = TEST_COPIES_REFERENCE_AGENT_NAME.replace('{name}', displayName)
        + (purpose && purpose.length <= TEST_COPIES_AGENT_NAME_PURPOSE_MAX_CHARS ? `: ${purpose}` : '');
    } else if (owner === 'testCopy') {
      displayName = s.testCopy?.purpose || cleanPlace || (procFile ? baseName(procFile) : 'Playtest copy');
      // TEST_COPIES_AGENT_NAME: "<game> (test copy)[: <short purpose>]", never the .rbxl file name.
      const project = s.testCopy?.project && !/^\d+$/.test(String(s.testCopy.project)) ? String(s.testCopy.project) : null;
      const purpose = String(s.testCopy?.purpose ?? '').trim();
      const fromPlace = posInt(s.testCopy?.placeId) ? `Place ${s.testCopy?.placeId}` : null;
      agentName = TEST_COPIES_AGENT_NAME.replace('{game}', project || cleanPlace || fromPlace || 'Unidentified Studio')
        + (purpose && purpose.length <= TEST_COPIES_AGENT_NAME_PURPOSE_MAX_CHARS ? `: ${purpose}` : '');
    } else if (owner === 'playSession' && ps) {
      displayName = playSessionLabel(ps.role, ps.playerNumber, ps.parentName);
      agentName = displayName;
    } else if (owner === 'startPage') {
      displayName = 'Studio Start Page';
      agentName = 'Studio Start Page';
    } else if (owner === 'user' || owner === 'agent') {
      const isPublished = Boolean(posInt(s.placeId) || posInt(fromName.placeId));
      const cleanReported = s.reportedName && !PLACE_FILE_NAME.test(String(s.reportedName)) ? stripPlaceIdSuffix(s.reportedName) : null;
      const procTitle = (() => {
        const title = String(proc?.title || '').replace(/\s+-\s+Roblox Studio$/i, '').trim();
        return title && lower(title) !== 'roblox studio' && !PLACE_FILE_NAME.test(title) ? stripPlaceIdSuffix(title) : null;
      })();
      if (isPublished) {
        displayName = cleanPlace || procTitle || cleanReported || 'Unidentified Studio';
      } else {
        // Studio's default place name ("Game", read while a file loads) never wins over the file it opened.
        const named = cleanPlace && !isGenericPlaceName(cleanPlace) ? cleanPlace : null;
        displayName = named || (fileName ? baseName(fileName) : null) || (procFile ? baseName(procFile) : null) || (proc ? processPlaceName(proc) : null) || cleanPlace || stripPlaceIdSuffix(s.reportedName) || 'Unidentified Studio';
        if (fileName) agentName = fileName;
      }
    } else {
      const fromProc = proc ? processPlaceName(proc) : null;
      displayName = fromProc
        || (s.unresponsive ? 'Unresponsive Studio'
          : s.listedForSeconds !== null && s.listedForSeconds !== undefined && s.listedForSeconds < HEALTH_STARTING_WINDOW_SECONDS ? 'Opening Studio' : 'Unidentified Studio');
    }

    out.set(id, {
      process: proc,
      pid: proc?.pid ?? posInt(s.testCopy?.pid) ?? posInt(s.openedAs?.pid) ?? ps?.pid ?? null,
      identity,
      owner,
      playSession: ps,
      displayName,
      agentName,
      fileName,
    });
  }
  return out;
}
