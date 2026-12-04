// @ts-check
// Tying a listed Studio window to its OS process without asking the window:
// by the place on the process's command line, its file, or its window title
// (Windows titles a window "<place or file> - Roblox Studio",
// STUDIO_PROCESS_WINDOW_TITLE).
// v2: lib/studio-identity.js:34-42 (claimsProcess).
import { baseName } from '../../machines/placeHost.js';
import { STUDIO_PROCESS_WINDOW_TITLE } from '../../constants/launches.js';

/** The text a window title starts with before the place name ends ('{name} - Roblox Studio' → ' - '). */
const TITLE_SEPARATOR = STUDIO_PROCESS_WINDOW_TITLE.replace('{name}', '').split('Roblox Studio')[0];
const lower = (/** @type {*} */ t) => String(t ?? '').toLowerCase();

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
