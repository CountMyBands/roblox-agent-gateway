// @ts-check
// Naming a Studio the gateway cannot ask. A Studio MCP proxy lists every
// window it is connected to, but its name can be missing (the window has no
// title yet) and the place read through execute_luau fails when the Studio
// does not answer. What is left is the machine's Studio processes (pid, window
// title, the place or file on its command line, how long it has run). The
// proxy's id does not appear in any of them, so a process is matched to an
// unknown Studio by elimination: processes that belong to the Studios whose
// place is known are set aside, and what remains is the answer (one process)
// or the candidates (several). Pure.
// v2: lib/studio-identity.js (whole file).
import { HEALTH_IDENTITY_MAX_CANDIDATES } from '../../constants/health.js';

/**
 * @typedef {{pid: number, title?: string|null, file?: string|null, placeId?: number|null, age?: number|null}} StudioProcess
 *   one Studio process on a machine, as the machine's OS adapter lists it
 * @typedef {{target_studio_id: string, placeId?: number|null, file?: string|null, names?: (string|null|undefined)[], unpublished?: boolean}} KnownStudio
 * @typedef {{pid: number, title?: string, file?: string, launchPlaceId?: number, processUptimeSeconds?: number}} ProcessSummary
 * @typedef {ProcessSummary | {candidates: ProcessSummary[]}} Identity
 */

const MINUTE = 60; // not-a-rule: seconds per minute
const HOUR = 60; // not-a-rule: minutes per hour
const DAY = 24; // not-a-rule: hours per day

/** @param {*} file */
const baseName = (file) => String(file || '').split(/[\\/]/).pop() ?? '';
/** @param {*} text */
const lower = (text) => String(text || '').toLowerCase();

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

/**
 * Does this process belong to a Studio whose place is known?
 * @param {KnownStudio} studio @param {StudioProcess} proc
 */
export function claimsProcess(studio, proc) {
  if (studio.placeId && proc.placeId === studio.placeId) return true;
  if (studio.file && proc.file && lower(baseName(proc.file)) === lower(studio.file)) return true;
  // Windows titles a window "<place or file> - Roblox Studio".
  if (proc.title && namesOf(studio).some((name) => lower(proc.title).startsWith(`${lower(name)} - `))) return true;
  if (proc.title && studio.file && lower(proc.title).includes(lower(studio.file))) return true;
  return false;
}

/** @param {StudioProcess} proc @returns {ProcessSummary} */
export function processSummary(proc) {
  return {
    pid: proc.pid,
    ...(proc.title ? { title: proc.title } : {}),
    ...(proc.file ? { file: proc.file } : {}),
    ...(proc.placeId ? { launchPlaceId: proc.placeId } : {}),
    ...(proc.age !== null && proc.age !== undefined ? { processUptimeSeconds: proc.age } : {}),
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
