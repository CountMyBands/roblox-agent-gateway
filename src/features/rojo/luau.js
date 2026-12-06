// @ts-check
// The Luau rojo_connect runs in a Studio (through Studio's own execute_luau)
// to drive the gateway's plugin's automation folder,
// CoreGui[ROJO_GATEWAY_PLUGIN_FOLDER]: connect (starting the server, to the
// address the gateway picked, and accepting the initial sync without the
// confirmation prompt), disconnect, or status. It also stamps the window's
// gateway id into that folder, so the plugin knows which window it is in
// (features/rojo/pluginApi.js). A Studio still running Rojo Multiplex
// (CoreGui[ROJO_PLUGIN_LEGACY_FOLDER]: the ROJO_PLUGIN_MANAGED fallback, or
// not restarted since the install) is driven the same way.
// Placeholders __NAME__ are filled with quoted literals (luauString) or
// trusted numbers and booleans, never raw agent text.
// v2: lib/rojo-tools.js LUAU_CONNECT.
import {
  ROJO_CONNECT_AUTO_ACCEPT_INITIAL_SYNC, ROJO_GATEWAY_PLUGIN_FOLDER, ROJO_PLUGIN_LEGACY_FOLDER, ROJO_PLUGIN_MIN_AUTOMATION_VERSION, ROJO_PLUGIN_MIN_AUTOMATION_VERSION_TEXT,
  ROJO_PLUGIN_MISSING_TEXT,
} from '../../constants/rojo.js';

/** What a failing script prints before its reason. */
export const ROJO_ERROR = 'ROJO_ERROR:';

export const LUAU_CONNECT = String.raw`
local HttpService = game:GetService("HttpService")
local CoreGui = game:GetService("CoreGui")
local folder = CoreGui:FindFirstChild(__GATEWAY_FOLDER__)
if folder then
	folder:SetAttribute("StudioId", __STUDIO__)
else
	folder = CoreGui:FindFirstChild(__LEGACY_FOLDER__)
end
if not folder then
	return "ROJO_ERROR: " .. __MISSING__
end
local version = folder:GetAttribute("AutomationVersion") or 1
local action = __ACTION__
local ok, result = pcall(function()
	if action == "connect" then
		if version < __NEEDED__ then
			error(__OLD__, 0)
		end
		return folder.Connect:Invoke(__PROJECT__, { start = true, accept = __ACCEPT__, timeout = __TIMEOUT__, host = __HOST__, port = __PORT__ })
	elseif action == "disconnect" then
		local was = folder.GetStatus:Invoke()
		local disconnected = folder.Disconnect:Invoke({ gateway = true })
		return { disconnected = disconnected, was = was, status = folder.GetStatus:Invoke() }
	end
	return folder.GetStatus:Invoke()
end)
if not ok then
	return "ROJO_ERROR: " .. tostring(result)
end
result = if type(result) == "table" then result else { value = result }
result.pluginVersion = version
return HttpService:JSONEncode(result)
`;

/** A JS value as a Luau string literal (JSON string escapes are valid Luau escapes). @param {*} value */
export const luauString = (value) => JSON.stringify(String(value ?? ''));

/** Fills __NAME__ placeholders; unknown ones are left as they are. @param {string} template @param {Record<string, string>} values */
export const fillLuau = (template, values) => template.replace(/__([A-Z_]+)__/g, (m, name) => (Object.hasOwn(values, name) ? values[name] : m));

/**
 * The script for one action.
 * @param {'connect'|'disconnect'|'status'} action @param {{project?: string, timeoutSeconds: number, studioId?: string, host?: string|null, port?: number|null}} o
 *   studioId: the window's target_studio_id, stamped into the gateway's plugin folder;
 *   host, port: the address the gateway picked for this window (nil: the project list's)
 */
export function connectScript(action, { project = '', timeoutSeconds, studioId = '', host = null, port = null }) {
  const p = Number(port);
  return fillLuau(LUAU_CONNECT, {
    GATEWAY_FOLDER: luauString(ROJO_GATEWAY_PLUGIN_FOLDER),
    LEGACY_FOLDER: luauString(ROJO_PLUGIN_LEGACY_FOLDER),
    HOST: host ? luauString(host) : 'nil',
    PORT: port != null && Number.isSafeInteger(p) && p > 0 ? String(p) : 'nil',
    STUDIO: luauString(studioId),
    ACTION: luauString(action),
    PROJECT: luauString(project),
    TIMEOUT: String(Number(timeoutSeconds)),
    NEEDED: String(ROJO_PLUGIN_MIN_AUTOMATION_VERSION),
    ACCEPT: ROJO_CONNECT_AUTO_ACCEPT_INITIAL_SYNC ? 'true' : 'false',
    MISSING: luauString(ROJO_PLUGIN_MISSING_TEXT),
    OLD: luauString(ROJO_PLUGIN_MIN_AUTOMATION_VERSION_TEXT),
  });
}

/**
 * Reads the script's answer: the JSON report, or the error after ROJO_ERROR:.
 * @param {string} fullId @param {{isError?: boolean}} result @param {string} text
 * @returns {{report: Record<string, *>, error?: undefined}|{error: string, report?: undefined}}
 */
export function readReport(fullId, result, text) {
  if (result?.isError) return { error: `execute_luau on '${fullId}' failed: ${text}` };
  const errorAt = text.indexOf(ROJO_ERROR);
  if (errorAt >= 0) return { error: `${fullId}: ${text.slice(errorAt + ROJO_ERROR.length).trim()}` };
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  const preview = text.slice(0, 500); // not-a-rule: how much unexpected output an error quotes (a format width), as v2
  if (start < 0 || end <= start) return { error: `Unexpected execute_luau output from '${fullId}': ${preview}` };
  try { return { report: JSON.parse(text.slice(start, end + 1)) }; } catch { return { error: `Could not parse the report from '${fullId}': ${preview}` }; }
}
