// set_emulated_device: switch the device a Studio emulates (phone, tablet,
// console, PC) through Roblox's own StudioDeviceSimulatorService, the API
// behind Studio's Device dropdown. Agents used to click that dropdown with
// OS-level input, which took over the Mac's mouse and brought the window to
// the front; this changes it from inside Studio, with nothing on screen moving.

import { luauString } from "./luau.js";

const ERROR_PREFIX = "DEVICE_ERROR:";
const ORIENTATIONS = new Set(["", "portrait", "landscape"]);
const STOP_WORDS = new Set(["off", "none", "stop", "pc"]);

export const LUAU_EMULATED_DEVICE = String.raw`--[[gateway:emulated-device]]
local HttpService = game:GetService("HttpService")
local found, sim = pcall(function() return game:GetService("StudioDeviceSimulatorService") end)
if not found or not sim then return "${ERROR_PREFIX} this Studio has no StudioDeviceSimulatorService; update Roblox Studio" end
local want = __DEVICE__
local orientation = __ORIENTATION__
local listAll = __LIST__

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
if want ~= "" then
	local lower = string.lower(want)
	if lower == "off" or lower == "none" or lower == "stop" or lower == "pc" then
		local ok, err = pcall(function() sim:StopSimulationAsync() end)
		if not ok then return "${ERROR_PREFIX} could not stop emulation: " .. tostring(err) end
		stopped = true
	else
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
end

if orientation ~= "" and not stopped then
	local value = orientation == "portrait" and Enum.ScreenOrientation.Portrait or Enum.ScreenOrientation.LandscapeLeft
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

// studio: the gateway (parseTargetStudioId, runLuauReport, log).
export function createDeviceSimulator({ studio }) {
  const json = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });

  async function setDevice(args = {}) {
    const target = studio.parseTargetStudioId(args.target_studio_id);
    if (target.problem) return json({ ok: false, error: `set_emulated_device needs a target_studio_id. ${target.problem}` }, true);
    const device = String(args.device ?? "").trim();
    const orientation = String(args.orientation ?? "").trim().toLowerCase();
    if (!ORIENTATIONS.has(orientation)) return json({ ok: false, error: "orientation must be 'portrait' or 'landscape'" }, true);
    const values = { DEVICE: luauString(device), ORIENTATION: luauString(orientation), LIST: args.list === true ? "true" : "false" };
    // Edit mode first; a Studio in play mode has no Edit datamodel, so then
    // the play client's.
    let run = null;
    for (const datamodel of ["Edit", "Client"]) {
      run = await studio.runLuauReport(target, LUAU_EMULATED_DEVICE, values, ERROR_PREFIX, datamodel);
      if (!run.error || !/datamodel|data model|not available|not running/i.test(run.error)) break;
    }
    if (run.error) return json({ ok: false, target_studio_id: target.fullId, error: run.error }, true);
    const report = run.report || {};
    if (device || orientation) {
      const what = STOP_WORDS.has(device.toLowerCase()) ? "emulation off" : `${report.device?.name || report.device?.id || device}${report.orientation ? `, ${report.orientation}` : ""}`;
      studio.log?.({ type: "device", targetStudioId: target.fullId, message: `emulated device: ${what}` });
    }
    return json({ ok: true, target_studio_id: target.fullId, ...report });
  }

  const TOOLS = [{
    name: "set_emulated_device",
    description: "Switch the device a Studio emulates (phone, tablet, console, PC) and its orientation through Roblox's StudioDeviceSimulatorService, the API behind Studio's Device dropdown. Works in Edit and during play. Always use this to change device; never click Studio's UI for it. With no device or orientation it reports the current one; list: true also lists every device id. Use it in your own test copy, not the user's Studio.",
    inputSchema: {
      type: "object",
      properties: {
        target_studio_id: { type: "string", description: "The Studio to change, machine-prefixed." },
        device: { type: "string", description: "A device id or name, e.g. 'iphone_16', 'iPhone 16', 'ipad_a16', 'xbox', 'hd_1080'; a unique part of one works, and an ambiguous one lists the matches. 'off' stops emulating." },
        orientation: { type: "string", enum: ["portrait", "landscape"], description: "Screen orientation for phones and tablets." },
        list: { type: "boolean", description: "Also return every device: id, name, form and resolution." },
      },
      required: ["target_studio_id"],
      additionalProperties: false,
    },
  }];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  async function handleTool(name, args) {
    if (name === "set_emulated_device") return setDevice(args);
    throw new Error(`Unknown device simulator tool '${name}'.`);
  }

  return { TOOLS, toolNames, handleTool };
}
