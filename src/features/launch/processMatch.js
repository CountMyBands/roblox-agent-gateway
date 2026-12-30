// @ts-check
// "Which OS process is this Studio": the one place the gateway answers it, with close_studio's rules as the reference.
// - A launch's recorded pid counts only while it is still that launch's Studio (launchedProcess / isLaunchedProcess):
//   not younger than the launch (the OS reuses numbers, STUDIO_LAUNCH_PID_REUSE_SLACK_MS) and not showing another
//   place or file; a test copy's process must also still hold the copy's file (holdsFile).
// - A listed window the gateway can't tie to a pid is matched by the place on the process's command line, its file,
//   or its window title (Windows titles a window "<place or file> - Roblox Studio", STUDIO_PROCESS_WINDOW_TITLE)
//   (claimsProcess); a multi-client test's server and client processes are never an Edit window's.
// Used by close_studio, the gateway's restart, the launcher's own closes and its never-open-twice check, test copies,
// the window panel's process (studios/identity.js) and screenshots (devices). Pure.
// v2: lib/studio-identity.js:34-42 (claimsProcess); lib/test-copies.js:382 (pid and file).
import { baseName, sameFile } from '../../machines/placeHost.js';
import { STUDIO_LAUNCH_PID_REUSE_SLACK_MS, STUDIO_PROCESS_WINDOW_TITLE } from '../../constants/launches.js';

/**
 * @typedef {{pid: number, age?: number|null, placeId?: number|null, file?: string|null, title?: string|null, commandLine?: string|null}} ListedProcess
 *   one Studio process as a machine lists it (placeHost.js PlaceProcess, studios/identity.js StudioProcess)
 * @typedef {{pid?: number|null, launchedAt?: number|null, processFile?: string|null, place?: {place_id?: number|null, file?: string|null}|null}} LaunchOf
 *   what the gateway recorded when it launched a window: its pid, when, the place or file it opened, and (for a warm-recycled Studio) the original file on its OS command line
 * @typedef {{placeId?: number|null, file?: string|null, names?: (string|null|undefined)[], playSessionRole?: 'server'|'client'|null}} ClaimedStudio
 *   what is known about a listed window without asking it
 */

/** The text a window title starts with before the place name ends ('{name} - Roblox Studio' → ' - '). */
const TITLE_SEPARATOR = STUDIO_PROCESS_WINDOW_TITLE.replace('{name}', '').split('Roblox Studio')[0];
/** What a window's title says while Studio sits on its home screen: its own name, and no place before it. */
const HOME_TITLE = STUDIO_PROCESS_WINDOW_TITLE.slice(STUDIO_PROCESS_WINDOW_TITLE.indexOf(TITLE_SEPARATOR) + TITLE_SEPARATOR.length);
const STUDIO_PLAYER_INSTANCE = /^studioplayer_(\d+)$/i;
const lower = (/** @type {*} */ t) => String(t ?? '').toLowerCase();
/** @param {*} value @returns {number|null} */
const posInt = (value) => { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null; };
/** A process's age is in seconds. */
const SECOND_MS = 1000;

/**
 * What a Roblox Studio process's command line says about its role:
 *   - `-task StartServer` / `-instanceId StudioServer` → local multi-client Server
 *   - `-task StartClient` / `-instanceId StudioPlayer_N` → local multi-client Player (N + 1)
 *   - `-editpid <pid>` → the parent Edit Studio's PID
 *   - `-parentPid <pid>` → launcher/server PID
 *   - `-playTestSessionGuid <guid>` → groups a Server and its Players
 *   - no task, no place, no file → Studio Start Page (no place open)
 * Pure.
 * @param {ListedProcess|null|undefined} proc
 * @returns {{role: 'edit'|'server'|'client'|null, editPid: number|null, parentPid: number|null, playerNumber: number|null, sessionGuid: string|null, startPage: boolean}}
 */
export function parseProcessRole(proc) {
  const line = String(proc?.commandLine ?? '');
  // A Studio that relaunched itself after updating names its task in -launchIntentString JSON ("task":"EditFile").
  const taskMatch = /(?:^|\s)-task\s+(\S+)|[+]task:([^+\s]+)|\\*"task\\*"\s*:\s*\\*"(\w+)/i.exec(line);
  const task = lower(taskMatch?.slice(1).find(Boolean) ?? '');
  const instMatch = /(?:^|\s)-instanceId\s+(\S+)/i.exec(line);
  const instanceId = instMatch?.[1] ?? '';
  const playerMatch = STUDIO_PLAYER_INSTANCE.exec(instanceId);
  const playerNumber = playerMatch ? Number(playerMatch[1]) + 1 : null;
  /** @type {'edit'|'server'|'client'|null} */
  let role = null;
  if (task === 'startserver' || lower(instanceId) === 'studioserver') role = 'server';
  else if (task === 'startclient' || playerNumber !== null) role = 'client';
  else if (task === 'editfile' || task === 'editplace') role = 'edit';
  const editPid = posInt(/(?:^|\s)-editpid\s+(\d+)/i.exec(line)?.[1]);
  const parentPid = posInt(/(?:^|\s)-parentPid\s+(\d+)/i.exec(line)?.[1]);
  const sessionGuid = /(?:^|\s)-playTestSessionGuid\s+([0-9a-f-]+)/i.exec(line)?.[1] ?? null;
  const hasPlace = Boolean(posInt(proc?.placeId) || proc?.file);
  const looksLikeStartPage = Boolean(line) && !role && !hasPlace && /(?:^|\s)-(?:userid|baseUrl|channel|parentPid)\b/i.test(line);
  return { role, editPid, parentPid, playerNumber, sessionGuid, startPage: looksLikeStartPage };
}

/**
 * What a Studio process's window title says is open: '' on the home screen, the title when it names anything else, and
 * null when the machine gives no title (a Mac, or a Studio in another session's desktop). Pure.
 * @param {ListedProcess} proc @returns {string|null}
 */
export function titledPlace(proc) {
  const title = String(proc.title ?? '').trim();
  if (!title) return null;
  return lower(title) === lower(HOME_TITLE) ? '' : title;
}

/**
 * STUDIO_CLOSE_EMPTY_ARE_ALIKE: the longest running Studio process proven to have no place open, or null. Proven by its
 * title (the home screen) or by its own log (noPlace, placeHost.js withLogPlaces); one that shows nothing is no proof.
 * @template {ListedProcess & {noPlace?: boolean}} P
 * @param {P[]} procs @param {(pid: number) => boolean} [taken]  a Studio kept for something else
 * @returns {P|null}
 */
export function emptyStudio(procs, taken = () => false) {
  const empty = procs.filter((p) => {
    const title = titledPlace(p);
    return !posInt(p.placeId) && !p.file && !isPlayProcess(p) && (title === '' || (title === null && p.noPlace === true)) && !taken(p.pid);
  });
  return empty.sort((a, b) => Number(b.age ?? 0) - Number(a.age ?? 0))[0] ?? null;
}

/** A multi-client test's own Studio: its server or one of its clients. @param {ListedProcess} proc */
export const isPlayProcess = (proc) => { const { role } = parseProcessRole(proc); return role === 'server' || role === 'client'; };

/**
 * The multi-client tests running in a process list: each one's Studios (its server and clients) and the Edit Studio that
 * started it. A client belongs to its server by -parentPid, else by the test's session guid, else by the Edit pid both
 * name, else to the only server there is; clients whose server is gone count as a test of their own. Pure.
 * @param {ListedProcess[]} procs
 * @returns {{editPid: number|null, file: string|null, studios: number}[]} studios: its server and clients running now
 */
export function playTestsOf(procs) {
  const play = procs.filter(isPlayProcess).map((proc) => ({ proc, info: parseProcessRole(proc) }));
  const servers = play.filter((p) => p.info.role === 'server');
  /** @type {Map<string, {editPid: number|null, file: string|null, studios: number}>} */
  const tests = new Map();
  for (const p of play) {
    const server = p.info.role === 'server' ? p
      : servers.find((s) => s.proc.pid === p.info.parentPid)
        ?? servers.find((s) => p.info.sessionGuid && s.info.sessionGuid === p.info.sessionGuid)
        ?? servers.find((s) => p.info.editPid && s.info.editPid === p.info.editPid)
        ?? (servers.length === 1 && !p.info.sessionGuid && !p.info.editPid ? servers[0] : null);
    const key = server ? `server:${server.proc.pid}` : `gone:${p.info.sessionGuid ?? p.info.editPid ?? ''}`;
    const test = tests.get(key) ?? { editPid: null, file: null, studios: 0 };
    test.editPid ??= server?.info.editPid ?? p.info.editPid;
    test.file ??= server?.proc.file ?? p.proc.file ?? null;
    test.studios += 1;
    tests.set(key, test);
  }
  return [...tests.values()];
}

/**
 * Does this process belong to a Studio whose place is known? By the place on its command line, its file (by name,
 * whichever folder), or its window title. A normal Edit Studio never claims a multi-client StartServer/StartClient
 * child process; a play-session window (playSessionRole) claims only a child of its role.
 * @param {ClaimedStudio} studio @param {ListedProcess} proc
 */
export function claimsProcess(studio, proc) {
  const parsed = parseProcessRole(proc);
  const procPlayRole = parsed.role === 'server' || parsed.role === 'client' ? parsed.role : null;
  if (studio.playSessionRole) {
    if (procPlayRole !== studio.playSessionRole) return false;
  } else if (procPlayRole) {
    return false;
  }
  if (studio.placeId && posInt(proc.placeId) === studio.placeId) return true;
  if (studio.file && proc.file && (sameFile(proc.file, studio.file) || lower(baseName(proc.file)) === lower(baseName(studio.file)))) return true;
  const names = (studio.names ?? []).filter(Boolean);
  if (proc.title && names.some((name) => lower(proc.title).startsWith(`${lower(name)}${TITLE_SEPARATOR}`))) return true;
  if (proc.title && studio.file && lower(proc.title).includes(lower(baseName(studio.file)))) return true;
  return false;
}

/**
 * Whether the process at a window's recorded pid is still the Studio the gateway launched there: it shows that place
 * (or says none), and it is not younger than the launch (the OS gave the number to a newer process,
 * STUDIO_LAUNCH_PID_REUSE_SLACK_MS). With no now (NaN) the age is not judged.
 * @param {ListedProcess} proc @param {LaunchOf|null|undefined} opened
 * @param {number} now  when the list was taken @param {(a: *, b: *) => boolean} same  file equality (placeHost.js sameFile)
 */
export function isLaunchedProcess(proc, opened, now, same = sameFile) {
  const tooYoung = proc.age != null && opened?.launchedAt && proc.age * SECOND_MS < now - opened.launchedAt - STUDIO_LAUNCH_PID_REUSE_SLACK_MS;
  const expectedFile = opened?.processFile || opened?.place?.file;
  const otherPlace = (opened?.place?.place_id && proc.placeId && proc.placeId !== opened.place.place_id)
    || (expectedFile && proc.file && !same(proc.file, expectedFile));
  return !tooYoung && !otherPlace;
}

/**
 * The process at a launch's recorded pid while it is still that launch's Studio (isLaunchedProcess), else null.
 * holdsFile: it must also name the launch's file on its command line, not merely no other file (a test copy, whose
 * file is what it is: TEST_COPIES_CLOSE_MATCHES_PID_AND_FILE; the gateway's restart; closing a copy that never connected).
 * @template {ListedProcess} P
 * @param {P[]} procs @param {LaunchOf|null|undefined} opened
 * @param {number} now  when the list was taken (NaN: the age is not judged) @param {{holdsFile?: boolean}} [o]
 * @returns {P|null}
 */
export function launchedProcess(procs, opened, now, { holdsFile = false } = {}) {
  const pid = opened?.pid;
  if (!pid) return null;
  const proc = procs.find((p) => p.pid === pid);
  if (!proc || !isLaunchedProcess(proc, opened, now)) return null;
  const expectedFile = opened?.processFile || opened?.place?.file;
  // processFile '': a Studio started on its home screen, so its command line names no file at all.
  const startedEmpty = opened?.processFile === '' && !proc.file && !proc.placeId;
  if (holdsFile && expectedFile && !startedEmpty && !sameFile(proc.file, expectedFile)) return null;
  return proc;
}
