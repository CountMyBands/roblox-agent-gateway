// @ts-check
// Which place each open Studio holds (place id, universe, creator), read out
// of the Studio itself with a short execute_luau and cached per Studio. The
// Studio list refreshes a cached answer in the background once it is older
// than HEALTH_PLACES_REFRESH_MS; an upload never trusts one older than
// HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS without reading it again. A bad report
// is kept as a problem, never as data.
// v2: server.js probePlace() 884-923, requirePlace() 926-932,
// placeSummary() 955-961, creatorDisplay() 965-980, validatePlaceReport() 567-576,
// LUAU_PLACE_INFO 435-447.
import {
  HEALTH_CREATOR_NAME_CACHE_MS, HEALTH_CREATOR_NAME_MISS_CACHE_MS, HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS, HEALTH_PLACES_PROBE_DATAMODELS,
  HEALTH_PLACES_PROBLEM_MAX_CHARS,
} from '../../constants/health.js';

/**
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('./health.js').Health} Health
 * @typedef {import('./health.js').Clock} Clock
 *
 * @typedef {object} PlaceInfo
 * @property {number} placeId
 * @property {number} universeId
 * @property {number} creatorId
 * @property {'User'|'Group'} creatorType
 * @property {string} name
 * @property {string} [checkedAt]  ISO time of the read
 *
 * @typedef {object} PlaceEntry
 * @property {PlaceInfo|null} info         the latest validated place, while still trusted
 * @property {string|null} problem         why there is no usable place
 * @property {number} checkedAt            when info was read (ms)
 * @property {number} [probedAt]           when the Studio was last asked (ms)
 * @property {{info: PlaceInfo, checkedAt: number}|null} [lastGood]  kept, marked stale, while the Studio does not answer
 * @property {string|null} [reportedName]  the DataModel's name
 * @property {boolean} [unpublished]       PlaceId 0
 * @property {boolean} [noPlaceOpen]       Studio answered "Place is not open" (Start Page)
 * @property {'Edit'|'Server'|'Client'|null} [probedDatamodel]  which DataModel answered the last read
 * @property {'edit'|'server'|'client'|null} [runContext]       the DataModel's run context
 * @property {boolean} [hadEdit]           this Studio ever answered on Edit (rules out standalone StartServer/StartClient)
 * @property {string|null} [localPlayer]   Players.LocalPlayer.Name on a Client DataModel (e.g. "Player1")
 * @property {Promise<PlaceEntry>} [probing]
 *
 * @typedef {(fullId: string, code: string, datamodel: string, timeoutMs: number) => Promise<{text: string}|{error: string}>} RunLuau
 * @typedef {(creatorType: 'User'|'Group', creatorId: number) => Promise<string|null>} LookupCreator
 *   '@username' or a group's name, from Roblox; null when unknown
 */

/** Which place a Studio has open, straight from the DataModel; every value is validated before use. */
export const LUAU_PLACE_INFO = String.raw`--[[gateway:place-info]]
local HttpService = game:GetService("HttpService")
local okType, creatorType = pcall(function() return game.CreatorType.Name end)
local okPlace, placeId = pcall(function() return game.PlaceId end)
local okGame, gameId = pcall(function() return game.GameId end)
local okCreator, creatorId = pcall(function() return game.CreatorId end)
local okRun, RunService = pcall(function() return game:GetService("RunService") end)
local isEdit = okRun and RunService:IsEdit() or false
local isServer = okRun and RunService:IsServer() or false
local isClient = okRun and RunService:IsClient() or false
local isRunning = okRun and RunService:IsRunning() or false
local okPlayer, localPlayer = pcall(function()
	local lp = game:GetService("Players").LocalPlayer
	return lp and lp.Name or nil
end)
return HttpService:JSONEncode({
	placeId = okPlace and placeId or -1,
	universeId = okGame and gameId or -1,
	creatorId = okCreator and creatorId or -1,
	creatorType = okType and creatorType or "Unknown",
	name = game.Name,
	isEdit = isEdit,
	isServer = isServer,
	isClient = isClient,
	isRunning = isRunning,
	localPlayer = okPlayer and localPlayer or nil,
})
`;
const ERROR_PREFIX = 'PLACE_ERROR:';
const NO_PLACE_OPEN = /\bplace is not open\b/i;

/**
 * Refuses anything that could not own an upload.
 * @param {*} report @returns {{info: PlaceInfo, problem?: undefined}|{problem: string, info?: undefined}}
 */
export function validatePlaceReport(report) {
  const positive = (/** @type {*} */ value) => Number.isInteger(value) && value > 0;
  if (!report || typeof report !== 'object') return { problem: 'Studio returned no place report.' };
  if (!positive(report.placeId)) return { problem: `this place is not published (PlaceId is ${report.placeId ?? 'unknown'}). Publish it to Roblox (File > Publish to Roblox As...) and try again.` };
  if (!positive(report.universeId)) return { problem: `Studio reported no universe for this place (GameId is ${report.universeId ?? 'unknown'}). Publish the place and reopen it from the Creator Dashboard.` };
  if (!positive(report.creatorId)) return { problem: `Studio reported creator id ${report.creatorId ?? 'unknown'} for this place, which cannot own an upload. Reopen the published place from the Creator Dashboard.` };
  if (report.creatorType !== 'User' && report.creatorType !== 'Group') return { problem: `Studio reported creator type '${report.creatorType ?? 'unknown'}' for this place; only User and Group places can own uploads.` };
  const name = typeof report.name === 'string' && report.name.trim() ? report.name.trim() : `Place ${report.placeId}`;
  return { info: { placeId: report.placeId, universeId: report.universeId, creatorId: report.creatorId, creatorType: report.creatorType, name } };
}

/**
 * The JSON report out of an execute_luau answer, or why there is none.
 * @param {string} fullId @param {string} text @returns {{report: *}|{error: string}}
 */
export function parseReport(fullId, text) {
  const errorAt = text.indexOf(ERROR_PREFIX);
  if (errorAt >= 0) return { error: `${fullId}: ${text.slice(errorAt + ERROR_PREFIX.length).trim()}` };
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { error: `Unexpected execute_luau output from '${fullId}': ${text.slice(0, HEALTH_PLACES_PROBLEM_MAX_CHARS)}` };
  try { return { report: JSON.parse(text.slice(start, end + 1)) }; } catch { return { error: `Could not parse the report from '${fullId}': ${text.slice(0, HEALTH_PLACES_PROBLEM_MAX_CHARS)}` }; }
}

/**
 * @param {{activity: Activity, health: Health, runLuau: RunLuau, probeTimeoutMs: (fullId: string) => number, clock: Clock, lookupCreator?: LookupCreator|null}} o
 */
export function createPlaces({ activity, health, runLuau, probeTimeoutMs, clock, lookupCreator = null }) {
  /** @type {Map<string, PlaceEntry>} */
  const places = new Map();
  /** @type {Map<string, {name: string|null, at: number, pending?: boolean}>} */
  const creatorNames = new Map();
  const machineOf = (/** @type {string} */ fullId) => fullId.slice(0, fullId.indexOf(':'));

  /** Reads the Studio's place now (one read at a time per Studio). @param {string} fullId @param {number} [timeoutMs] @returns {Promise<PlaceEntry>} */
  async function probe(fullId, timeoutMs = probeTimeoutMs(fullId)) {
    const previous = places.get(fullId) || null;
    if (previous?.probing) return previous.probing;
    const probing = (async () => {
      /** @type {{report: *}|{error: string}} */
      let run = { error: 'not read' };
      /** @type {'Edit'|'Server'|'Client'|null} */
      let probedDatamodel = null;
      let noPlaceOpen = false;
      for (const datamodel of HEALTH_PLACES_PROBE_DATAMODELS) {
        const answer = await runLuau(fullId, LUAU_PLACE_INFO, datamodel, timeoutMs);
        if ('error' in answer && NO_PLACE_OPEN.test(answer.error)) {
          noPlaceOpen = true;
          run = { error: `execute_luau on '${fullId}' failed: ${answer.error}` };
          break;
        }
        run = 'error' in answer ? { error: `execute_luau on '${fullId}' failed: ${answer.error}` } : parseReport(fullId, answer.text);
        if (!('error' in run)) { probedDatamodel = datamodel; break; }
        // A Studio that did not answer will not answer for the other datamodel either.
        if (health.unresponsive(fullId)) break;
      }
      const checkedAt = clock.now();
      const lastGood = previous?.lastGood || null;
      /** @type {PlaceEntry} */
      let entry;
      if ('error' in run) {
        // Could not ask right now. A still-recent good answer stays usable; a
        // bad one never becomes good by being unreachable.
        const keep = !noPlaceOpen && Boolean(previous?.info) && checkedAt - (previous?.checkedAt ?? 0) < HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS;
        entry = {
          info: keep ? previous?.info ?? null : null,
          problem: `could not read the place from ${fullId}: ${run.error}`,
          checkedAt: keep ? previous?.checkedAt ?? checkedAt : checkedAt,
          probedAt: checkedAt,
          lastGood: noPlaceOpen ? null : lastGood,
          reportedName: noPlaceOpen ? null : previous?.reportedName || null,
          unpublished: noPlaceOpen ? false : Boolean(previous?.unpublished),
          noPlaceOpen,
          probedDatamodel: noPlaceOpen ? null : previous?.probedDatamodel ?? null,
          runContext: noPlaceOpen ? null : previous?.runContext ?? null,
          hadEdit: Boolean(previous?.hadEdit),
          localPlayer: noPlaceOpen ? null : previous?.localPlayer ?? null,
        };
      } else {
        const checked = validatePlaceReport(run.report);
        const reportedName = typeof run.report?.name === 'string' && run.report.name.trim() ? run.report.name.trim() : null;
        const localPlayer = typeof run.report?.localPlayer === 'string' && run.report.localPlayer.trim() ? run.report.localPlayer.trim() : null;
        /** @type {'edit'|'server'|'client'|null} */
        const runContext = probedDatamodel === 'Client' || (run.report?.isClient === true && run.report?.isServer !== true && run.report?.isEdit !== true) ? 'client'
          : probedDatamodel === 'Server' || (run.report?.isServer === true && run.report?.isEdit !== true) ? 'server'
            : probedDatamodel === 'Edit' || run.report?.isEdit === true ? 'edit' : null;
        const hadEdit = Boolean(previous?.hadEdit) || probedDatamodel === 'Edit' || run.report?.isEdit === true;
        const meta = { noPlaceOpen: false, probedDatamodel, runContext, hadEdit, localPlayer };
        entry = checked.info
          ? { info: { ...checked.info, checkedAt: new Date(checkedAt).toISOString() }, problem: null, checkedAt, probedAt: checkedAt, lastGood: { info: checked.info, checkedAt }, reportedName, ...meta }
          : { info: null, problem: `${fullId}: ${checked.problem}`, checkedAt, probedAt: checkedAt, lastGood: null, reportedName, unpublished: run.report?.placeId === 0, ...meta };
        const machine = machineOf(fullId);
        if (!checked.info && previous?.info) activity.event({ type: 'place', machine, studio: fullId, message: `place no longer valid: ${checked.problem}` });
        else if (checked.info && (previous?.info?.placeId !== checked.info.placeId || previous?.info?.creatorId !== checked.info.creatorId)) {
          activity.event({ type: 'place', machine, studio: fullId, message: `place ${checked.info.placeId} "${checked.info.name}" (universe ${checked.info.universeId}, ${checked.info.creatorType.toLowerCase()} ${checked.info.creatorId})` });
        }
      }
      places.set(fullId, entry);
      return entry;
    })();
    places.set(fullId, { ...(previous || { info: null, problem: null, checkedAt: 0 }), probing });
    try { return await probing; } finally {
      const current = places.get(fullId);
      if (current?.probing === probing) delete current.probing;
    }
  }

  /**
   * The place an upload for this Studio belongs to: only a validated answer
   * younger than HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS; anything else is read
   * again, and throws if the Studio still cannot give a good one.
   * @param {string} fullId @returns {Promise<PlaceInfo>}
   */
  async function require(fullId) {
    const cached = places.get(fullId);
    if (cached?.info && clock.now() - cached.checkedAt < HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS) return cached.info;
    const entry = await probe(fullId);
    if (entry.info && clock.now() - entry.checkedAt < HEALTH_PLACES_MAX_AGE_FOR_UPLOADS_MS) return entry.info;
    throw new Error(entry.problem || `Could not determine the place open in ${fullId}.`);
  }

  /**
   * Who made a place, by name: '@username' or the group's name. Looked up in
   * the background (lookupCreator) and cached, so a listing never waits on
   * Roblox; null until then, or when nothing can look it up.
   * @param {PlaceInfo|null|undefined} place @returns {string|null}
   */
  function creatorDisplay(place) {
    if (!place?.creatorId || !lookupCreator) return null;
    const key = `${place.creatorType}:${place.creatorId}`;
    const hit = creatorNames.get(key);
    const fresh = hit && clock.now() - hit.at < (hit.name ? HEALTH_CREATOR_NAME_CACHE_MS : HEALTH_CREATOR_NAME_MISS_CACHE_MS);
    if (!fresh && !hit?.pending) {
      creatorNames.set(key, { name: hit?.name || null, at: hit?.at || 0, pending: true });
      lookupCreator(place.creatorType, place.creatorId).catch(() => null)
        .then((name) => creatorNames.set(key, { name: name || hit?.name || null, at: clock.now() }));
    }
    return hit?.name || null;
  }

  /** The place and its problem, as list rows and the dashboard show them. @param {string} fullId */
  function summary(fullId) {
    const entry = places.get(fullId);
    if (!entry) return { place: null };
    const place = entry.info ? { ...entry.info, creatorName: creatorDisplay(entry.info) } : null;
    return { place, ...(entry.problem ? { placeProblem: entry.problem } : {}) };
  }

  return {
    probe, require, summary, creatorDisplay,
    /** @param {string} fullId */
    get: (fullId) => places.get(fullId) ?? null,
    /** @param {string} fullId */
    forget: (fullId) => { places.delete(fullId); },
    /** Every cached Studio id. */
    ids: () => [...places.keys()],
  };
}

/** @typedef {ReturnType<typeof createPlaces>} Places */
