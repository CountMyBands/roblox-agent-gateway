// @ts-check
// What open_place, close_studio and test copies ask the Studios themselves,
// through each machine's Studio MCP: which windows are listed, which place a
// window holds, its mode, its undo history, and saving it. One interface
// (StudioAccess) with a default built on the router's backends; tests use
// FakeStudios (src/machines/placeHostFake.js).
// v2: server.js listedOn() 1919, findOpenStudio() 1989, studioState() 2295,
// editState() 2303, runLuauReport() 1134, identityOf() 1911, parseStudioState() 136,
// the saveLatest save_place parse 2862-2867.
import { Router } from '../../core/router.js';
import { textOf, errorText } from '../../core/text.js';
import { baseName } from '../../machines/placeHost.js';
import { HEALTH_LIST_TIMEOUT_MS } from '../../constants/health.js';
import { STUDIO_LAUNCH_OPEN_IN_START_PAGE_TIMEOUT_MS } from '../../constants/launches.js';
import { TEST_COPIES_HUB_SAVE_TIMEOUT_MS, TEST_COPIES_WARM_CLOSE_TIMEOUT_MS } from '../../constants/testCopies.js';

/**
 * @typedef {{target_studio_id: string, name: string, noPlace?: boolean, file?: string}} Listed  file: the local file open there, when Studio says
 * @typedef {{mode: string, available: string[]}} StudioMode
 * @typedef {{report: {undoKnown?: boolean, edited?: boolean, lastChange?: string|null, editors?: number}}|{error: string}} EditRead
 * @typedef {{placeId: number|null, file: string|null, names: string[]}} Identity
 * @typedef {{status: string, version?: *, error?: string}} SaveResult
 *
 * @typedef {object} StudioAccess
 * @property {(machine: string) => Promise<Listed[]>} listOn             throws when the machine can't list
 * @property {(fullId: string, name?: string) => Promise<number|null>} placeIdOf  the published place a window holds, if known
 * @property {(fullId: string) => Identity} identityOf                  what is known without asking it, for matching processes
 * @property {(fullId: string) => Promise<StudioMode|null>} mode         null when it can't be read now
 * @property {(fullId: string) => Promise<EditRead>} editState           undo history and Team Create editors (LUAU_EDIT_STATE)
 * @property {(fullId: string, o?: {timeoutMs?: number}) => Promise<SaveResult>} save  save_place, within timeoutMs (default TEST_COPIES_HUB_SAVE_TIMEOUT_MS)
 * @property {(fullId: string, spec: {placeId?: number, universeId?: number|null, file?: string}, o?: {timeoutMs?: number}) => Promise<{supported: false}|{supported: true, ok: boolean, error?: string, target_studio_id?: string}>} [openInStartPage]
 *   Studio's own open_place on a Start Page window; {supported: false} on older Studio builds without it
 * @property {(fullId: string, o?: {timeoutMs?: number}) => Promise<{supported: false}|{supported: true, ok: boolean, error?: string}>} [closePlace]
 *   Studio's own close_place, returning a window to its Start Page; {supported: false} on older Studio builds without it
 * @property {(machine: string) => boolean} [supportsPlaceSwitch]
 *   whether this machine's Studio MCP advertises both open_place and close_place with studio_id
 * @property {(machines: string[]) => Promise<{studios: Listed[], problems: string[], listedMachines: Set<string>}>} listAll
 */

// Run in the Studio's Edit datamodel. ChangeHistoryService has undo history
// once anything was changed in this window (a read-only execute_luau adds
// none). In Edit mode, Players lists the editors only in a Team Create session.
// v2: lib/studio-closer.js:38-48.
export const LUAU_EDIT_STATE = String.raw`--[[gateway:edit-state]]
local HttpService = game:GetService("HttpService")
local okUndo, canUndo, lastChange = pcall(function() return game:GetService("ChangeHistoryService"):GetCanUndo() end)
local okPlayers, editors = pcall(function() return #game:GetService("Players"):GetPlayers() end)
return HttpService:JSONEncode({
	undoKnown = okUndo,
	edited = okUndo and canUndo == true,
	lastChange = (okUndo and canUndo == true and typeof(lastChange) == "string") and lastChange or nil,
	editors = okPlayers and editors or -1,
})
`;

const SAVE_STATUSES = /^(Saved|NotNeeded|NeedsUserAction|Busy|Failed)\b/;

/** get_studio_state answers in prose ("- Current Studio Mode: Play"). @param {string} text @returns {StudioMode|null} */
export function parseStudioState(text) {
  const mode = /Current Studio Mode:\s*(\w+)/i.exec(text)?.[1];
  const list = /Available DataModels:\s*([^\n]*)/i.exec(text)?.[1];
  if (!mode || list == null) return null;
  return { mode, available: list.split(',').map((s) => s.trim()).filter(Boolean) };
}

const HOME_SCREEN = /Place is not open/i; // not-a-rule: Studio's own words for a window on its home screen

/** The place id a listed name carries ("Name (placeId: 123)"). @param {*} name */
export const placeIdInName = (name) => {
  const n = Number(/\(placeId:\s*(\d+)\)/i.exec(String(name ?? ''))?.[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/**
 * The default StudioAccess, over the router's backends.
 * @param {{router: *, rules: import('../../rules/registry.js').Registry, placeOf?: (fullId: string) => Promise<number|null>|number|null}} o
 *   placeOf: the studios feature's probed place per window, when it is wired; else only the listed name is read
 * @returns {StudioAccess}
 */
export function createStudioAccess({ router, rules, placeOf }) {
  /** @type {Map<string, string>} fullId → last listed name */
  const names = new Map();

  /** @param {string} fullId */
  const split = (fullId) => {
    const i = fullId.indexOf(':');
    const machine = fullId.slice(0, i);
    const backend = router.backends.get(machine);
    if (i <= 0 || !backend) throw new Error(`'${fullId}' names no known machine`);
    return { machine, studioId: fullId.slice(i + 1), backend };
  };

  /** One call on one Studio; studio_id is filled in where the tool takes it. @param {string} fullId @param {string} tool @param {Record<string, *>} args @param {number} timeoutMs */
  const callStudio = async (fullId, tool, args, timeoutMs) => {
    const { studioId, backend } = split(fullId);
    const schema = backend.tools.find((/** @type {*} */ t) => t.name === tool)?.inputSchema;
    return backend.call(tool, schema?.properties?.studio_id ? { ...args, studio_id: studioId } : args, timeoutMs);
  };
  const probeMs = (/** @type {string} */ fullId) => /** @type {number} */ (rules.get('health.probeTimeoutMs', { machine: split(fullId).machine }));

  return {
    async listOn(machine) {
      const backend = router.backends.get(machine);
      if (!backend) throw new Error(`no machine is named '${machine}'`);
      const result = await backend.call('list_roblox_studios', {}, HEALTH_LIST_TIMEOUT_MS);
      if (result.isError) {
        // Studio MCP lists its tools only once a Studio has connected. With none listed, its "Unable to reach Roblox
        // Studio" is no Studio open there, not a failed check: a launch goes ahead and brings the first one.
        if (!backend.tools.length) return [];
        throw new Error(textOf(result));
      }
      const parsed = Router.parseStudios(result);
      if (!parsed) throw new Error(`could not parse the Studio list from '${machine}'`);
      // HEALTH_LIST_FROM_MAP: a launch's list feeds the gateway's live map too, as router.listStudios() does, so a window
      // that just opened is in list_roblox_studios at once.
      try {
        router.hooks?.noteListed?.(machine, parsed.map((s) => {
          const id = String(s.id);
          const name = typeof s.name === 'string' && s.name.trim() && s.name.trim() !== id ? s.name.trim() : null;
          return { id, name };
        }));
      } catch { /* the map's problem never fails the launch */ }
      return parsed.map((s) => {
        const id = `${machine}:${s.id}`;
        const name = String(s.name ?? s.id);
        names.set(id, name);
        return { target_studio_id: id, name, ...(HOME_SCREEN.test(String(s.state ?? '')) ? { noPlace: true } : {}), ...(typeof s.file === 'string' && s.file ? { file: s.file } : {}) };
      });
    },
    async placeIdOf(fullId, name) {
      const named = placeIdInName(name ?? names.get(fullId));
      if (named) return named;
      return placeOf ? (await placeOf(fullId)) ?? null : null;
    },
    identityOf(fullId) {
      const name = names.get(fullId) ?? '';
      const file = /\.rbxlx?$/i.test(name.trim()) ? baseName(name.trim()) : null;
      return { placeId: placeIdInName(name), file, names: name && !file ? [name.replace(/\s*\(placeId:\s*\d+\)\s*$/i, '')] : [] };
    },
    async mode(fullId) {
      try {
        const result = await callStudio(fullId, 'get_studio_state', {}, probeMs(fullId));
        return result.isError ? null : parseStudioState(textOf(result));
      } catch { return null; }
    },
    async editState(fullId) {
      try {
        const result = await callStudio(fullId, 'execute_luau', { datamodel_type: 'Edit', code: LUAU_EDIT_STATE }, probeMs(fullId));
        const text = textOf(result);
        if (result.isError) return { error: `execute_luau on '${fullId}' failed: ${text}` };
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start < 0 || end <= start) return { error: `Unexpected execute_luau output from '${fullId}'` };
        return { report: JSON.parse(text.slice(start, end + 1)) };
      } catch (e) {
        return { error: errorText(e) };
      }
    },
    async save(fullId, { timeoutMs = TEST_COPIES_HUB_SAVE_TIMEOUT_MS } = {}) {
      try {
        const result = await callStudio(fullId, 'save_place', {}, timeoutMs);
        const text = textOf(result);
        /** @type {*} */
        let value = result.structuredContent;
        if (!value) { try { value = JSON.parse(text.slice(text.indexOf('{'))); } catch { value = null; } }
        if (!value?.status) value = { ...(value || {}), status: SAVE_STATUSES.exec(text)?.[1], message: value?.message || text };
        const failed = result.isError || value?.status === 'Failed';
        return { status: value?.status || (result.isError ? 'Failed' : 'unknown'), ...(value?.version ? { version: value.version } : {}), ...(failed ? { error: value?.message || text } : {}) };
      } catch (e) {
        return { status: 'Failed', error: errorText(e) };
      }
    },
    async openInStartPage(fullId, spec, { timeoutMs = STUDIO_LAUNCH_OPEN_IN_START_PAGE_TIMEOUT_MS } = {}) {
      try {
        const { studioId, backend } = split(fullId);
        const schema = backend.tools.find((/** @type {*} */ t) => t.name === 'open_place')?.inputSchema;
        if (!schema?.properties?.studio_id) return { supported: false };
        const args = spec.file
          ? { studio_id: studioId, file_path: spec.file }
          : { studio_id: studioId, place_id: spec.placeId, ...(spec.universeId ? { universe_id: spec.universeId } : {}) };
        const result = await backend.call('open_place', args, timeoutMs);
        if (result.isError) return { supported: true, ok: false, error: textOf(result) };
        // Studio's answer names the id the window has from now on, which can be a new one.
        let named = null;
        try { named = JSON.parse(textOf(result))?.studio_id ?? null; } catch { /* no id in it: found by its place */ }
        return { supported: true, ok: true, ...(named ? { target_studio_id: `${fullId.slice(0, fullId.indexOf(':'))}:${named}` } : {}) };
      } catch (e) {
        return { supported: true, ok: false, error: errorText(e) };
      }
    },
    async closePlace(fullId, { timeoutMs = TEST_COPIES_WARM_CLOSE_TIMEOUT_MS } = {}) {
      try {
        const { studioId, backend } = split(fullId);
        const schema = backend.tools.find((/** @type {*} */ t) => t.name === 'close_place')?.inputSchema;
        if (!schema?.properties?.studio_id) return { supported: false };
        const result = await backend.call('close_place', { studio_id: studioId }, timeoutMs);
        return result.isError ? { supported: true, ok: false, error: textOf(result) } : { supported: true, ok: true };
      } catch (e) {
        return { supported: true, ok: false, error: errorText(e) };
      }
    },
    supportsPlaceSwitch(machine) {
      const backend = router.backends.get(machine);
      if (!backend || !Array.isArray(backend.tools)) return false;
      const hasOpen = Boolean(backend.tools.find((/** @type {*} */ t) => t.name === 'open_place')?.inputSchema?.properties?.studio_id);
      const hasClose = Boolean(backend.tools.find((/** @type {*} */ t) => t.name === 'close_place')?.inputSchema?.properties?.studio_id);
      return hasOpen && hasClose;
    },
    async listAll() {
      const { studios, problems, machines } = await router.listStudios();
      for (const s of studios) names.set(s.target_studio_id, s.name);
      const failed = new Set(problems.map((/** @type {string} */ p) => p.slice(0, p.indexOf(':'))));
      return { studios, problems, listedMachines: new Set(machines.map((/** @type {*} */ m) => m.name).filter((/** @type {string} */ m) => !failed.has(m))) };
    },
  };
}
