// @ts-check
// Tying a listed Studio window to its OS process without asking the window:
// by the place on the process's command line, its file, or its window title
// (Windows titles a window "<place or file> - Roblox Studio",
// STUDIO_PROCESS_WINDOW_TITLE).
// v2: lib/studio-identity.js:34-42 (claimsProcess).
import { baseName } from '../../machines/placeHost.js';
import { STUDIO_LAUNCH_PID_REUSE_SLACK_MS, STUDIO_PROCESS_WINDOW_TITLE } from '../../constants/launches.js';

/** The text a window title starts with before the place name ends ('{name} - Roblox Studio' → ' - '). */
const TITLE_SEPARATOR = STUDIO_PROCESS_WINDOW_TITLE.replace('{name}', '').split('Roblox Studio')[0];
const lower = (/** @type {*} */ t) => String(t ?? '').toLowerCase();
/** A process's age is in seconds. */
const SECOND_MS = 1000;

/**
 * Does this process belong to a Studio whose place is known?
 * @param {{placeId?: number|null, file?: string|null, names?: (string|null|undefined)[]}} studio
 * @param {import('../../machines/placeHost.js').PlaceProcess} proc
 */
export function claimsProcess(studio, proc) {
  if (studio.placeId && proc.placeId === studio.placeId) return true;
  if (studio.file && proc.file && lower(baseName(proc.file)) === lower(studio.file)) return true;
  const names = (studio.names ?? []).filter(Boolean);
  if (proc.title && names.some((name) => lower(proc.title).startsWith(`${lower(name)}${TITLE_SEPARATOR}`))) return true;
  if (proc.title && studio.file && lower(proc.title).includes(lower(studio.file))) return true;
  return false;
}

/**
 * Whether the process at a window's recorded pid is still the Studio the gateway launched there: it shows that place
 * (or says none), and it is not younger than the launch (the OS gave the number to a newer process,
 * STUDIO_LAUNCH_PID_REUSE_SLACK_MS). Close and the gateway's own restart both ask this.
 * @param {import('../../machines/placeHost.js').PlaceProcess} proc
 * @param {{launchedAt?: number|null, place?: {place_id?: number|null, file?: string|null}|null}|null|undefined} opened
 * @param {number} now @param {(a: *, b: *) => boolean} sameFile
 */
export function isLaunchedProcess(proc, opened, now, sameFile) {
  const tooYoung = proc.age != null && opened?.launchedAt && proc.age * SECOND_MS < now - opened.launchedAt - STUDIO_LAUNCH_PID_REUSE_SLACK_MS;
  const otherPlace = (opened?.place?.place_id && proc.placeId && proc.placeId !== opened.place.place_id)
    || (opened?.place?.file && proc.file && !sameFile(proc.file, opened.place.file));
  return !tooYoung && !otherPlace;
}
