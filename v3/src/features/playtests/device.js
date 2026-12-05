// @ts-check
// set_emulated_device: switch the device a Studio emulates (phone, tablet,
// console, PC) and its orientation through Roblox's own
// StudioDeviceSimulatorService, the API behind Studio's Device dropdown.
// Agents once clicked that dropdown with OS-level input, which took over the
// machine's mouse and brought the window to the front; this changes it from
// inside Studio (execute_luau), with nothing on screen moving. run_playtest's
// device option calls it too.
// v2: lib/device-simulator.js (LUAU_EMULATED_DEVICE, createDeviceSimulator).
import { textOf } from '../../core/text.js';
import { fillLuau, luauString } from '../rojo/luau.js';
import {
  EMULATED_DEVICE_DATAMODEL_FALLBACK, EMULATED_DEVICE_LANDSCAPE, EMULATED_DEVICE_OWN_COPY_ONLY, EMULATED_DEVICE_OWN_COPY_ONLY_TEXT, EMULATED_DEVICE_STOP_WORDS,
} from '../../constants/capture.js';

/** What the script prints before a reason it failed. */
const ERROR_PREFIX = 'DEVICE_ERROR:';
const ORIENTATIONS = new Set(['', 'portrait', 'landscape']);
const QUOTE_CHARS = 500; // not-a-rule: how much of an unexpected answer an error quotes (v2 runLuauReport)
/** An error that means the datamodel is not there (a Studio in Play has no Edit), so the next one is tried. */
const NO_DATAMODEL = /datamodel|data model|not available|not running/i;

export const LUAU_EMULATED_DEVICE = String.raw`--[[gateway:emulated-device]]
local HttpService = game:GetService("HttpService")
local found, sim = pcall(function() return game:GetService("StudioDeviceSimulatorService") end)
if not found or not sim then return "${ERROR_PREFIX} this Studio has no StudioDeviceSimulatorService; update Roblox Studio" end
local want = __DEVICE__
local orientation = __ORIENTATION__
local listAll = __LIST__
local stop = __STOP__

local function info(id)
	local ok, value = pcall(function() return sim:GetDeviceInfoAsync(id) end)
	if ok and type(value) == "table" then return value end
	return nil
end
local function describe(id, value)
	value = value or info(id) or {}
	return { id = id, name = value.Name, form = value.DeviceForm and value.DeviceForm.Name or nil, width = value.Width, height = value.Height }
end

local okList, ids = pcall(function() return sim:GetDeviceListAsync() end)
if not okList or type(ids) ~= "table" then return "${ERROR_PREFIX} could not list devices: " .. tostring(ids) end

local stopped = false
if stop then
	local ok, err = pcall(function() sim:StopSimulationAsync() end)
	if not ok then return "${ERROR_PREFIX} could not stop emulation: " .. tostring(err) end
	stopped = true
elseif want ~= "" then
	local lower = string.lower(want)
	local exact, byName, partial = nil, nil, {}
	for _, id in ipairs(ids) do
		if string.lower(id) == lower then exact = id break end
		local value = info(id)
		local name = value and value.Name and string.lower(value.Name) or ""
		if name == lower then byName = byName or id end
		if string.find(string.lower(id), lower, 1, true) or string.find(name, lower, 1, true) then table.insert(partial, id) end
	end
	local pick = exact or byName or (#partial == 1 and partial[1] or nil)
	if not pick then
		local names = {}
		for _, id in ipairs(#partial > 0 and partial or ids) do
			local value = info(id)
			table.insert(names, id .. (value and value.Name and (" (" .. value.Name .. ")") or ""))
		end
		return "${ERROR_PREFIX} " .. (#partial > 1 and "'" .. want .. "' matches several devices: " or "no device '" .. want .. "'. Devices: ") .. table.concat(names, ", ")
	end
	local ok, err = pcall(function() sim:SetDeviceAsync(pick) end)
	if not ok then return "${ERROR_PREFIX} could not switch to " .. pick .. ": " .. tostring(err) end
end

if orientation ~= "" and not stopped then
	local value = orientation == "portrait" and Enum.ScreenOrientation.Portrait or Enum.ScreenOrientation[__LANDSCAPE__]
	local ok, err = pcall(function() sim:SetOrientationAsync(value) end)
	if not ok then return "${ERROR_PREFIX} could not set orientation: " .. tostring(err) end
end

local report = {}
local okCurrent, current = pcall(function() return sim:GetDeviceAsync() end)
report.device = okCurrent and current and describe(current) or nil
local okOrientation, now = pcall(function() return sim:GetOrientationAsync() end)
report.orientation = okOrientation and now and now.Name or nil
local okResolution, size = pcall(function() return sim:GetResolutionAsync() end)
if okResolution and typeof(size) == "Vector2" then report.resolution = { width = size.X, height = size.Y } end
report.stopped = stopped
if listAll then
	report.devices = {}
	for _, id in ipairs(ids) do table.insert(report.devices, describe(id)) end
end
return HttpService:JSONEncode(report)
`;

/** v2's description, word for word (EMULATED_DEVICE_OWN_COPY_ONLY adds its last sentence). */
const DESCRIPTION = "Switch the device a Studio emulates (phone, tablet, console, PC) and its orientation through Roblox's StudioDeviceSimulatorService, the API behind Studio's Device dropdown. Works in Edit and during play. Always use this to change device; never click Studio's UI for it. With no device or orientation it reports the current one; list: true also lists every device id.";

export const SET_EMULATED_DEVICE_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    target_studio_id: { type: 'string', description: 'The Studio to change, machine-prefixed.' },
    device: { type: 'string', description: "A device id or name, e.g. 'iphone_16', 'iPhone 16', 'ipad_a16', 'xbox', 'hd_1080'; a unique part of one works, and an ambiguous one lists the matches. 'off' stops emulating." },
    orientation: { type: 'string', enum: ['portrait', 'landscape'], description: 'Screen orientation for phones and tablets.' },
    list: { type: 'boolean', description: 'Also return every device: id, name, form and resolution.' },
  },
  required: ['target_studio_id'],
  additionalProperties: false,
});

/** @param {*} value @param {boolean} [isError] */
const json = (value, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError });

/**
 * @param {{activity: import('../../core/activity.js').Activity, studios: {parse: (raw: *) => {fullId: string, machine: string}|{problem: string}}}} o
 */
export function createEmulatedDevice({ activity, studios }) {
  /**
   * @param {Record<string, *>} args
   * @param {import('./play.js').Forward} forward  execute_luau as the router forwards it (health, time limit, observe mode)
   */
  async function setDevice(args, forward) {
    const t = studios.parse(args.target_studio_id);
    if ('problem' in t) return json({ ok: false, error: `set_emulated_device needs a target_studio_id. ${t.problem}` }, true);
    const device = String(args.device ?? '').trim();
    const orientation = String(args.orientation ?? '').trim().toLowerCase();
    if (!ORIENTATIONS.has(orientation)) return json({ ok: false, error: "orientation must be 'portrait' or 'landscape'" }, true);
    // EMULATED_DEVICE_STOP_WORDS: any of these returns Studio to plain PC view.
    const stop = EMULATED_DEVICE_STOP_WORDS.includes(device.toLowerCase());
    const code = fillLuau(LUAU_EMULATED_DEVICE, {
      DEVICE: luauString(device), ORIENTATION: luauString(orientation), LIST: args.list === true ? 'true' : 'false',
      STOP: stop ? 'true' : 'false', LANDSCAPE: luauString(EMULATED_DEVICE_LANDSCAPE),
    });
    // EMULATED_DEVICE_DATAMODEL_FALLBACK: Edit first; a Studio in Play has no Edit datamodel, so then the play client's.
    /** @type {{report?: *, error?: string}} */
    let run = {};
    for (const datamodel of EMULATED_DEVICE_DATAMODEL_FALLBACK ? ['Edit', 'Client'] : ['Edit']) {
      run = await runReport(t.fullId, code, datamodel, forward);
      if (!run.error || !NO_DATAMODEL.test(run.error)) break;
    }
    if (run.error) return json({ ok: false, target_studio_id: t.fullId, error: run.error }, true);
    const report = run.report || {};
    if (device || orientation) {
      const what = stop ? 'emulation off' : `${report.device?.name || report.device?.id || device}${report.orientation ? `, ${report.orientation}` : ''}`;
      activity.event({ type: 'device', machine: t.machine, studio: t.fullId, message: `emulated device: ${what}` });
    }
    return json({ ok: true, target_studio_id: t.fullId, ...report });
  }

  /** v2 runLuauReport: the JSON the script returned, or the reason it failed. @param {string} fullId @param {string} code @param {string} datamodel @param {import('./play.js').Forward} forward */
  async function runReport(fullId, code, datamodel, forward) {
    const result = await forward('execute_luau', { target_studio_id: fullId, datamodel_type: datamodel, code });
    const text = textOf(result);
    if (result.isError) return { error: `execute_luau on '${fullId}' failed: ${text}` };
    const errorAt = text.indexOf(ERROR_PREFIX);
    if (errorAt >= 0) return { error: `${fullId}: ${text.slice(errorAt + ERROR_PREFIX.length).trim()}` };
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return { error: `Unexpected execute_luau output from '${fullId}': ${text.slice(0, QUOTE_CHARS)}` };
    try { return { report: JSON.parse(text.slice(start, end + 1)) }; } catch { return { error: `Could not parse the report from '${fullId}': ${text.slice(0, QUOTE_CHARS)}` }; }
  }

  return {
    tool: {
      name: 'set_emulated_device',
      // EMULATED_DEVICE_OWN_COPY_ONLY: told to agents, not enforced.
      description: EMULATED_DEVICE_OWN_COPY_ONLY ? `${DESCRIPTION} ${EMULATED_DEVICE_OWN_COPY_ONLY_TEXT}` : DESCRIPTION,
      inputSchema: structuredClone(SET_EMULATED_DEVICE_SCHEMA),
      readOnly: false,
    },
    setDevice,
  };
}
