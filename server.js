import express from "express";
import crypto from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createAssetService } from "./lib/assets/service.js";
import { groupInfo, userInfo } from "./lib/assets/roblox.js";
import { createPlaytestQueue } from "./lib/playtest-queue.js";
import { createPlaceLauncher } from "./lib/place-launcher.js";
import { createVideoCapture } from "./lib/video-capture.js";
import { currentStudioMcp } from "./lib/studio-mcp-path.js";
import { createMachineControl } from "./lib/machine-control.js";
import { createDeviceSimulator } from "./lib/device-simulator.js";
import { createSavedImages } from "./lib/saved-images.js";
import { backendOs, createPlaceHost } from "./lib/place-hosts.js";
import { LUAU_RESOLVE_PATH, fillLuau, luauString, luauStringList } from "./lib/luau.js";
import { createTargetHealth } from "./lib/target-health.js";
import { createCallHistory } from "./lib/call-history.js";
import { createRojoProjects } from "./lib/rojo-projects.js";
import { createRojoTools } from "./lib/rojo-tools.js";
import { createTestCopies, testCopyLimit } from "./lib/test-copies.js";
import { createSignInWatch } from "./lib/studio-signin.js";
import { createScriptedPlaytests, logLuau } from "./lib/scripted-playtests.js";
import { LUAU_EDIT_STATE, createStudioCloser, undoStep } from "./lib/studio-closer.js";
import { createRelayForward } from "./lib/relay-forward.js";
import { createDevices } from "./lib/devices.js";
import { createUpdates } from "./lib/updates.js";
import { createRequestGuard, guardRequests } from "./lib/request-guard.js";
import { DASHBOARD_LOGIN_PATH, createDashboardAuth } from "./lib/dashboard-auth.js";
import { osSecretProtector } from "./lib/secret-protector.js";
import { claimsProcess, describeUnknownStudio, identifyStudios, nameUnpublishedStudios, placeFromListedName } from "./lib/studio-identity.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// The dashboard window's per-launch token, made before anything is spawned so
// no child inherits a fixed one from the environment (lib/dashboard-auth.js).
const dashboardAuth = createDashboardAuth();
// For the desktop app, which adds it to its own window's requests: only once
// this gateway holds its port, so a program that took the port first never
// receives it.
export const dashboardToken = () => (httpServer?.listening ? dashboardAuth.token : null);
// A packaged desktop app is installed in a read-only location. Keep mutable
// state in Electron's userData directory; `npm run server` from a checkout
// keeps it in data/ (gitignored), never in the tracked config.json, which is
// the default every install starts from.
const DATA_ROOT = process.env.STUDIO_GATEWAY_DATA_DIR
  ? path.resolve(process.env.STUDIO_GATEWAY_DATA_DIR)
  : path.join(ROOT, "data");
const CONFIG_PATH = path.join(DATA_ROOT, "config.json");
const APP_VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version || "0"; } catch { return "0"; } })();
// What this hub was built from: npm run update stamps the commit into the
// packed package.json; a run from source has none.
const HUB_BUILD = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    return { commit: pkg.buildCommit || null, dirty: pkg.buildDirty === true || pkg.buildDirty === "true", packaged: Boolean(process.versions.electron && ROOT.includes(".asar")) };
  } catch { return { commit: null, dirty: false, packaged: false }; }
})();
const CACHE_DIR = path.join(DATA_ROOT, "cache");
const LOG_DIR = path.join(DATA_ROOT, "logs");
const LOG_PATH = path.join(LOG_DIR, "gateway.log");
const HISTORY_PATH = path.join(LOG_DIR, "history.jsonl");
const CALL_TIMEOUT = 10 * 60 * 1000;
// Ordinary Studio calls time out after health.callTimeoutMs (90 s by default,
// see lib/target-health.js). list_roblox_studios is answered by the machine's
// Studio MCP server itself, without asking any Studio.
const STUDIO_TIMEOUT = 30 * 1000;
// open_test_copy's save of the hub Studio before it downloads the place.
const HUB_SAVE_TIMEOUT = 5 * 60 * 1000;
// A backend that does not answer an MCP ping within this is dead.
const PING_TIMEOUT = 5 * 1000;
// How long a machine's Studio process list (used to name Studios that cannot
// be asked) is reused.
const PROCESS_FRESH_MS = 60 * 1000;
const RING_SIZE = 500;
// get_console_output errors_only in Edit mode: Studio's own console text has
// no message types, so errors are picked out by their usual wording.
const CONSOLE_PROBLEM = /\berror\b|exception|stack begin|^Script '.*', Line \d+|attempt to |failed|infinite yield/i;
const CONSOLE_PROBLEM_OR_WARNING = /\berror\b|exception|stack begin|^Script '.*', Line \d+|attempt to |failed|infinite yield|warn|deprecated/i;
const LONG_RUNNING_TOOLS = new Set([
  "generate_mesh",
  "generate_material",
  "generate_procedural_model",
  "wait_job_finished",
]);
// Mode transitions legitimately take minutes on a slow machine, and restarting
// the backend on their timeout is worse than the slowness: it kills the play
// session and disconnects every studio on that machine.
const MODE_TRANSITION_TOOLS = new Set(["start_stop_play"]);
const TRANSITION_TIMEOUT = 5 * 60 * 1000;
// Studio-side errors that just mean "play mode is still starting/stopping".
const TRANSIENT_PLAY_ERRORS = /Start play hasn't finished yet|Target is not reachable \(|datamodel is not available/i;
// Every tool takes an `intent`: one sentence from the agent on why it is making
// the call, shown with the call on the dashboard's History page. It is
// required on everything that changes something, optional on these reads.
// The gateway takes it out before a call goes anywhere.
const INTENT_OPTIONAL_TOOLS = new Set([
  "list_roblox_studios", "get_studio_state", "get_console_output", "inspect_instance",
  "search_game_tree", "script_read", "script_search", "script_grep", "screen_capture",
  "list_plugin_guis", "capture_plugin_gui", "http_get", "search_asset", "skill",
  "gateway_status", "asset_context", "asset_request_status", "wait_job_finished", "rojo_projects",
  "list_devices",
]);
const INTENT_PROPERTY = {
  type: "string",
  description: "One specific sentence on why you make this call, shown to the user in History, e.g. 'Check the door opens'.",
};
function withIntent(tool) {
  const schema = tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  return {
    ...tool,
    inputSchema: {
      ...schema,
      type: schema.type || "object",
      properties: { ...(schema.properties || {}), intent: INTENT_PROPERTY },
      required: INTENT_OPTIONAL_TOOLS.has(tool.name) ? required : [...new Set([...required, "intent"])],
    },
  };
}
// Every datamodel a mode has once it has finished coming up. Anything short of
// the full set (or a mode not listed here) still counts as a transition.
const SETTLED_DATAMODELS = { Edit: ["Edit"], Play: ["Client", "Server"] };

// get_studio_state answers in prose:
//   - Current Studio Mode: Play
//   - Available DataModels: Client, Server
function parseStudioState(text) {
  const mode = /Current Studio Mode:\s*(\w+)/i.exec(text)?.[1];
  const list = /Available DataModels:\s*([^\n]*)/i.exec(text)?.[1];
  if (!mode || list == null) return null;
  return { mode, available: list.split(",").map((entry) => entry.trim()).filter(Boolean) };
}
fs.mkdirSync(DATA_ROOT, { recursive: true });
if (!fs.existsSync(CONFIG_PATH) && DATA_ROOT !== ROOT) {
  fs.copyFileSync(path.join(ROOT, "config.json"), CONFIG_PATH);
}
fs.mkdirSync(CACHE_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });
const TRANSFER_DIR = path.join(DATA_ROOT, "transfers");
fs.mkdirSync(TRANSFER_DIR, { recursive: true });
// Serialized .rbxm payloads parked by one Studio for another to collect. They
// are opaque bytes to the gateway and never appear in any tool result.
const TRANSFER_TTL_MS = 6 * 60 * 60 * 1000;
const TRANSFER_LIMIT = "256mb";
const TRANSFER_KEY = /^[a-f0-9]{16}$/;
// insert_instance reads model files on the hub only from under these folders
// (config.json "insertInstance.roots" overrides), and only up to this size,
// well below the relay's TRANSFER_LIMIT ("insertInstance.maxBytes" can lower it).
const DEFAULT_INSERT_ROOTS = [path.join(os.homedir(), "Documents", "GitHub"), path.join(os.homedir(), ".t3", "userdata", "attachments")];
const INSERT_MAX_BYTES = 64 * 1024 * 1024;
// What each open Studio's place is (place id, universe, creator) is read out
// of the Studio itself and cached per target. A cached answer is refreshed in
// the background when the Studio list is read, and is never trusted for an
// upload past PLACE_MAX_AGE without being read again.
const PLACE_FRESH_MS = 60 * 1000;
// How often each machine's reach to the transfer relay is re-checked in the
// background, and how soon after a check that could not run at all.
const RELAY_FRESH_MS = 10 * 60 * 1000;
const RELAY_RETRY_MS = 60 * 1000;
const PLACE_MAX_AGE_MS = 10 * 60 * 1000;
// Roblox's own upload_image (URL-based, uploads as the Studio's logged-in
// account, no approval) is shadowed by the gateway's approved upload_images.
// Recorded once in config so the user can re-enable it from the Tools page.
const SHADOWED_BACKEND_TOOLS = ["upload_image"];
// Rotate the log at startup so it never grows unbounded (one .old generation kept).
try {
  if (fs.statSync(LOG_PATH).size > 2 * 1024 * 1024) fs.renameSync(LOG_PATH, LOG_PATH + ".old");
} catch {}

const now = () => new Date().toISOString();
const readConfig = () => JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
const writeConfig = (value) => fs.writeFileSync(CONFIG_PATH, JSON.stringify(value, null, 2) + "\n");
const safeName = (name) => typeof name === "string" && /^[A-Za-z0-9-]+$/.test(name);
const errorText = (e) => e instanceof Error ? e.message : String(e);
const textResult = (text, isError = false) => ({ content: [{ type: "text", text }], isError });
const textOf = (result) => (result?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The SDK words its own timeout "MCP error -32001: Request timed out".
const isTimeout = (e) => (e instanceof McpError && e.code === ErrorCode.RequestTimeout) || /timed?\s*out|timeout/i.test(errorText(e));
// The backend answered with a JSON-RPC error: it is alive, nothing to restart.
const isServerError = (e) => e instanceof McpError && e.code !== ErrorCode.ConnectionClosed && e.code !== ErrorCode.RequestTimeout;
// Test seam: a JSON file of { machine: [process, ...] } standing in for every
// machine's Studio process list (shape as in lib/place-hosts.js).
const PROCESS_FIXTURE = process.env.STUDIO_GATEWAY_PROCESS_FIXTURE || null;

// Some Roblox Studio MCP builds (Aug 2026) leak Lua JSON-encoding artifacts
// like "__hidden_json_table" into tool schemas, which strict MCP validation
// rejects. Strip them recursively so both the SDK and MCP clients accept them.
function stripSchemaArtifacts(value) {
  if (Array.isArray(value)) return value.map(stripSchemaArtifacts);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (key === "__hidden_json_table") continue;
      out[key] = stripSchemaArtifacts(entry);
    }
    return out;
  }
  return value;
}

// Lenient replacement for client.listTools(): Roblox's malformed schemas fail
// the SDK's built-in result validation, so accept anything shaped like a tool
// list and sanitize it ourselves.
const LENIENT_TOOLS_SCHEMA = z.object({ tools: z.array(z.unknown()) }).passthrough();
async function listToolsLenient(client, timeout) {
  const result = await client.request({ method: "tools/list", params: {} }, LENIENT_TOOLS_SCHEMA, { timeout });
  return (result.tools || [])
    .filter((tool) => tool && typeof tool === "object" && typeof tool.name === "string")
    .map((tool) => stripSchemaArtifacts(tool));
}

class TransferStore {
  constructor(dir) {
    this.dir = dir;
    this.sweep();
    this.timer = setInterval(() => this.sweep(), 10 * 60 * 1000);
    this.timer.unref?.();
  }
  metaPath(key) { return path.join(this.dir, `${key}.json`); }
  dataPath(key) { return path.join(this.dir, `${key}.rbxm`); }
  readMeta(key) {
    try { return JSON.parse(fs.readFileSync(this.metaPath(key), "utf8")); } catch { return null; }
  }
  put(bytes, info = {}) {
    const key = TRANSFER_KEY.test(String(info.key || "")) ? info.key : crypto.randomBytes(8).toString("hex");
    const meta = {
      key,
      bytes: bytes.length,
      name: String(info.name || "").slice(0, 200),
      source: String(info.source || "").slice(0, 200),
      createdAt: now(),
      expiresAt: new Date(Date.now() + TRANSFER_TTL_MS).toISOString(),
    };
    fs.writeFileSync(this.dataPath(key), bytes);
    fs.writeFileSync(this.metaPath(key), JSON.stringify(meta, null, 2) + "\n");
    return meta;
  }
  get(key) {
    if (!TRANSFER_KEY.test(key)) return null;
    const meta = this.readMeta(key);
    if (!meta) return null;
    try { return { meta, bytes: fs.readFileSync(this.dataPath(key)) }; } catch { return null; }
  }
  delete(key) {
    if (!TRANSFER_KEY.test(key)) return false;
    let existed = false;
    for (const file of [this.dataPath(key), this.metaPath(key)]) {
      try { fs.unlinkSync(file); existed = true; } catch {}
    }
    return existed;
  }
  list() {
    const out = [];
    for (const file of fs.readdirSync(this.dir)) {
      if (!file.endsWith(".json")) continue;
      const meta = this.readMeta(file.slice(0, -5));
      if (meta) out.push(meta);
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  sweep() {
    try {
      for (const meta of this.list()) if (Date.parse(meta.expiresAt) < Date.now()) this.delete(meta.key);
    } catch {}
  }
}


// Luau shared by both transfer scripts. HttpEnabled is raised only for the
// request and restored afterwards (the MCP plugin context may toggle it).
const LUAU_HELPERS = String.raw`
local HttpService = game:GetService("HttpService")
local SerializationService = game:GetService("SerializationService")
` + LUAU_RESOLVE_PATH + String.raw`
local function withHttp(callback)
	local before = HttpService.HttpEnabled
	local toggled = false
	if not before then
		local okSet = pcall(function() HttpService.HttpEnabled = true end)
		toggled = okSet and HttpService.HttpEnabled
	end
	local ok, result = pcall(callback)
	if toggled then pcall(function() HttpService.HttpEnabled = before end) end
	if not ok then error(result, 0) end
	return result
end
`;

// Run inside the SOURCE Studio: serialize the requested instances with
// SerializationService and POST the bytes to the gateway. Only names and byte
// counts come back, never the payload.
// Every path may be required to be one class (an animation upload wants a
// KeyframeSequence); a container is refused with a list of what it holds.
const LUAU_COLLECT = String.raw`
local instances, names, shortNames = {}, {}, {}
for _, rawPath in ipairs(PATHS) do
	local instance, problem = resolvePath(rawPath)
	if not instance then return "TRANSFER_ERROR: " .. problem end
	if instance == game or instance.Parent == game then
		return "TRANSFER_ERROR: '" .. rawPath .. "' is a service or the DataModel; only creatable instances can be serialized."
	end
	if REQUIRE_CLASS ~= "" and not instance:IsA(REQUIRE_CLASS) then
		local found = {}
		for _, child in ipairs(instance:GetChildren()) do
			if child:IsA(REQUIRE_CLASS) then table.insert(found, instance:GetFullName() .. "." .. child.Name) end
		end
		local hint = #found > 0 and (" It contains " .. #found .. " " .. REQUIRE_CLASS .. "(s): " .. table.concat(found, ", ") .. " - pass those paths instead.") or ""
		return "TRANSFER_ERROR: '" .. rawPath .. "' is a " .. instance.ClassName .. ", not a " .. REQUIRE_CLASS .. "." .. hint
	end
	table.insert(instances, instance)
	table.insert(names, instance:GetFullName() .. " (" .. instance.ClassName .. ")")
	table.insert(shortNames, instance.Name)
end
if #instances == 0 then return "TRANSFER_ERROR: no instance paths were given." end
local okSer, bytes = pcall(function() return SerializationService:SerializeInstancesAsync(instances) end)
if not okSer then return "TRANSFER_ERROR: SerializeInstancesAsync failed: " .. tostring(bytes) end
`;

const LUAU_UPLOAD = String.raw`
local BASE_URL = __BASE_URL__
local TOKEN = __TOKEN__
local PATHS = __PATHS__
local LABEL = __LABEL__
local REQUIRE_CLASS = __REQUIRE_CLASS__
${LUAU_HELPERS}
${LUAU_COLLECT}
local okHttp, response = pcall(withHttp, function()
	return HttpService:RequestAsync({
		Url = BASE_URL .. "/transfer?name=" .. HttpService:UrlEncode(LABEL) .. "&source=" .. HttpService:UrlEncode(game.Name .. " (" .. tostring(game.PlaceId) .. ")"),
		Method = "POST",
		Headers = { ["Content-Type"] = "application/octet-stream", ["X-Transfer-Token"] = TOKEN },
		Body = buffer.tostring(bytes),
	})
end)
if not okHttp then return "TRANSFER_ERROR: HTTP POST failed: " .. tostring(response) end
if not response.Success then return "TRANSFER_ERROR: gateway answered HTTP " .. tostring(response.StatusCode) .. ": " .. tostring(response.Body) end
local okJson, meta = pcall(function() return HttpService:JSONDecode(response.Body) end)
if not okJson or type(meta) ~= "table" or not meta.key then return "TRANSFER_ERROR: unexpected gateway reply: " .. tostring(response.Body) end
return HttpService:JSONEncode({ status = "uploaded", key = meta.key, bytes = buffer.len(bytes), count = #instances, instances = names, shortNames = shortNames, expiresAt = meta.expiresAt })
`;

// Run inside the DESTINATION Studio: GET the bytes, deserialize, parent them,
// then DELETE the key from the gateway once everything landed.
const LUAU_DOWNLOAD = String.raw`
local BASE_URL = __BASE_URL__
local TOKEN = __TOKEN__
local KEY = __KEY__
local PARENT_PATH = __PARENT_PATH__
local KEEP = __KEEP__
${LUAU_HELPERS}
local parent, problem = resolvePath(PARENT_PATH)
if not parent then return "TRANSFER_ERROR: destination parent " .. problem end
local okHttp, response = pcall(withHttp, function()
	return HttpService:RequestAsync({
		Url = BASE_URL .. "/transfer/" .. KEY,
		Method = "GET",
		Headers = { ["X-Transfer-Token"] = TOKEN },
	})
end)
if not okHttp then return "TRANSFER_ERROR: HTTP GET failed: " .. tostring(response) end
if response.StatusCode == 404 then return "TRANSFER_ERROR: key '" .. KEY .. "' is not on the gateway (already consumed, expired, or never uploaded)." end
if not response.Success then return "TRANSFER_ERROR: gateway answered HTTP " .. tostring(response.StatusCode) .. ": " .. tostring(response.Body) end
local bytes = buffer.fromstring(response.Body)
local okDe, instances = pcall(function() return SerializationService:DeserializeInstancesAsync(bytes) end)
if not okDe then return "TRANSFER_ERROR: DeserializeInstancesAsync failed (" .. buffer.len(bytes) .. " bytes): " .. tostring(instances) end
local names = {}
for _, instance in ipairs(instances) do
	instance.Parent = parent
	table.insert(names, instance:GetFullName() .. " (" .. instance.ClassName .. ")")
end
local deleted = false
if not KEEP then
	local okDel, delResponse = pcall(withHttp, function()
		return HttpService:RequestAsync({ Url = BASE_URL .. "/transfer/" .. KEY, Method = "DELETE", Headers = { ["X-Transfer-Token"] = TOKEN } })
	end)
	deleted = okDel and delResponse.Success or false
end
return HttpService:JSONEncode({ status = "downloaded", key = KEY, bytes = buffer.len(bytes), count = #instances, parent = parent:GetFullName(), instances = names, deletedFromGateway = deleted, kept = KEEP })
`;

// Preflight run in BOTH Studios before a move: confirms SerializationService,
// HttpService availability (and that HttpEnabled can be raised if it is off),
// and that this Studio can actually reach the gateway's transfer endpoint.
const LUAU_CHECK = String.raw`
local BASE_URL = __BASE_URL__
local TOKEN = __TOKEN__
${LUAU_HELPERS}
local report = { place = game.Name, placeId = game.PlaceId, serializationService = SerializationService ~= nil, gatewayUrl = BASE_URL, networkCapability = true, httpEnabled = false }
local okRead, readError = pcall(function() report.httpEnabled = HttpService.HttpEnabled end)
if not okRead then
	report.networkCapability = false
	report.networkError = tostring(readError)
end
local okToggle = okRead and pcall(function()
	local before = HttpService.HttpEnabled
	HttpService.HttpEnabled = true
	report.canToggleHttp = HttpService.HttpEnabled == true
	HttpService.HttpEnabled = before
end)
if not okToggle then report.canToggleHttp = false end
local okHttp, response = false, report.networkError
if okRead then
	okHttp, response = pcall(withHttp, function()
		return HttpService:RequestAsync({ Url = BASE_URL .. "/transfer/ping", Method = "GET", Headers = { ["X-Transfer-Token"] = TOKEN } })
	end)
end
if okHttp then
	report.gatewayReachable = response.Success
	report.gatewayStatus = response.StatusCode
	if not response.Success then report.gatewayError = tostring(response.Body) end
else
	report.gatewayReachable = false
	report.gatewayError = tostring(response)
end
report.httpUsable = report.networkCapability and (report.httpEnabled or report.canToggleHttp) and report.gatewayReachable == true
report.mode = report.httpUsable and "http" or "inline"
report.ok = report.serializationService
return HttpService:JSONEncode(report)
`;

// Which place a Studio has open, read straight from the DataModel: the place
// id, the universe (GameId) and the creator that owns it. Every value is
// validated by the gateway before it is cached or used - an unpublished place
// reports 0 for all of them.
const LUAU_PLACE_INFO = String.raw`--[[gateway:place-info]]
local HttpService = game:GetService("HttpService")
local okType, creatorType = pcall(function() return game.CreatorType.Name end)
local okPlace, placeId = pcall(function() return game.PlaceId end)
local okGame, gameId = pcall(function() return game.GameId end)
local okCreator, creatorId = pcall(function() return game.CreatorId end)
return HttpService:JSONEncode({
	placeId = okPlace and placeId or -1,
	universeId = okGame and gameId or -1,
	creatorId = okCreator and creatorId or -1,
	creatorType = okType and creatorType or "Unknown",
	name = game.Name,
})
`;

// Run inside the Studio that holds the KeyframeSequences: upload each one as
// an Animation asset with AssetService:CreateAssetAsync (plugin context, no
// prompt) and report the resulting ids. Nothing but ids and names comes back.
const LUAU_CREATE_ANIMATION = String.raw`--[[gateway:upload-animation]]
local PATHS = __PATHS__
local DESCRIPTION = __DESCRIPTION__
local GROUP_ID = __GROUP_ID__
local HttpService = game:GetService("HttpService")
local AssetService = game:GetService("AssetService")
` + LUAU_RESOLVE_PATH + String.raw`
if typeof(AssetService.CreateAssetAsync) ~= "function" then
	return "UPLOAD_ERROR: AssetService:CreateAssetAsync is not available in this Studio (update Roblox Studio)."
end
local sequences = {}
for _, rawPath in ipairs(PATHS) do
	local instance, problem = resolvePath(rawPath)
	if not instance then return "UPLOAD_ERROR: " .. problem end
	if not instance:IsA("KeyframeSequence") then
		local found = {}
		for _, child in ipairs(instance:GetChildren()) do
			if child:IsA("KeyframeSequence") then table.insert(found, instance:GetFullName() .. "." .. child.Name) end
		end
		local hint = #found > 0 and (" It contains " .. #found .. " KeyframeSequence(s): " .. table.concat(found, ", ") .. " - pass those paths instead.") or ""
		return "UPLOAD_ERROR: '" .. rawPath .. "' is a " .. instance.ClassName .. ", not a KeyframeSequence." .. hint
	end
	table.insert(sequences, { path = rawPath, instance = instance })
end
if #sequences == 0 then return "UPLOAD_ERROR: no instance paths were given." end
local results, uploaded, failed = {}, 0, 0
for _, entry in ipairs(sequences) do
	local params = {
		Name = entry.instance.Name,
		Description = DESCRIPTION,
		CreatorType = GROUP_ID and Enum.AssetCreatorType.Group or Enum.AssetCreatorType.User,
	}
	if GROUP_ID then params.CreatorId = GROUP_ID end
	local ok, status, assetId = pcall(function()
		return AssetService:CreateAssetAsync(entry.instance, Enum.AssetType.Animation, params)
	end)
	local item = { asset = entry.path, name = params.Name }
	if ok and status == Enum.CreateAssetResult.Success and assetId then
		item.ok = true
		item.id = tonumber(assetId) or tostring(assetId)
		item.reference = "rbxassetid://" .. tostring(assetId)
		uploaded += 1
	else
		item.ok = false
		if not ok then
			item.error = tostring(status)
		else
			item.error = tostring(status) .. (assetId ~= nil and (": " .. tostring(assetId)) or "")
		end
		failed += 1
	end
	table.insert(results, item)
end
return HttpService:JSONEncode({
	place = game.Name,
	placeId = game.PlaceId,
	creatorType = GROUP_ID and "Group" or "User",
	creatorId = GROUP_ID,
	total = #results,
	uploaded = uploaded,
	failed = failed,
	items = results,
})
`;

// Run inside the Studio an uploaded mesh belongs in: load the asset with
// InsertService:LoadAsset and parent what came back under PARENT_PATH, as one
// undoable change, selected. With ASSET_ID nil it only resolves the parent, so
// a bad path is refused before anything permanent is uploaded.
const LUAU_INSERT_ASSET = String.raw`--[[gateway:insert-asset]]
local ASSET_ID = __ASSET_ID__
local NAME = __NAME__
local PARENT_PATH = __PARENT_PATH__
local HttpService = game:GetService("HttpService")
` + LUAU_RESOLVE_PATH + String.raw`
local parent, problem = resolvePath(PARENT_PATH)
if not parent then return "INSERT_ERROR: " .. problem end
if parent == game then return "INSERT_ERROR: cannot insert directly under game - give a service or an instance, e.g. game.Workspace." end
if ASSET_ID == nil then
	return HttpService:JSONEncode({ parent = parent:GetFullName() })
end
local ok, container = pcall(function() return game:GetService("InsertService"):LoadAsset(ASSET_ID) end)
if not ok then return "INSERT_ERROR: LoadAsset failed: " .. tostring(container) end
local children = container:GetChildren()
if #children == 0 then
	container:Destroy()
	return "INSERT_ERROR: LoadAsset returned an empty model."
end
local ChangeHistoryService = game:GetService("ChangeHistoryService")
local okRecord, recording = pcall(function() return ChangeHistoryService:TryBeginRecording("Insert " .. NAME) end)
local inserted = container
if #children == 1 then
	inserted = children[1]
	inserted.Parent = nil
	container:Destroy()
end
inserted.Name = NAME
inserted.Parent = parent
if okRecord and recording then pcall(function() ChangeHistoryService:FinishRecording(recording, Enum.FinishRecordingOperation.Commit) end) end
pcall(function() game:GetService("Selection"):Set({ inserted }) end)
local meshParts = 0
for _, descendant in ipairs(inserted:GetDescendants()) do
	if descendant:IsA("MeshPart") then meshParts += 1 end
end
return HttpService:JSONEncode({
	parent = parent:GetFullName(),
	path = inserted:GetFullName(),
	className = inserted.ClassName,
	meshParts = meshParts,
})
`;

// Refuses anything that could not own an upload. A cached place is only ever
// one that passed this; a bad report is kept as a problem, never as data.
function validatePlaceReport(report) {
  const positive = (value) => Number.isInteger(value) && value > 0;
  if (!report || typeof report !== "object") return { problem: "Studio returned no place report." };
  if (!positive(report.placeId)) return { problem: `this place is not published (PlaceId is ${report.placeId ?? "unknown"}). Publish it to Roblox (File > Publish to Roblox As...) and try again.` };
  if (!positive(report.universeId)) return { problem: `Studio reported no universe for this place (GameId is ${report.universeId ?? "unknown"}). Publish the place and reopen it from the Creator Dashboard.` };
  if (!positive(report.creatorId)) return { problem: `Studio reported creator id ${report.creatorId ?? "unknown"} for this place, which cannot own an upload. Reopen the published place from the Creator Dashboard.` };
  if (report.creatorType !== "User" && report.creatorType !== "Group") return { problem: `Studio reported creator type '${report.creatorType ?? "unknown"}' for this place; only User and Group places can own uploads.` };
  const name = typeof report.name === "string" && report.name.trim() ? report.name.trim() : `Place ${report.placeId}`;
  return { info: { placeId: report.placeId, universeId: report.universeId, creatorId: report.creatorId, creatorType: report.creatorType, name } };
}

// Inline fallback for Studios whose execute_luau sandbox lacks the Network
// capability (seen on Studio 0.739 on the Mac): the bytes ride inside the
// execute_luau exchange itself as base64, chunked through a temporary
// non-archivable Folder in ServerStorage because nothing else (_G, shared)
// survives between calls. The gateway builds and consumes those chunks, so
// the payload still never reaches an agent's context.
const LUAU_BASE64 = String.raw`
local ENC, DEC = {}, {}
do
	local alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	for i = 1, 64 do
		local ch = alphabet:sub(i, i)
		ENC[i - 1] = ch
		DEC[ch:byte()] = i - 1
	end
end
local function b64encode(data)
	local n = #data
	local out = table.create(math.ceil(n / 3))
	for i = 1, n - 2, 3 do
		local a, b, c = string.byte(data, i, i + 2)
		local v = a * 65536 + b * 256 + c
		out[#out + 1] = ENC[bit32.rshift(v, 18)] .. ENC[bit32.band(bit32.rshift(v, 12), 63)] .. ENC[bit32.band(bit32.rshift(v, 6), 63)] .. ENC[bit32.band(v, 63)]
	end
	local rem = n % 3
	if rem == 1 then
		local v = string.byte(data, n) * 65536
		out[#out + 1] = ENC[bit32.rshift(v, 18)] .. ENC[bit32.band(bit32.rshift(v, 12), 63)] .. "=="
	elseif rem == 2 then
		local a, b = string.byte(data, n - 1, n)
		local v = a * 65536 + b * 256
		out[#out + 1] = ENC[bit32.rshift(v, 18)] .. ENC[bit32.band(bit32.rshift(v, 12), 63)] .. ENC[bit32.band(bit32.rshift(v, 6), 63)] .. "="
	end
	return table.concat(out)
end
local function b64decode(text)
	local out = table.create(math.ceil(#text / 4))
	for i = 1, #text, 4 do
		local a, b, c, d = string.byte(text, i, i + 3)
		local va, vb, vc, vd = DEC[a], DEC[b], DEC[c], DEC[d]
		if not va or not vb then error("invalid base64 at offset " .. i) end
		local v = va * 262144 + vb * 4096 + (vc or 0) * 64 + (vd or 0)
		if vd then
			out[#out + 1] = string.char(bit32.rshift(v, 16), bit32.band(bit32.rshift(v, 8), 255), bit32.band(v, 255))
		elseif vc then
			out[#out + 1] = string.char(bit32.rshift(v, 16), bit32.band(bit32.rshift(v, 8), 255))
		else
			out[#out + 1] = string.char(bit32.rshift(v, 16))
		end
	end
	return table.concat(out)
end
local function stash(key, create)
	local ServerStorage = game:GetService("ServerStorage")
	local name = "__StudioGatewayTransfer_" .. key
	local folder = ServerStorage:FindFirstChild(name)
	if not folder and create then
		folder = Instance.new("Folder")
		folder.Name = name
		folder.Archivable = false
		folder.Parent = ServerStorage
	end
	return folder
end
`;

const LUAU_INLINE_COPY_BEGIN = String.raw`--[[gateway:inline-copy-begin]]
local KEY = __KEY__
local PATHS = __PATHS__
local CHUNK = __CHUNK__
local REQUIRE_CLASS = __REQUIRE_CLASS__
${LUAU_HELPERS}
${LUAU_BASE64}
${LUAU_COLLECT}
local encoded = b64encode(buffer.tostring(bytes))
local folder = stash(KEY, true)
folder:ClearAllChildren()
local chunks = 0
for i = 1, #encoded, CHUNK do
	chunks += 1
	local value = Instance.new("StringValue")
	value.Name = tostring(chunks)
	value.Value = encoded:sub(i, i + CHUNK - 1)
	value.Parent = folder
end
return HttpService:JSONEncode({ status = "staged", key = KEY, bytes = buffer.len(bytes), encodedLength = #encoded, chunks = chunks, count = #instances, instances = names, shortNames = shortNames })
`;

const LUAU_INLINE_COPY_CHUNK = String.raw`--[[gateway:inline-copy-chunk]]
local KEY = __KEY__
local INDEX = __INDEX__
local LAST = __LAST__
local HttpService = game:GetService("HttpService")
${LUAU_BASE64}
local folder = stash(KEY, false)
if not folder then return "TRANSFER_ERROR: staged chunks for key '" .. KEY .. "' are gone from ServerStorage." end
local value = folder:FindFirstChild(tostring(INDEX))
if not value then return "TRANSFER_ERROR: chunk " .. tostring(INDEX) .. " of key '" .. KEY .. "' is missing." end
local chunk = value.Value
if LAST then folder:Destroy() end
return HttpService:JSONEncode({ index = INDEX, chunk = chunk })
`;

const LUAU_INLINE_PASTE_CHUNK = String.raw`--[[gateway:inline-paste-chunk]]
local KEY = __KEY__
local INDEX = __INDEX__
local DATA = __DATA__
local HttpService = game:GetService("HttpService")
${LUAU_BASE64}
local folder = stash(KEY, true)
if INDEX == 1 then folder:ClearAllChildren() end
local value = Instance.new("StringValue")
value.Name = tostring(INDEX)
value.Value = DATA
value.Parent = folder
return HttpService:JSONEncode({ index = INDEX, stored = #DATA })
`;

const LUAU_INLINE_PASTE_END = String.raw`--[[gateway:inline-paste-end]]
local KEY = __KEY__
local PARENT_PATH = __PARENT_PATH__
local CHUNKS = __CHUNKS__
local EXPECTED_BYTES = __EXPECTED_BYTES__
${LUAU_HELPERS}
${LUAU_BASE64}
local parent, problem = resolvePath(PARENT_PATH)
if not parent then return "TRANSFER_ERROR: destination parent " .. problem end
local folder = stash(KEY, false)
if not folder then return "TRANSFER_ERROR: staged chunks for key '" .. KEY .. "' are gone from ServerStorage." end
local pieces = {}
for i = 1, CHUNKS do
	local value = folder:FindFirstChild(tostring(i))
	if not value then folder:Destroy() return "TRANSFER_ERROR: chunk " .. i .. " of " .. CHUNKS .. " never arrived." end
	pieces[i] = value.Value
end
folder:Destroy()
local okDecode, raw = pcall(b64decode, table.concat(pieces))
if not okDecode then return "TRANSFER_ERROR: base64 decode failed: " .. tostring(raw) end
if #raw ~= EXPECTED_BYTES then return "TRANSFER_ERROR: decoded " .. #raw .. " bytes but expected " .. EXPECTED_BYTES end
local bytes = buffer.fromstring(raw)
local okDe, instances = pcall(function() return SerializationService:DeserializeInstancesAsync(bytes) end)
if not okDe then return "TRANSFER_ERROR: DeserializeInstancesAsync failed (" .. #raw .. " bytes): " .. tostring(instances) end
local names = {}
for _, instance in ipairs(instances) do
	instance.Parent = parent
	table.insert(names, instance:GetFullName() .. " (" .. instance.ClassName .. ")")
end
return HttpService:JSONEncode({ status = "pasted", key = KEY, bytes = #raw, count = #instances, parent = parent:GetFullName(), instances = names })
`;

// execute_luau results are truncated around 100k characters and the whole
// request rides through a stdio MCP hop, so keep chunks comfortably inside.
const INLINE_COPY_CHUNK = 90000;
const INLINE_PASTE_CHUNK = 200000;


function tailscaleBinary() {
  const candidates = process.platform === "win32"
    ? [path.join(process.env.ProgramFiles || "C:\\Program Files", "Tailscale", "tailscale.exe")]
    : ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale"];
  return candidates.find((candidate) => fs.existsSync(candidate)) || "tailscale";
}
const tailscale = (args) => new Promise((resolve) => execFile(tailscaleBinary(), args, { windowsHide: true, timeout: 20000 }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ""), stderr: String(stderr || "") })));

class Gateway {
  constructor() {
    this.config = readConfig();
    this.config.disabledTools ||= [];
    this.backends = new Map();
    this.activity = [];
    this.activeCalls = new Map();
    this.nextCallId = 1;
    this.startedAt = Date.now();
    // Studio-to-Studio transfer relay: opaque .rbxm bytes parked on disk, keyed
    // by a random id, guarded by a per-install token that the gateway itself
    // injects into the Luau it runs in each Studio.
    this.config.transfer = { ...(this.config.transfer || {}) };
    this.config.transfer.port ||= (Number(this.config.port) || 4747) + 3;
    if (!this.config.transfer.token) { this.config.transfer.token = crypto.randomBytes(24).toString("hex"); writeConfig(this.config); }
    this.transfers = new TransferStore(TRANSFER_DIR);
    this.transferPublicUrl = this.config.transfer.publicUrl || null;
    this.transferTailscale = this.config.transfer.tailscale === false ? "disabled" : "pending";
    // Per-Studio place cache: target_studio_id -> { info, problem, checkedAt,
    // probedAt, lastGood, reportedName }. lastGood is the latest validated
    // place, kept (marked stale) while the Studio does not answer.
    this.places = new Map();
    // Studios each machine's MCP server listed last time:
    // machine -> Map(target_studio_id -> { firstSeenAt, name }).
    this.listed = new Map();
    // Calls in flight per Studio. A Studio busy with one call is not probed,
    // and a timeout while another call is running is not held against it.
    this.targetBusy = new Map();
    // Each machine's Studio processes, for naming Studios that cannot be asked:
    // machine -> { list, at, loading, error }.
    this.processCache = new Map();
    // A Studio that stops answering is quarantined on its own; its machine's
    // backend keeps serving the others. config.json's optional "health" block
    // overrides the timings (see DEFAULT_HEALTH_CONFIG).
    this.health = createTargetHealth({
      recheck: (fullId, timeoutMs) => this.recheckTarget(fullId, timeoutMs),
      log: (entry) => this.log(entry),
      config: this.config.health || {},
      onQuarantine: (fullId) => { void this.restartIfAllStuck(fullId).catch(() => {}); },
      onRejoin: (fullId) => {
        const target = this.parseTargetStudioId(fullId);
        if (!target.problem) void this.probePlace(target).catch(() => {});
      },
    });
    // Per machine: can its Studios reach the transfer relay over HTTP, or do
    // copies there fall back to inline mode? machine -> { mode, reason, target,
    // checkedAt } from the latest preflight, plus attemptAt/checking.
    this.relayChecks = new Map();
    // Per Studio, the same answer: target_studio_id -> { mode, reason, cause,
    // fix, placeId, checkedAt } plus attemptAt/checking (checkStudioRelay).
    this.studioRelay = new Map();
    this.config.assets = { ...(this.config.assets || {}) };
    if (!Array.isArray(this.config.assets.shadowedBackendTools)) {
      for (const name of SHADOWED_BACKEND_TOOLS) if (!this.config.disabledTools.includes(name)) this.config.disabledTools.push(name);
      this.config.assets.shadowedBackendTools = [...SHADOWED_BACKEND_TOOLS];
      writeConfig(this.config);
    }
    this.assets = null; // attached once the service exists (it needs this gateway)
    // Agents sharing a Studio queue for its one playtest. config.json's
    // optional "playtest" block overrides the timings (see DEFAULT_PLAYTEST_CONFIG).
    this.playtests = createPlaytestQueue({ studio: this, log: (entry) => this.log(entry), config: this.config.playtest || {} });
    // Whether Studio is signed in on each machine, from Studio's own logs
    // (lib/studio-signin.js). A signed-out machine raises the app's "Sign in
    // needed" alert, and open_place / open_test_copy refuse to launch there.
    // config.json's optional "signIn" block overrides the timings.
    this.signIn = createSignInWatch({
      hostFor: (machine) => this.machineHostFor(machine),
      machines: () => this.enabledBackends().filter((rt) => rt.state === "connected").map((rt) => rt.config.name),
      log: (entry) => this.log(entry),
      onChange: (change) => { events.emit("sign-in", { machine: change.machine, label: this.backends.has(change.machine) ? this.label(this.backends.get(change.machine)) : change.machine, state: change.state.state, previous: change.previous?.state || null }); events.emit("changed"); },
      config: this.config.signIn || {},
      // Kept across restarts: a signed-out machine stays refused until checked.
      file: path.join(DATA_ROOT, "sign-in.json"),
    });
    // Agents open places themselves through open_place, which never opens
    // the same place twice. config.json's optional "openPlace" block overrides
    // the timings and the cooldown (see DEFAULT_OPEN_PLACE_CONFIG).
    this.launcher = createPlaceLauncher({
      studio: this,
      hostFor: (machine) => this.placeHostFor(machine),
      dataRoot: DATA_ROOT,
      log: (entry) => this.log(entry),
      config: this.config.openPlace || {},
      onConnected: (fullId) => { void this.captureUndoBaseline(fullId); },
      signIn: this.signIn,
    });
    // Playtest video is Studio's own video_capture tool, forwarded like any
    // other; this copies each recording's files from the Studio's machine to
    // the hub (lib/video-capture.js). config.json's optional "recording"
    // block overrides keepDays.
    this.videoCapture = createVideoCapture({
      hostFor: (machine) => this.machineHostFor(machine),
      dataRoot: DATA_ROOT,
      log: (entry) => this.log(entry),
      config: { keepDays: this.config.recording?.keepDays ?? 7 },
    });
    // OS-level screenshots, run by the Roblox Agent Gateway app on the
    // machine (a Mac) so macOS attributes them to the app, never to ssh.
    this.machineControl = createMachineControl({ studio: this, devices: () => this.devices, dataRoot: DATA_ROOT, log: (entry) => this.log(entry) });
    // set_emulated_device: Studio's Device dropdown through its own API.
    this.deviceSimulator = createDeviceSimulator({ studio: this });
    // Saves every image a tool returns on the hub, and save_image copies one
    // where an agent needs it, so no agent decodes base64 through a shell.
    this.savedImages = createSavedImages({ dataRoot: DATA_ROOT });
    // Every agent tool call, with its intent, machine and place, for the
    // dashboard's History page. config.json's optional "history" block
    // overrides the limits (see DEFAULT_HISTORY_CONFIG).
    this.history = createCallHistory({
      file: HISTORY_PATH,
      describe: (tool, args) => this.describeCall(tool, args),
      isRead: (tool) => INTENT_OPTIONAL_TOOLS.has(tool),
      config: this.config.history || {},
    });
    for (const backend of this.config.backends) this.addRuntime(backend);
  }

  // Where an agent's call ran, for the History page: the machine (device) and
  // the place open in that Studio, from what is already known - a Studio is
  // never asked just to fill this in.
  describeCall(tool, args = {}) {
    const raw = String(args.target_studio_id || "").trim();
    const colon = raw.indexOf(":");
    const machine = colon > 0 ? raw.slice(0, colon) : String(args.machine || args.backend || "").trim() || null;
    const rt = machine ? this.backends.get(machine) : null;
    const out = { machine, machineLabel: rt ? this.label(rt) : null, targetStudioId: raw || null, studioName: null, place: null };
    if (colon > 0) {
      const entry = this.places.get(raw);
      const info = entry?.info || entry?.lastGood?.info || null;
      const listedName = this.listed.get(machine)?.get(raw)?.name;
      const windowName = typeof listedName === "string" ? listedName.replace(/\s*\(placeId:\s*\d+\)\s*$/i, "").trim() : "";
      out.studioName = windowName || info?.name || entry?.reportedName || null;
      if (info) out.place = { name: info.name, placeId: info.placeId, universeId: info.universeId };
      else if (entry?.unpublished) out.place = { name: out.studioName || "Unpublished place", unpublished: true };
    } else if (tool === "open_place") {
      if (args.place_id) out.place = { placeId: Number(args.place_id) };
      else if (args.file) out.place = { name: String(args.file).split(/[\\/]/).pop(), file: true };
    }
    return out;
  }

  // ------------------------------------------------------ place per Studio

  async probePlace(target) {
    const previous = this.places.get(target.fullId) || null;
    if (previous?.probing) return previous.probing;
    const probing = (async () => {
      // A Studio in play mode has no Edit datamodel; the server one carries
      // the same place identity. Every read is short: a healthy Studio answers
      // in milliseconds, and one that does not must never hold up a listing.
      const timeoutMs = this.health.settings.probeTimeoutMs;
      let run = null;
      for (const datamodel of ["Edit", "Server"]) {
        run = await this.runLuauReport(target, LUAU_PLACE_INFO, {}, "PLACE_ERROR:", datamodel, { timeoutMs });
        // A Studio that did not answer will not answer for the other datamodel either.
        if (!run.error || this.health.unresponsive(target.fullId)) break;
      }
      const checkedAt = Date.now();
      const lastGood = previous?.lastGood || null;
      let entry;
      if (run.error) {
        // Could not ask right now. A still-recent good answer stays usable; a
        // bad one never becomes good by being unreachable.
        const keep = previous?.info && checkedAt - previous.checkedAt < PLACE_MAX_AGE_MS;
        entry = { info: keep ? previous.info : null, problem: `could not read the place from ${target.fullId}: ${run.error}`, checkedAt: keep ? previous.checkedAt : checkedAt, probedAt: checkedAt, lastGood, reportedName: previous?.reportedName || null, unpublished: Boolean(previous?.unpublished) };
      } else {
        const checked = validatePlaceReport(run.report);
        const reportedName = typeof run.report?.name === "string" && run.report.name.trim() ? run.report.name.trim() : null;
        entry = checked.info
          ? { info: { ...checked.info, checkedAt: new Date(checkedAt).toISOString() }, problem: null, checkedAt, probedAt: checkedAt, lastGood: { info: checked.info, checkedAt }, reportedName }
          : { info: null, problem: `${target.fullId}: ${checked.problem}`, checkedAt, probedAt: checkedAt, lastGood: null, reportedName, unpublished: run.report?.placeId === 0 };
        if (!checked.info && previous?.info) this.log({ type: "place", targetStudioId: target.fullId, message: `place no longer valid: ${checked.problem}` });
        else if (checked.info && (previous?.info?.placeId !== checked.info.placeId || previous?.info?.creatorId !== checked.info.creatorId)) this.log({ type: "place", targetStudioId: target.fullId, message: `place ${checked.info.placeId} "${checked.info.name}" (universe ${checked.info.universeId}, ${checked.info.creatorType.toLowerCase()} ${checked.info.creatorId})` });
      }
      this.places.set(target.fullId, entry);
      return entry;
    })();
    this.places.set(target.fullId, { ...(previous || { info: null, problem: null, checkedAt: 0 }), probing });
    try { return await probing; }
    finally { const current = this.places.get(target.fullId); if (current?.probing === probing) delete current.probing; }
  }

  // The place an upload for this Studio belongs to, or a refusal. Only a
  // validated, recent answer is accepted; anything else is read again live,
  // and if the Studio still cannot give a good answer the upload does not happen.
  async requirePlace(target) {
    const cached = this.places.get(target.fullId);
    if (cached?.info && Date.now() - cached.checkedAt < PLACE_MAX_AGE_MS) return cached.info;
    const entry = await this.probePlace(target);
    if (entry.info && Date.now() - entry.checkedAt < PLACE_MAX_AGE_MS) return entry.info;
    throw new Error(entry.problem || `Could not determine the place open in ${target.fullId}.`);
  }

  // Where upload_meshes will put things, checked before the upload is queued.
  async resolveInsertParent(target, parentPath) {
    const run = await this.runLuauReport(target, LUAU_INSERT_ASSET, { ASSET_ID: "nil", NAME: luauString(""), PARENT_PATH: luauString(parentPath) }, "INSERT_ERROR:");
    if (run.error) throw new Error(`Cannot insert under '${parentPath}': ${run.error}`);
    return run.report.parent;
  }

  // Load a freshly uploaded asset into a Studio. Roblox can take a few seconds
  // to make a new asset loadable, so only a LoadAsset failure is retried.
  async insertAsset(target, { assetId, name, parentPath, attempts = 6, delayMs = 5000 }) {
    let run;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      run = await this.runLuauReport(target, LUAU_INSERT_ASSET, { ASSET_ID: String(Number(assetId)), NAME: luauString(name), PARENT_PATH: luauString(parentPath) }, "INSERT_ERROR:");
      if (!run.error || !/LoadAsset failed/.test(run.error) || attempt === attempts) break;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    if (run.error) throw new Error(run.error);
    this.log({ type: "insert", targetStudioId: target.fullId, message: `inserted asset ${assetId} as ${run.report.path}` });
    return run.report;
  }

  placeSummary(fullId) {
    const entry = this.places.get(fullId);
    if (!entry) return { place: null };
    const place = entry.info ? { ...entry.info, creatorName: this.creatorDisplay(entry.info) } : null;
    return { place, ...(entry.problem ? { placeProblem: entry.problem } : {}) };
  }

  // Who made a place, by name: '@username' or the group's name. Looked up in
  // the background and cached, so a listing never waits on Roblox; until then
  // (or when Roblox has no such creator) it is null.
  creatorDisplay(place) {
    if (!place?.creatorId) return null;
    const key = `${place.creatorType}:${place.creatorId}`;
    this.creatorNames ||= new Map();
    const hit = this.creatorNames.get(key);
    const fresh = hit && Date.now() - hit.at < (hit.name ? 6 * 60 * 60 * 1000 : 10 * 60 * 1000);
    if (!fresh && !hit?.pending) {
      this.creatorNames.set(key, { name: hit?.name || null, at: hit?.at || 0, pending: true });
      const lookup = place.creatorType === "Group"
        ? groupInfo(place.creatorId).then((group) => group?.name || null)
        : userInfo(place.creatorId).then((user) => (user?.name ? `@${user.name}` : null));
      lookup.catch(() => null).then((name) => this.creatorNames.set(key, { name: name || hit?.name || null, at: Date.now() }));
    }
    return hit?.name || null;
  }

  // upload_animations: publish KeyframeSequences from a Studio as Animation
  // assets through AssetService:CreateAssetAsync. Runs entirely inside the
  // target Studio under the account logged into it; only ids come back.
  async toolUploadAnimations(args = {}) {
    const json = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });
    const studio = String(args.target_studio_id || "").trim();
    if (!studio) return json({ ok: false, error: "upload_animations requires target_studio_id (machine-prefixed, from list_roblox_studios) of the Studio that holds the KeyframeSequences." }, true);
    const paths = Array.isArray(args.instance_paths) ? args.instance_paths.map((p) => String(p).trim()).filter(Boolean) : [];
    if (!paths.length) return json({ ok: false, error: "upload_animations requires instance_paths: a list of KeyframeSequence paths, e.g. [\"game.Workspace.Rig.AnimSaves.Walk\"]. The Animation Editor's Save creates them under <Rig>.AnimSaves." }, true);
    const target = this.parseTargetStudioId(studio);
    if (target.problem) return json({ ok: false, error: `upload_animations requires explicit stateless routing. ${target.problem}` }, true);
    const description = String(args.description ?? "Uploaded via Roblox Agent Gateway").trim();
    let groupId = null;
    if (args.group_id !== undefined && args.group_id !== null && String(args.group_id).trim() !== "") {
      if (!/^\d+$/.test(String(args.group_id).trim())) return json({ ok: false, error: `upload_animations: group_id must be a numeric Roblox group id, got '${args.group_id}'.` }, true);
      groupId = String(args.group_id).trim();
    }
    const run = await this.runLuauReport(target, LUAU_CREATE_ANIMATION, {
      PATHS: luauStringList(paths), DESCRIPTION: luauString(description), GROUP_ID: groupId ?? "nil",
    }, "UPLOAD_ERROR:");
    if (run.error) return json({ ok: false, stage: "upload", error: run.error }, true);
    const report = run.report;
    const ok = report.failed === 0;
    this.log({ type: "upload", targetStudioId: target.fullId, message: `upload_animations: ${report.uploaded}/${report.total} uploaded as ${report.creatorType}${groupId ? ` ${groupId}` : ""}${ok ? "" : ` (${report.failed} failed)`}` });
    return json({
      ok, creatorType: report.creatorType, creatorId: report.creatorId ?? null,
      total: report.total, uploaded: report.uploaded, failed: report.failed, items: report.items,
      note: ok
        ? "Use each reference as Animation.AnimationId. Animation assets cannot be deleted, only archived on the Creator Dashboard."
        : "Some uploads failed; see items[].error. Typical causes: Studio is not logged in, the account lacks upload rights for the group, moderation rejected the name, or the place is not published.",
    }, !ok && report.uploaded === 0);
  }

  transferLocalUrl() { return `http://127.0.0.1:${this.config.transfer.port}`; }
  // The hub: the machine this gateway runs on, where the Rojo projects are
  // served, edits are made and test copies are built. config.json's
  // "hub" names it; it must be a local backend, so without one (or with a
  // remote one named) the first local backend is the hub.
  hubMachine() {
    const local = this.enabledBackends().filter((rt) => !this.backendIsRemote(rt));
    return (local.find((rt) => rt.config.name === this.config.hub) || local[0])?.config.name || null;
  }
  // Where playtests go: config.json's "playtestMachine" if it names an
  // enabled machine, connected or not (a copy never falls back to the hub);
  // without one, the hub. Edits stay on the hub.
  playtestMachine() {
    const rt = this.backends.get(this.config.playtestMachine);
    return rt && rt.config.enabled !== false ? rt.config.name : this.hubMachine();
  }
  // Rojo runs on the hub only, so only its Studios can sync.
  rojoMachines() { const hub = this.hubMachine(); return hub ? [hub] : []; }
  backendIsRemote(rt) { return rt.config.remote === true || /(^|[\\/])ssh(\.exe)?$/i.test(String(rt.config.command || "")); }
  // Whether this backend's machine reaches the relay at its own
  // 127.0.0.1:<transfer.port>: an `ssh -N -R` beside its MCP connection
  // forwards that port back to this PC (lib/relay-forward.js), and ssh has
  // said the forward is up. "relayForward": true on a backend says the port is
  // forwarded some other way; false turns the forward off.
  relayForwarded(rt) {
    if (rt.config.relayForward === true) return true;
    return rt.relayForward?.state() === "up";
  }
  // Start (or, after its ssh settings changed, restart) a remote backend's
  // relay forward; stop it for one that no longer wants it.
  ensureRelayForward(rt) {
    const port = this.config.transfer.port;
    const args = rt.config.args || [];
    const wanted = rt.config.enabled !== false && this.backendIsRemote(rt) && rt.config.relayForward !== true && rt.config.relayForward !== false
      && !rt.config.transferUrl && /(^|[\\/])ssh(\.exe)?$/i.test(String(rt.config.command || "")) && args.length >= 2;
    const key = wanted ? JSON.stringify([rt.config.command, args, port]) : null;
    if (rt.relayForward && rt.relayForwardKey === key) return;
    rt.relayForward?.stop();
    rt.relayForward = null;
    rt.relayForwardKey = key;
    if (!wanted) return;
    rt.relayForward = createRelayForward({
      name: rt.config.name, command: rt.config.command, args, port,
      env: { ...process.env, ...(rt.config.env || {}) },
      log: (message) => this.log({ type: "transfer", backend: rt.config.name, message }),
    });
    rt.relayForward.start();
  }
  // The URLs a Studio on this backend's machine may reach the relay at, best
  // first. A remote machine prefers the forwarded 127.0.0.1 address, so one
  // allow-list entry (127.0.0.1:<port>) serves a place on every machine; the
  // tailnet name stays as the fallback, for places that allow only it.
  relayUrlsFor(rt) {
    if (rt.config.transferUrl) return [rt.config.transferUrl];
    if (!this.backendIsRemote(rt)) return [this.transferLocalUrl()];
    return [...new Set([this.relayForwarded(rt) ? this.transferLocalUrl() : null, this.transferPublicUrl].filter(Boolean))];
  }
  // The URL a Studio on this backend's machine uses to reach the relay.
  transferUrlFor(rt) {
    return this.relayUrlsFor(rt)[0] || null;
  }

  // Publish the relay port to the tailnet so remote machines' Studios can reach
  // it, and learn this machine's tailnet address for the scripts.
  async initTransferNetwork() {
    const port = this.config.transfer.port;
    if (!this.transferPublicUrl) {
      // tailscale serve only answers for the node's MagicDNS name, not its
      // raw 100.x address, so prefer the DNS name and fall back to the IP.
      let host = null;
      const status = await tailscale(["status", "--json"]);
      if (!status.error) {
        try { host = String(JSON.parse(status.stdout)?.Self?.DNSName || "").replace(/\.$/, "") || null; } catch {}
      }
      if (!host) {
        const ip = await tailscale(["ip", "-4"]);
        host = ip.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || null;
      }
      if (host) this.transferPublicUrl = `http://${host}:${port}`;
      else this.log({ type: "transfer", message: "no tailscale address available; remote machines need transfer.publicUrl or a per-backend transferUrl in config.json" });
    }
    if (this.config.transfer.tailscale === false) return;
    const result = await tailscale(["serve", "--bg", `--http=${port}`, `http://127.0.0.1:${port}`]);
    this.transferTailscale = result.error ? `failed: ${(result.stderr || errorText(result.error)).trim()}` : "published";
    this.log({ type: "transfer", message: result.error ? `tailscale serve failed: ${result.stderr || errorText(result.error)}` : `tailscale serve published relay port ${port} (tailnet only)` });
  }
  unpublishTransferNetwork() {
    if (this.transferTailscale !== "published") return;
    try { execFileSync(tailscaleBinary(), ["serve", `--http=${this.config.transfer.port}`, "off"], { windowsHide: true, timeout: 10000, stdio: "ignore" }); } catch {}
  }

  transferSummary() {
    return {
      localUrl: this.transferLocalUrl(),
      publicUrl: this.transferPublicUrl,
      tailscale: this.transferTailscale,
      ttlHours: TRANSFER_TTL_MS / 3600000,
      pending: this.transfers.list().map(({ key, bytes, name, source, createdAt, expiresAt }) => ({ key, bytes, name, source, createdAt, expiresAt })),
      machines: this.enabledBackends().map((rt) => ({ name: rt.config.name, remote: this.backendIsRemote(rt), transferUrl: this.transferUrlFor(rt), relayUrls: this.relayUrlsFor(rt), ...(rt.relayForward ? { forward: rt.relayForward.summary() } : {}) })),
    };
  }

  // Run one of the transfer scripts in a Studio through its own execute_luau
  // and parse the small JSON report it returns. The serialized payload itself
  // travels Studio -> gateway -> Studio over HTTP and never enters a result.
  // url: the relay address to use; by default the one this Studio's last
  // check reached it at, else its machine's best.
  async runTransferLuau(targetStudioId, template, values, { quiet = false, url = null } = {}) {
    const target = this.parseTargetStudioId(targetStudioId);
    if (target.problem) return { error: target.problem };
    const known = this.studioRelay.get(target.fullId)?.url;
    const baseUrl = url || (known && this.relayUrlsFor(target.rt).includes(known) ? known : this.transferUrlFor(target.rt));
    if (!baseUrl) return { error: `Machine '${target.machine}' is remote but the gateway has no address it can reach the relay at. Set transfer.publicUrl (or transferUrl on that backend) in config.json, or make sure Tailscale is running on this PC.` };
    return this.runLuauReport(target, template, { BASE_URL: luauString(baseUrl), TOKEN: luauString(this.config.transfer.token), REQUIRE_CLASS: luauString(""), ...values }, "TRANSFER_ERROR:", "Edit", { quiet });
  }

  // Run a gateway Luau template in a Studio (Edit mode unless told otherwise)
  // and parse the JSON report it returns. A line starting with errorPrefix is
  // a script-level failure and comes back as { error }.
  // quiet: no activity-log line (for background polls).
  async runLuauReport(target, template, values, errorPrefix, datamodel = "Edit", { timeoutMs, quiet = false } = {}) {
    const code = fillLuau(template, values);
    const args = { target_studio_id: target.fullId, datamodel_type: datamodel, code };
    const result = quiet ? await this.callDirect("execute_luau", args, { timeoutMs }) : await this.callUnified("execute_luau", args, { timeoutMs });
    const text = textOf(result);
    if (result.isError) return { error: `execute_luau on '${target.fullId}' failed: ${text}` };
    const errorAt = text.indexOf(errorPrefix);
    if (errorAt >= 0) return { error: `${target.fullId}: ${text.slice(errorAt + errorPrefix.length).trim()}` };
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return { error: `Unexpected execute_luau output from '${target.fullId}': ${text.slice(0, 500)}` };
    try { return { report: JSON.parse(text.slice(start, end + 1)), target: target.fullId }; }
    catch { return { error: `Could not parse the report from '${target.fullId}': ${text.slice(0, 500)}` }; }
  }

  // The relay check flips HttpEnabled and back, which leaves an undo step.
  // sweep: the background check of one Studio, which leaves its machine's
  // entry alone and writes no activity line.
  // A machine with several relay addresses (relayUrlsFor) is tried at each in
  // turn until one works, but only past a block that another address could
  // get around (the allow list, or no answer). The answer kept is the first
  // that works; failing that, the best address's, unless nothing answered
  // there and a later address got a reason a person can fix.
  async transferCheck(targetStudioId, { sweep = false } = {}) {
    const target = this.parseTargetStudioId(targetStudioId);
    const urls = target.problem ? [null] : this.relayUrlsFor(target.rt);
    const checks = [];
    for (const url of urls.length ? urls : [null]) {
      const outcome = await this.keepingUndoBaseline(targetStudioId, () => this.runTransferLuau(targetStudioId, LUAU_CHECK, {}, { quiet: sweep, url }));
      if (outcome.error) return { target: targetStudioId, ok: false, error: outcome.error };
      const check = { target: targetStudioId, ...outcome.report };
      checks.push(check);
      if (check.mode === "http" || !check.serializationService) break;
      const cause = this.relayCause(check)?.cause;
      if (cause !== "allowlist" && cause !== "unreachable") break;
    }
    const check = checks.find((c) => c.mode === "http")
      || (this.relayCause(checks[0])?.cause === "unreachable" && checks.find((c) => this.relayCause(c)?.cause !== "unreachable"))
      || checks[0];
    if (checks.length > 1) check.triedUrls = checks.map((c) => c.gatewayUrl);
    this.recordRelayCheck(check, { machine: !sweep });
    return check;
  }

  // Every preflight - an agent's copy or paste, or a background check -
  // updates its Studio's entry and (unless it was a sweep) its machine's. A
  // check that could not run says nothing about the relay, so it leaves the
  // last answer in place.
  recordRelayCheck(check, { machine: updateMachine = true } = {}) {
    if (check.error || !check.serializationService || !check.mode) return;
    const machine = String(check.target).split(":")[0];
    const described = this.describeCheck(check);
    const previousStudio = this.studioRelay.get(check.target) || {};
    if (previousStudio.mode && previousStudio.mode !== check.mode) this.log({ type: "transfer", backend: machine, message: `relay from ${check.target} (${check.place || "?"}): ${previousStudio.mode} -> ${check.mode}` });
    this.studioRelay.set(check.target, { ...previousStudio, mode: check.mode, reason: described.modeReason, cause: described.cause || null, fix: described.fix || null, url: check.mode === "http" ? check.gatewayUrl || null : null, placeId: check.placeId ?? null, checkedAt: Date.now() });
    if (!updateMachine) return;
    const previous = this.relayChecks.get(machine) || {};
    const entry = { ...previous, mode: check.mode, reason: described.modeReason, target: check.target, checkedAt: Date.now() };
    if (previous.mode && previous.mode !== entry.mode) this.log({ type: "transfer", backend: machine, message: `relay from ${machine}: ${previous.mode} -> ${entry.mode}` });
    this.relayChecks.set(machine, entry);
  }

  // Each Studio's own check. Whether HTTP reaches the relay is a per-place
  // setting (the Assistant HTTP allow list, Network), so one Studio's answer
  // says little about the next. A Studio is checked once when first seen with
  // a place; one that falls back is re-checked every RELAY_FRESH_MS so a fix is
  // noticed, and one that works is left alone (each check leaves an undo
  // step), until a preflight or a Re-check asks again.
  async checkStudioRelay(fullId, { force = false, placeId = null } = {}) {
    const entry = this.studioRelay.get(fullId) || {};
    if (entry.checking) return entry.checking.then(() => this.studioRelay.get(fullId));
    const now = Date.now();
    const samePlace = !placeId || !entry.placeId || Number(entry.placeId) === Number(placeId);
    if (!force && samePlace && entry.mode === "http") return entry;
    if (!force && samePlace && entry.checkedAt && now - entry.checkedAt < RELAY_FRESH_MS) return entry;
    if (!force && entry.attemptAt && now - entry.attemptAt < RELAY_RETRY_MS) return entry;
    entry.attemptAt = now;
    entry.checking = this.transferCheck(fullId, { sweep: !force })
      .catch(() => null)
      .finally(() => { const current = this.studioRelay.get(fullId); if (current) delete current.checking; });
    this.studioRelay.set(fullId, entry);
    await entry.checking;
    return this.studioRelay.get(fullId);
  }

  // Background: check each listed Studio that has a place and is free, one at
  // a time per machine. Test copies are skipped (they come and go, and are
  // busy playtesting); a preflight there still records its answer.
  sweepStudioRelays(studios) {
    this.relaySweeps ||= new Set();
    const byMachine = new Map();
    for (const studio of studios) {
      const fullId = studio.target_studio_id;
      if (!studio.place || studio.state !== "ok" || this.health.blocked(fullId) || this.busy(fullId) || this.testCopies?.testCopyOf(fullId)) continue;
      if (!byMachine.has(studio.machine)) byMachine.set(studio.machine, []);
      byMachine.get(studio.machine).push(studio);
    }
    for (const [machine, list] of byMachine) {
      if (this.relaySweeps.has(machine)) continue;
      // Not while its relay forward is still coming up, or every Studio there
      // would settle on the fallback address.
      if (this.backends.get(machine)?.relayForward?.state() === "starting") continue;
      this.relaySweeps.add(machine);
      void (async () => {
        for (const studio of list) await this.checkStudioRelay(studio.target_studio_id, { placeId: studio.place.placeId }).catch(() => {});
      })().finally(() => this.relaySweeps.delete(machine));
    }
  }

  studioRelaySummary(fullId) {
    const entry = this.studioRelay.get(fullId);
    if (!entry?.mode) return entry?.checking ? { mode: null, checking: true } : null;
    return { mode: entry.mode, reason: entry.reason, ...(entry.url ? { url: entry.url } : {}), ...(entry.mode === "inline" ? { cause: entry.cause, fix: entry.fix } : {}), checkedAt: new Date(entry.checkedAt).toISOString(), checking: Boolean(entry.checking) };
  }

  // Check one machine in the background, through a Studio that has a place
  // open (a bare window cannot run Luau). force skips the freshness wait.
  async checkRelayFor(machine, studios, { force = false } = {}) {
    const entry = this.relayChecks.get(machine) || {};
    if (entry.checking) return entry.checking.then(() => this.relayChecks.get(machine));
    const now = Date.now();
    if (!force && entry.checkedAt && now - entry.checkedAt < RELAY_FRESH_MS) return entry;
    if (!force && entry.attemptAt && now - entry.attemptAt < RELAY_RETRY_MS) return entry;
    const candidate = studios.find((studio) => studio.machine === machine && studio.place)
      || studios.find((studio) => studio.machine === machine && !/not open/i.test(studio.placeProblem || ""));
    if (!candidate) return entry;
    entry.attemptAt = now;
    entry.checking = this.transferCheck(candidate.target_studio_id)
      .catch(() => null)
      .finally(() => { const current = this.relayChecks.get(machine); if (current) delete current.checking; });
    this.relayChecks.set(machine, entry);
    await entry.checking;
    return this.relayChecks.get(machine);
  }

  // The machine's latest check, plus which of its Studios fall back (blocked).
  relaySummary(machine) {
    const entry = this.relayChecks.get(machine);
    const blocked = [...this.studioRelay].filter(([fullId, studio]) => fullId.startsWith(`${machine}:`) && studio.mode === "inline").map(([fullId]) => fullId);
    if (!entry?.mode) return { mode: null, checking: Boolean(entry?.checking), blocked };
    return { mode: entry.mode, reason: entry.reason, target: entry.target, checkedAt: new Date(entry.checkedAt).toISOString(), checking: Boolean(entry.checking), blocked };
  }

  // Only a missing SerializationService (or a failed probe) blocks a transfer.
  // HttpService problems just switch that Studio to the inline mode; the
  // check report says why so the agent (and user) can see it.
  checkProblems(check) {
    if (check.error) return check.error;
    if (!check.serializationService) return `${check.target}: SerializationService is not available in this Studio (update Roblox Studio).`;
    return null;
  }
  // Why a Studio falls back to inline, as a cause and the fix a person can
  // make; null when HTTP works.
  relayCause(check) {
    if (check.mode === "http") return null;
    const where = "Assistant Settings > MCP Permissions > Connect to the internet";
    if (check.networkCapability === false) return { cause: "network", fix: `Turn on Network for this place under ${where}.` };
    const denied = String(check.gatewayError || "").match(/domain\s+(\S+)\s+is not in the Assistant HTTP allow ?list/i);
    if (denied) return { cause: "allowlist", domain: denied[1], fix: `Add ${denied[1]} to this place's HTTP domain allow list under ${where}.` };
    if (!check.httpEnabled && !check.canToggleHttp) return { cause: "http-off", fix: "Turn on Game Settings > Security > Allow HTTP Requests for this place." };
    const remote = this.backends.get(String(check.target || "").split(":")[0]);
    return { cause: "unreachable", fix: `This Studio could not reach the relay at ${check.gatewayUrl || "the gateway"}${remote && this.backendIsRemote(remote) ? "; check Tailscale is running on both machines" : ""}.` };
  }
  describeCheck(check) {
    if (check.error || !check.serializationService) return check;
    const cause = this.relayCause(check);
    const reasons = [];
    if (check.networkCapability === false) reasons.push("execute_luau in this Studio has no Network capability (HttpService cannot be used at all)");
    else {
      if (!check.httpEnabled && !check.canToggleHttp) reasons.push("HttpService is disabled for the place and could not be enabled from the plugin context (Game Settings > Security > Allow HTTP Requests)");
      if (check.gatewayReachable !== true) reasons.push(`this Studio could not reach the gateway relay at ${check.gatewayUrl}: ${check.gatewayError || `HTTP ${check.gatewayStatus}`}`);
    }
    return {
      ...check,
      ...(cause ? { cause: cause.cause, fix: cause.fix } : {}),
      modeReason: check.mode === "http"
        ? "HttpService works here: bytes go Studio <-> gateway relay over HTTP."
        : `Inline mode: ${reasons.join("; ") || "HttpService unusable"}. Bytes ride base64-chunked inside execute_luau (slower, still never in agent context).`,
    };
  }

  async inlineCopy(target, paths, label, requireClass = "") {
    const key = crypto.randomBytes(8).toString("hex");
    const begin = await this.runTransferLuau(target, LUAU_INLINE_COPY_BEGIN, { KEY: luauString(key), PATHS: luauStringList(paths), CHUNK: String(INLINE_COPY_CHUNK), REQUIRE_CLASS: luauString(requireClass) });
    if (begin.error) return begin;
    const pieces = [];
    for (let index = 1; index <= begin.report.chunks; index++) {
      const part = await this.runTransferLuau(target, LUAU_INLINE_COPY_CHUNK, { KEY: luauString(key), INDEX: String(index), LAST: index === begin.report.chunks ? "true" : "false" });
      if (part.error) return part;
      pieces.push(part.report.chunk);
    }
    const encoded = pieces.join("");
    if (encoded.length !== begin.report.encodedLength) return { error: `${target}: inline copy received ${encoded.length} base64 characters but Studio staged ${begin.report.encodedLength}.` };
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length !== begin.report.bytes) return { error: `${target}: inline copy decoded ${bytes.length} bytes but Studio serialized ${begin.report.bytes}.` };
    const meta = this.transfers.put(bytes, { key, name: label, source: `${begin.report.place || ""}` });
    return { report: { status: "uploaded", key: meta.key, bytes: meta.bytes, count: begin.report.count, instances: begin.report.instances, shortNames: begin.report.shortNames, expiresAt: meta.expiresAt, chunks: begin.report.chunks } };
  }

  async inlinePaste(target, key, parentPath) {
    const found = this.transfers.get(key);
    if (!found) return { error: `No pending copy with key '${key}'.` };
    const encoded = found.bytes.toString("base64");
    const chunks = Math.max(1, Math.ceil(encoded.length / INLINE_PASTE_CHUNK));
    for (let index = 1; index <= chunks; index++) {
      const data = encoded.slice((index - 1) * INLINE_PASTE_CHUNK, index * INLINE_PASTE_CHUNK);
      const part = await this.runTransferLuau(target, LUAU_INLINE_PASTE_CHUNK, { KEY: luauString(key), INDEX: String(index), DATA: luauString(data) });
      if (part.error) return part;
    }
    const end = await this.runTransferLuau(target, LUAU_INLINE_PASTE_END, { KEY: luauString(key), PARENT_PATH: luauString(parentPath), CHUNKS: String(chunks), EXPECTED_BYTES: String(found.bytes.length) });
    if (end.error) return end;
    return { report: { ...end.report, chunks } };
  }

  // copy_instance: serialize instances in the source Studio and park them on
  // the relay. Returns the key (plus names/bytes) - never the payload.
  async toolCopyInstance(args = {}) {
    const json = (value, isError = false) => textResult(JSON.stringify(value), isError);
    const source = String(args.target_studio_id || "").trim();
    if (!source) return textResult("copy_instance requires target_studio_id (the SOURCE Studio, machine-prefixed, from list_roblox_studios).", true);
    const paths = Array.isArray(args.instance_paths) ? args.instance_paths.map((p) => String(p).trim()).filter(Boolean) : [];
    if (!paths.length && args.check_only !== true) return textResult("copy_instance requires instance_paths, e.g. [\"game.Workspace.House\"] (full DataModel paths of creatable instances; services cannot be copied). Pass check_only: true to only run the HttpService/SerializationService preflight.", true);
    const check = await this.transferCheck(source);
    const problem = this.checkProblems(check);
    if (problem) return json({ ok: false, stage: "preflight", error: problem }, true);
    if (args.check_only === true) return json({ ok: true, stage: "preflight", mode: check.mode, check: this.describeCheck(check) });
    const label = String(args.label || paths.join(", ")).slice(0, 200);
    // Copying out edits nothing, but the HttpEnabled flip leaves an undo step.
    const up = await this.keepingUndoBaseline(source, () => check.mode === "http"
      ? this.runTransferLuau(source, LUAU_UPLOAD, { PATHS: luauStringList(paths), LABEL: luauString(label) })
      : this.inlineCopy(source, paths, label));
    if (up.error) return json({ ok: false, stage: "copy", mode: check.mode, error: up.error }, true);
    this.log({ type: "transfer", targetStudioId: source, message: `copied ${up.report.count} instance(s), ${up.report.bytes} bytes, key ${up.report.key} (${check.mode})` });
    return json({ ok: true, stage: "copied", mode: check.mode, key: up.report.key, count: up.report.count, bytes: up.report.bytes, expiresAt: up.report.expiresAt });
  }

  // paste_instance: fetch a parked copy into the destination Studio, parent it,
  // and (by default) delete it from the relay.
  async toolPasteInstance(args = {}) {
    const json = (value, isError = false) => textResult(JSON.stringify(value), isError);
    const pending = this.transfers.list();
    if (args.discard === true) {
      const key = String(args.key || "").trim();
      if (!TRANSFER_KEY.test(key)) return textResult("discard: true requires the key of the copy to delete (paste_instance with check_only: true lists the pending keys).", true);
      return json({ ok: true, stage: "discarded", key, deleted: this.transfers.delete(key) });
    }
    const destination = String(args.target_studio_id || "").trim();
    if (!destination) return textResult("paste_instance requires target_studio_id (the DESTINATION Studio, machine-prefixed, from list_roblox_studios).", true);
    let key = String(args.key || "").trim();
    if (args.check_only !== true) {
      if (!key) {
        if (!pending.length) return textResult("Nothing to paste: no pending copies on the gateway. Run copy_instance on the source Studio first.", true);
        key = pending[pending.length - 1].key;
      }
      if (!TRANSFER_KEY.test(key) || !this.transfers.get(key)) return json({ ok: false, error: `No pending copy with key '${key}' (already pasted, expired, or never copied).`, pending: pending.map(({ key, name, bytes, createdAt }) => ({ key, name, bytes, createdAt })) }, true);
    }
    const check = await this.transferCheck(destination);
    const problem = this.checkProblems(check);
    if (problem) return json({ ok: false, stage: "preflight", error: problem }, true);
    if (args.check_only === true) return json({ ok: true, stage: "preflight", mode: check.mode, check: this.describeCheck(check), pending: pending.map(({ key, name, bytes, createdAt }) => ({ key, name, bytes, createdAt })) });
    const parentPath = args.destination_parent || "game.Workspace";
    const keep = args.keep === true;
    const down = await this.pasteParked(destination, key, check, { parentPath, keep });
    if (down.error) return json({ ok: false, stage: "paste", mode: check.mode, key, error: down.error, note: `The copy is still parked under key '${key}'; fix the destination problem and paste again, or discard it.` }, true);
    this.log({ type: "transfer", targetStudioId: destination, message: `pasted key ${key} into ${down.report.parent} (${check.mode})` });
    return json({ ok: true, stage: "pasted", mode: check.mode, key, count: down.report.count, bytes: down.report.bytes, parent: down.report.parent, instances: down.report.instances, deletedFromGateway: down.report.deletedFromGateway, kept: down.report.kept });
  }

  // The destination half of a paste, shared by paste_instance and
  // insert_instance: bring parked bytes (by key) into a Studio whose preflight
  // already ran, deserialize them under parentPath, and delete the parked copy
  // unless keep.
  async pasteParked(destination, key, check, { parentPath = "game.Workspace", keep = false } = {}) {
    if (check.mode === "http") return this.runTransferLuau(destination, LUAU_DOWNLOAD, { KEY: luauString(key), PARENT_PATH: luauString(parentPath), KEEP: keep ? "true" : "false" });
    const down = await this.inlinePaste(destination, key, parentPath);
    if (!down.error) { down.report.kept = keep; down.report.deletedFromGateway = keep ? false : this.transfers.delete(key); }
    return down;
  }

  // Where insert_instance may read model files from, and how big they may be.
  // config.json's optional "insertInstance": { "roots": [...], "maxBytes": n }
  // overrides the defaults.
  insertInstanceLimits() {
    const custom = this.config.insertInstance || {};
    const roots = Array.isArray(custom.roots) && custom.roots.length ? custom.roots : DEFAULT_INSERT_ROOTS;
    const maxBytes = Number(custom.maxBytes) > 0 ? Math.min(Number(custom.maxBytes), INSERT_MAX_BYTES) : INSERT_MAX_BYTES;
    return { roots: roots.map((root) => String(root)), maxBytes };
  }

  // Check a model file path for insert_instance and read it. Returns
  // { file, bytes } or { error }.
  readInsertFile(rawPath, { read = true } = {}) {
    const given = String(rawPath || "").trim();
    if (!given) return { error: "insert_instance requires file_path: the absolute path of a .rbxm or .rbxmx file on the hub." };
    if (!path.isAbsolute(given)) return { error: `file_path must be an absolute path on the hub, e.g. C:/Users/you/Documents/GitHub/Project/out/model.rbxmx (got '${given}').` };
    if (given.split(/[\\/]+/).includes("..")) return { error: `file_path must not contain '..' segments (got '${given}').` };
    const ext = path.extname(given).toLowerCase();
    if (ext !== ".rbxm" && ext !== ".rbxmx") return { error: `insert_instance loads only .rbxm (binary) or .rbxmx (XML) model files, not '${ext || "no extension"}'.` };
    const { roots, maxBytes } = this.insertInstanceLimits();
    let real;
    try { real = fs.realpathSync.native(given); }
    catch { return { error: `No file at '${given}' on the hub.` }; }
    const fold = (value) => process.platform === "win32" ? value.toLowerCase() : value;
    const inside = roots.some((root) => {
      let base;
      try { base = fs.realpathSync.native(root); } catch { return false; }
      const relative = path.relative(fold(base), fold(real));
      return relative === "" ? false : !relative.startsWith("..") && !path.isAbsolute(relative);
    });
    if (!inside) return { error: `'${given}' is outside the folders insert_instance may read: ${roots.join(", ")}. Move the file under one of them, or add its folder to "insertInstance.roots" in the gateway's config.json.` };
    let stat;
    try { stat = fs.statSync(real); } catch { return { error: `No file at '${given}' on the hub.` }; }
    if (!stat.isFile()) return { error: `'${given}' is not a file.` };
    if (stat.size === 0) return { error: `'${given}' is empty.` };
    if (stat.size > maxBytes) return { error: `'${given}' is ${stat.size} bytes, over insert_instance's ${maxBytes}-byte cap.` };
    if (!read) return { file: real, size: stat.size };
    let bytes;
    try { bytes = fs.readFileSync(real); } catch (e) { return { error: `Could not read '${given}': ${errorText(e)}` }; }
    const head = bytes.subarray(0, 64).toString("latin1").replace(/^\uFEFF|^\xEF\xBB\xBF/, "").trimStart();
    if (!head.startsWith("<roblox")) return { error: `'${given}' is not a Roblox model file (it doesn't start with <roblox).` };
    return { file: real, bytes };
  }

  // insert_instance: load a model file from the hub's disk into any Studio.
  // The file is parked on the relay like a copy_instance copy, pasted through
  // the same path as paste_instance, and always deleted from the relay after.
  async toolInsertInstance(args = {}) {
    const json = (value, isError = false) => textResult(JSON.stringify(value), isError);
    const destination = String(args.target_studio_id || "").trim();
    if (!destination) return textResult("insert_instance requires target_studio_id (the DESTINATION Studio, machine-prefixed, from list_roblox_studios).", true);
    const checkOnly = args.check_only === true;
    const read = this.readInsertFile(args.file_path, { read: !checkOnly });
    if (read.error) return json({ ok: false, stage: "file", error: read.error }, true);
    const check = await this.transferCheck(destination);
    const problem = this.checkProblems(check);
    if (problem) return json({ ok: false, stage: "preflight", error: problem }, true);
    if (checkOnly) return json({ ok: true, stage: "preflight", mode: check.mode, file: read.file, bytes: read.size, check: this.describeCheck(check) });
    const parentPath = args.destination_parent || "game.Workspace";
    const meta = this.transfers.put(read.bytes, { name: path.basename(read.file), source: `file:${read.file}` });
    let down;
    try { down = await this.pasteParked(destination, meta.key, check, { parentPath, keep: false }); }
    catch (e) { down = { error: errorText(e) }; }
    finally { this.transfers.delete(meta.key); }
    if (down.error) return json({ ok: false, stage: "insert", mode: check.mode, file: read.file, error: down.error }, true);
    this.log({ type: "transfer", targetStudioId: destination, message: `inserted ${path.basename(read.file)} (${read.bytes.length} bytes) into ${down.report.parent} (${check.mode})` });
    return json({ ok: true, stage: "inserted", mode: check.mode, file: read.file, count: down.report.count, bytes: down.report.bytes, parent: down.report.parent, instances: down.report.instances });
  }

  label(rt) { return rt.config.label || rt.config.name; }
  enabledBackends() { return [...this.backends.values()].filter((rt) => rt.config.enabled !== false); }
  machinesSummary() {
    const hub = this.hubMachine();
    return this.enabledBackends().map((rt) => `'${rt.config.name}' = ${this.label(rt)} [${rt.state}${rt.config.name === hub ? ", hub" : ""}]`).join(", ");
  }

  log(entry) {
    const item = { timestamp: now(), ...entry };
    this.activity.push(item);
    this.activityCount = (this.activityCount || 0) + 1;
    if (this.activity.length > RING_SIZE) this.activity.splice(0, this.activity.length - RING_SIZE);
    fs.appendFile(LOG_PATH, JSON.stringify(item) + "\n", () => {});
  }

  addRuntime(config) {
    const cachePath = path.join(CACHE_DIR, `${config.name}.tools.json`);
    let tools = [];
    try { tools = JSON.parse(fs.readFileSync(cachePath, "utf8")); } catch {}
    const rt = {
      config, cachePath, tools, client: null, transport: null,
      state: config.enabled === false ? "disabled" : "down",
      pid: null, connectedAt: null, lastError: null, reconnectTimer: null, backoff: 1000, generation: 0, connecting: null,
      inFlight: 0,
    };
    this.backends.set(config.name, rt);
    if (config.enabled !== false) this.connect(rt);
    return rt;
  }

  async connect(rt) {
    if (rt.config.enabled === false) return false;
    if (rt.state === "connected") return true;
    if (rt.connecting) return rt.connecting;
    if (rt.reconnectTimer) { clearTimeout(rt.reconnectTimer); rt.reconnectTimer = null; }
    const generation = ++rt.generation;
    rt.state = "connecting";
    rt.connecting = (async () => {
      try {
        const client = new Client({ name: `roblox-agent-gateway-${rt.config.name}`, version: "1.1.0" });
        this.ensureRelayForward(rt);
        // A local StudioMCP.exe named by its Roblox/Versions/version-<hash> folder
        // is swapped for the current Studio's (lib/studio-mcp-path.js), so a
        // Studio update never leaves the machine on the old MCP server.
        let command = rt.config.command;
        if (!this.backendIsRemote(rt) && process.platform === "win32") {
          const current = await currentStudioMcp(command).catch(() => ({ command, changed: false }));
          if (current.changed) {
            command = current.command;
            this.log({ type: "backend", backend: rt.config.name, message: `running the current Studio's MCP server ${command} (config.json names ${current.from}, an older Studio version)` });
          }
        }
        if (generation !== rt.generation) return false;
        const transport = new StdioClientTransport({
          command,
          args: rt.config.args || [],
          // Windows OpenSSH requires more than the SDK's intentionally reduced
          // default environment (notably for its Windows runtime/config lookup).
          env: { ...process.env, ...(rt.config.env || {}) },
          stderr: "pipe",
        });
        const stderr = transport.stderr;
        if (stderr) {
          stderr.setEncoding("utf8");
          stderr.on("data", (chunk) => {
            for (const line of String(chunk).split(/\r?\n/).filter(Boolean)) this.log({ type: "stderr", backend: rt.config.name, message: line });
          });
        }
        transport.onerror = (e) => this.markDown(rt, e, generation);
        transport.onclose = () => this.markDown(rt, new Error("Backend process/transport closed"), generation);
        await client.connect(transport, { timeout: 30000 });
        if (generation !== rt.generation || rt.config.enabled === false) { await client.close().catch(() => {}); return false; }
        rt.client = client;
        rt.transport = transport;
        rt.pid = transport.pid ?? transport._process?.pid ?? null;
        rt.tools = await listToolsLenient(client, 30000);
        // Studio MCP proxies have taken studio_id per call since Aug 2026. An
        // older build with a mutable set_active_studio pointer cannot be routed
        // reliably with several Studios open; say so once instead of guessing.
        if (rt.tools.some((tool) => tool.name === "set_active_studio")) {
          this.log({ type: "backend", backend: rt.config.name, message: "WARNING: this Studio MCP build uses a legacy set_active_studio pointer, which the gateway no longer drives. Update Roblox Studio on this machine." });
        }
        fs.writeFileSync(rt.cachePath, JSON.stringify(rt.tools, null, 2) + "\n");
        // Only report "connected" once the tool catalog is in: status readers
        // and the cache file otherwise race the tools/list round trip.
        rt.state = "connected";
        rt.connectedAt = Date.now();
        rt.lastError = null;
        rt.backoff = 1000;
        this.log({ type: "backend", backend: rt.config.name, message: `connected (${rt.tools.length} tools)` });
        return true;
      } catch (e) {
        this.markDown(rt, e, generation);
        return false;
      } finally {
        rt.connecting = null;
      }
    })();
    return rt.connecting;
  }

  markDown(rt, error, generation = rt.generation) {
    if (generation !== rt.generation || rt.config.enabled === false) return;
    const wasDown = rt.state === "down";
    rt.client = null; rt.transport = null; rt.pid = null; rt.connectedAt = null;
    rt.state = "down";
    rt.lastError = errorText(error);
    if (!wasDown) this.log({ type: "backend", backend: rt.config.name, message: `${rt.state}: ${rt.lastError}` });
    if (!rt.reconnectTimer) {
      const delay = rt.backoff;
      rt.backoff = Math.min(rt.backoff * 2, 60000);
      rt.reconnectTimer = setTimeout(() => { rt.reconnectTimer = null; this.connect(rt); }, delay);
    }
  }

  async stop(rt, disabled = false) {
    ++rt.generation;
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer);
    rt.reconnectTimer = null;
    const client = rt.client;
    rt.client = null; rt.transport = null; rt.pid = null; rt.connectedAt = null; rt.connecting = null;
    rt.state = disabled ? "disabled" : "down";
    // A restart keeps the relay forward (its own ssh); turning the machine
    // off, removing it or shutting down ends it.
    if (disabled) { rt.relayForward?.stop(); rt.relayForward = null; rt.relayForwardKey = null; }
    if (client) await client.close().catch(() => {});
  }

  // Every restart says why: gateway_status shows the latest as lastRestart.
  async restart(name, { reason = "requested", triggeringCall = null } = {}) {
    const rt = this.backends.get(name);
    if (!rt) throw new Error(`Unknown backend: ${name}`);
    if (rt.config.enabled === false) throw new Error(`Backend ${name} is disabled`);
    rt.lastRestart = { at: now(), reason, triggeringCall };
    rt.restarts = (rt.restarts || 0) + 1;
    this.log({ type: "backend", backend: name, message: `restarting: ${reason}`, ...(triggeringCall ? { triggeringCall } : {}) });
    await this.stop(rt);
    rt.backoff = 1000;
    return this.connect(rt);
  }

  // Does the backend process itself still answer? An MCP ping never reaches
  // a Studio. A JSON-RPC error back (a server without ping) is an answer too.
  async backendAnswers(rt) {
    if (rt.state !== "connected" || !rt.client) return false;
    try { await rt.client.ping({ timeout: PING_TIMEOUT }); return true; }
    catch (e) { return isServerError(e); }
  }

  // After a Studio call timed out: restart the backend only if the backend
  // itself is what stopped answering. One stuck Studio is quarantined instead.
  async checkBackendAfterTimeout(rt, target, tool) {
    if (rt.checkingBackend) return;
    rt.checkingBackend = true;
    try {
      if (await this.backendAnswers(rt)) return;
      if (rt.state !== "connected") return; // already down and reconnecting
      await this.restart(rt.config.name, {
        reason: `backend did not answer a ping within ${PING_TIMEOUT / 1000}s after '${tool}' on ${target.fullId} timed out`,
        triggeringCall: { tool, targetStudioId: target.fullId },
      }).catch(() => {});
    } finally {
      rt.checkingBackend = false;
    }
  }

  // When every Studio on a machine is quarantined, the machine's MCP server
  // (or its link to Studio) may be what is wedged: restart it, at most once
  // per allStuckRestartCooldownMs.
  async restartIfAllStuck(fullId) {
    const target = this.parseTargetStudioId(fullId);
    if (target.problem) return;
    const rt = target.rt;
    const ids = [...(this.listed.get(target.machine)?.keys() || [])];
    if (!ids.length || !ids.every((id) => this.health.blocked(id))) return;
    if (rt.lastAllStuckRestartAt && Date.now() - rt.lastAllStuckRestartAt < this.health.settings.allStuckRestartCooldownMs) return;
    rt.lastAllStuckRestartAt = Date.now();
    await this.restart(rt.config.name, {
      reason: `every Studio on this machine (${ids.length}) stopped responding`,
      triggeringCall: { tool: this.health.state(fullId).lastTool || null, targetStudioId: fullId },
    });
  }

  async renameBackend(oldName, newName) {
    const rt = this.backends.get(oldName);
    if (!rt) throw new Error(`Unknown backend: ${oldName}`);
    if (!safeName(newName)) throw new Error("Name must use only letters, numbers, or hyphens (no underscores)." );
    if (newName === oldName) return rt;
    if (this.backends.has(newName)) throw new Error(`Backend name '${newName}' already exists.`);
    if (rt.inFlight > 0) throw new Error(`Backend '${oldName}' has active tool calls. Wait for them to finish before renaming it.`);

    const oldCachePath = rt.cachePath;
    const newCachePath = path.join(CACHE_DIR, `${newName}.tools.json`);
    if (fs.existsSync(newCachePath)) throw new Error(`Cannot rename because cached data for '${newName}' already exists.`);
    await this.stop(rt);
    if (fs.existsSync(oldCachePath)) {
      fs.renameSync(oldCachePath, newCachePath);
    }

    const renamedBackends = new Map();
    for (const [name, runtime] of this.backends) renamedBackends.set(name === oldName ? newName : name, runtime);
    this.backends = renamedBackends;
    rt.config.name = newName;
    rt.cachePath = newCachePath;

    this.config.disabledTools = this.config.disabledTools.map((entry) =>
      entry.startsWith(`${oldName}:`) ? `${newName}:${entry.slice(oldName.length + 1)}` : entry
    );
    for (const entry of this.activity) if (entry.backend === oldName) entry.backend = newName;
    this.save();
    this.log({ type: "backend", backend: newName, message: `renamed from ${oldName}` });
    return rt;
  }

  async callOnBackend(rt, tool, args, timeout = CALL_TIMEOUT, retryTransport = true) {
    if (rt.state !== "connected") await this.connect(rt).catch(() => {});
    if (!rt.client) throw new Error(rt.lastError || "backend is unavailable");
    rt.inFlight++;
    const generation = rt.generation;
    try {
      try {
        return await rt.client.callTool({ name: tool, arguments: args || {} }, undefined, { timeout, maxTotalTimeout: timeout });
      } catch (first) {
        if (!retryTransport || isServerError(first)) throw first;
        if (rt.generation !== generation) await this.connect(rt);
        else await this.restart(rt.config.name, { reason: `'${tool}' failed: ${errorText(first)}`, triggeringCall: { tool } });
        if (!rt.client) throw first;
        return await rt.client.callTool({ name: tool, arguments: args || {} }, undefined, { timeout, maxTotalTimeout: timeout });
      }
    } finally {
      rt.inFlight--;
    }
  }

  parseStudios(result) {
    try {
      const data = JSON.parse(textOf(result));
      if (Array.isArray(data?.studios)) return data.studios;
      if (Array.isArray(data)) return data;
    } catch {}
    return null;
  }

  // Record what one machine's MCP server listed. A Studio that is no longer
  // open takes its cached place and its health record with it.
  noteListed(machine, parsed) {
    const previous = this.listed.get(machine) || new Map();
    const current = new Map();
    for (const s of parsed) {
      const fullId = `${machine}:${s.id}`;
      current.set(fullId, { firstSeenAt: previous.get(fullId)?.firstSeenAt ?? Date.now(), name: s.name ?? null });
    }
    for (const fullId of previous.keys()) if (!current.has(fullId)) this.forgetStudio(fullId);
    for (const fullId of [...this.places.keys()]) if (fullId.startsWith(`${machine}:`) && !current.has(fullId)) this.places.delete(fullId);
    this.listed.set(machine, current);
  }

  forgetStudio(fullId) {
    this.places.delete(fullId);
    this.health.forget(fullId);
    // A Studio that left its machine's list ends its playtest turn.
    this.playtests?.studioGone(fullId);
    const machine = fullId.slice(0, fullId.indexOf(":"));
    this.listed.get(machine)?.delete(fullId);
  }

  busy(fullId) { return this.targetBusy.get(fullId) || 0; }
  markBusy(fullId, delta) {
    const count = this.busy(fullId) + delta;
    if (count > 0) this.targetBusy.set(fullId, count); else this.targetBusy.delete(fullId);
  }

  // A machine's Studio processes (pid, window title, launch place, uptime),
  // cached for PROCESS_FRESH_MS. Read-only and never through a Studio.
  studioProcesses(machine) {
    const entry = this.processCache.get(machine) || {};
    if (entry.loading) return entry.loading;
    if (entry.at && Date.now() - entry.at < PROCESS_FRESH_MS) return Promise.resolve(entry.list);
    const lister = this.processListerFor(machine);
    if (!lister) return Promise.resolve(null);
    entry.loading = lister()
      .then((list) => { entry.list = list; entry.error = null; return list; })
      .catch((e) => { entry.list = null; entry.error = errorText(e); return null; })
      .finally(() => { entry.at = Date.now(); entry.loading = null; });
    this.processCache.set(machine, entry);
    return entry.loading;
  }

  processListerFor(machine) {
    if (PROCESS_FIXTURE) return () => this.fixtureHost(machine).listStudioProcesses();
    const rt = this.backends.get(machine);
    if (!rt || rt.config.enabled === false) return null;
    const host = createPlaceHost(rt.config, { remote: this.backendIsRemote(rt) });
    return host.problem ? null : () => host.listStudioProcesses();
  }

  // Merge every machine's open Studios into one list. Each entry is addressed
  // by a machine-prefixed target_studio_id that agents pass on every call.
  // Nothing here can wait on a Studio for long: place reads are short, run in
  // parallel, and skip quarantined Studios, so one stuck window costs the
  // listing at most one probe timeout, once.
  // Just which Studios are open, for the test-copy sweep: no place reads and no
  // process lists, which listStudios starts for every stale window. A machine
  // that cannot be listed is left out, so nothing on it looks closed.
  // listedMachines (a Set), when given, gets the machines whose list came back.
  async listStudioIds({ listedMachines = null } = {}) {
    const studios = [];
    await Promise.all(this.enabledBackends().map(async (rt) => {
      const machine = rt.config.name;
      try {
        const result = await this.callOnBackend(rt, "list_roblox_studios", {}, STUDIO_TIMEOUT);
        const parsed = result.isError ? null : this.parseStudios(result);
        if (!parsed) return;
        listedMachines?.add(machine);
        this.noteListed(machine, parsed);
        for (const s of parsed) studios.push({ target_studio_id: `${machine}:${s.id}`, machine });
      } catch {}
    }));
    return studios;
  }

  async listStudios() {
    const studios = [];
    const problems = [];
    await Promise.all(this.enabledBackends().map(async (rt) => {
      const machine = rt.config.name;
      try {
        const result = await this.callOnBackend(rt, "list_roblox_studios", {}, STUDIO_TIMEOUT);
        if (result.isError) { problems.push(`${machine}: ${textOf(result)}`); return; }
        const parsed = this.parseStudios(result);
        if (!parsed) { problems.push(`${machine}: could not parse studio list`); return; }
        this.noteListed(machine, parsed);
        for (const s of parsed) {
          const id = String(s.id);
          // A proxy occasionally lists a window before it has a title.
          const listedName = typeof s.name === "string" && s.name.trim() && s.name.trim() !== id ? s.name.trim() : null;
          studios.push({ target_studio_id: `${machine}:${id}`, name: listedName, listedName, machine });
        }
      } catch (e) {
        problems.push(`${machine}: ${errorText(e)}`);
      }
    }));
    // Refresh stale entries in the background. A Studio nobody has asked yet
    // is worth a short wait, so the first listing already carries its place
    // (or its unresponsive state) instead of making the reader come back.
    const firstReads = [];
    for (const studio of studios) {
      const fullId = studio.target_studio_id;
      const entry = this.places.get(fullId);
      // A quarantined Studio is re-checked by the health monitor, and one busy
      // with a call would not answer a probe now anyway.
      if (this.health.blocked(fullId) || this.busy(fullId) || entry?.probing) continue;
      if (entry && Date.now() - (entry.probedAt || entry.checkedAt || 0) <= PLACE_FRESH_MS) continue;
      const target = this.parseTargetStudioId(fullId);
      if (target.problem) continue;
      const probe = this.probePlace(target).catch(() => {});
      if (!entry) firstReads.push(probe);
    }
    // A Studio with no title and no place known yet may need naming from its
    // machine's processes; start that read alongside the place reads.
    // An unpublished place is only "Game" to its DataModel; its file names it.
    const unnamed = (studio) => !studio.listedName && !this.places.get(studio.target_studio_id)?.info && !this.places.get(studio.target_studio_id)?.lastGood && !this.places.get(studio.target_studio_id)?.reportedName;
    const unpublished = (studio) => Boolean(this.places.get(studio.target_studio_id)?.unpublished);
    const needProcesses = new Set(studios.filter((s) => unnamed(s) || unpublished(s)).map((s) => s.machine));
    for (const machine of needProcesses) {
      const load = this.studioProcesses(machine);
      if (!this.processCache.get(machine)?.list) firstReads.push(load);
    }
    if (firstReads.length) await Promise.race([Promise.allSettled(firstReads), sleepMs(this.health.settings.probeTimeoutMs + 1000)]);

    const identities = new Map();
    const fileNames = new Map();
    for (const machine of needProcesses) {
      const processes = this.processCache.get(machine)?.list;
      if (!processes) continue;
      const onMachine = studios.filter((s) => s.machine === machine).map((s) => ({ ...this.identityOf(s.target_studio_id, s.listedName), unpublished: unpublished(s) }));
      for (const [fullId, identity] of identifyStudios(onMachine, processes)) identities.set(fullId, identity);
      for (const [fullId, name] of nameUnpublishedStudios(onMachine, processes)) fileNames.set(fullId, name);
    }

    for (const studio of studios) {
      const fullId = studio.target_studio_id;
      const entry = this.places.get(fullId);
      const health = this.health.state(fullId);
      const unresponsive = health.state !== "ok";
      studio.state = health.state;
      if (unresponsive) {
        Object.assign(studio, { since: health.since, lastError: health.lastError, quarantined: health.quarantined, ...(health.quarantinedUntil ? { quarantinedUntil: health.quarantinedUntil } : {}) });
        // The last place it reported, marked stale: it may have changed since.
        const stale = entry?.info || entry?.lastGood?.info || null;
        studio.place = stale;
        if (stale) { studio.placeStale = true; studio.placeCheckedAt = new Date(entry.info ? entry.checkedAt : entry.lastGood.checkedAt).toISOString(); }
      } else {
        Object.assign(studio, this.placeSummary(fullId));
      }
      studio.agentPlay = !this.playRefusal(fullId);
      const firstSeenAt = this.listed.get(studio.machine)?.get(fullId)?.firstSeenAt;
      studio.listedSince = firstSeenAt ? new Date(firstSeenAt).toISOString() : null;
      const identity = identities.get(fullId);
      if (identity) studio.identity = identity;
      // The place read from the DataModel is a better name than a bare id;
      // failing that, whatever is known without asking the Studio.
      if (fileNames.has(fullId)) studio.name = fileNames.get(fullId);
      studio.name ||=studio.place?.name || entry?.reportedName
        || describeUnknownStudio({ unresponsive, identity, listedForSeconds: firstSeenAt ? (Date.now() - firstSeenAt) / 1000 : null });
      delete studio.listedName;
      const relay = this.studioRelaySummary(fullId);
      if (relay) studio.relay = relay;
    }
    // Forget the relay answers of Studios that are gone (from machines that
    // listed fine, so a machine that failed to list keeps its answers).
    const listedIds = new Set(studios.map((s) => s.target_studio_id));
    const failed = new Set(problems.map((p) => String(p).split(/[\s:]/)[0]));
    for (const fullId of this.studioRelay.keys()) {
      if (!listedIds.has(fullId) && !failed.has(fullId.split(":")[0]) && !this.studioRelay.get(fullId).checking) this.studioRelay.delete(fullId);
    }
    // Keep each machine's and each Studio's relay check current, in the
    // background, so the dashboard can flag the Studios whose copies would
    // fall back to inline, and why.
    for (const rt of this.enabledBackends()) void this.checkRelayFor(rt.config.name, studios).catch(() => {});
    this.sweepStudioRelays(studios);
    const hub = this.hubMachine();
    const machines = this.enabledBackends().map((rt) => ({ name: rt.config.name, label: this.label(rt), state: rt.state, autoPick: this.autoPick(rt.config.name), ...(rt.config.name === hub ? { hub: true } : {}) }));
    return { machines, studios, problems };
  }

  // What is known about a listed Studio without asking it, for matching it to
  // its machine's processes (lib/studio-identity.js): its place, file and the
  // names its window title may start with.
  identityOf(fullId, listedName) {
    const entry = this.places.get(fullId);
    const place = entry?.info || entry?.lastGood?.info || null;
    const fromName = placeFromListedName(listedName);
    const titleName = listedName && !fromName.file ? listedName.replace(/\s*\(placeId:\s*\d+\)\s*$/i, "") : null;
    return { target_studio_id: fullId, placeId: place?.placeId || fromName.placeId, file: fromName.file, names: [place?.name, entry?.reportedName, titleName] };
  }

  // A machine's Studios as its MCP server lists them right now (and noted).
  async listedOn(rt) {
    const result = await this.callOnBackend(rt, "list_roblox_studios", {}, STUDIO_TIMEOUT);
    if (result.isError) throw new Error(textOf(result));
    const parsed = this.parseStudios(result);
    if (!parsed) throw new Error(`could not parse the studio list from '${rt.config.name}'`);
    this.noteListed(rt.config.name, parsed);
    return parsed;
  }


  // A machine's OS-level access (lib/place-hosts.js), for open_place and for
  // fetching video captures.
  machineHostFor(machine) {
    const rt = this.backends.get(machine);
    if (!rt || rt.config.enabled === false) return { problem: `Machine '${machine}' is not enabled in the gateway. Machines: ${this.enabledBackends().map((b) => `'${b.config.name}'`).join(", ") || "none"}.` };
    const host = createPlaceHost(rt.config, { remote: this.backendIsRemote(rt) });
    if (host.problem) return { problem: host.problem };
    return { host, label: this.label(rt) };
  }

  // The OS process behind a listed Studio, for screenshotting its window: the
  // file open_place / open_test_copy opened it with, else the one process
  // its place, file or window title points to. { pid } or { problem }.
  async studioProcess(fullId) {
    const target = this.parseTargetStudioId(fullId);
    if (target.problem) return { problem: target.problem };
    const reach = this.machineHostFor(target.machine);
    if (reach.problem) return { problem: reach.problem };
    let procs;
    try { procs = await reach.host.listStudioProcesses(); }
    catch (e) { return { problem: `could not list the Studios on '${target.machine}': ${e.message}` }; }
    const base = (file) => String(file || "").split(/[\\/]/).pop().toLowerCase();
    const opened = this.launcher.openedAs?.(target.fullId);
    let matches = opened?.place?.file ? procs.filter((p) => p.file && base(p.file) === base(opened.place.file)) : [];
    if (!matches.length) {
      const identity = this.identityOf(target.fullId, this.listed.get(target.machine)?.get(target.fullId)?.name);
      const lower = (text) => String(text || "").toLowerCase();
      const names = identity.names.filter(Boolean).map(lower);
      matches = procs.filter((p) => (identity.placeId && p.placeId === identity.placeId)
        || (identity.file && p.file && base(p.file) === lower(identity.file))
        || (p.title && names.some((name) => lower(p.title).startsWith(`${name} - `))));
    }
    if (matches.length === 1) return { pid: matches[0].pid };
    return { problem: matches.length ? `${matches.length} Studio processes on '${target.machine}' match it` : `no Studio process on '${target.machine}' matches it` };
  }

  // open_place's way into a machine. A backend opts out with "openPlace": false.
  placeHostFor(machine) {
    const rt = this.backends.get(machine);
    if (rt?.config.enabled !== false && rt?.config.openPlace === false) return { problem: `Opening places is turned off for machine '${machine}' (${this.label(rt)}). Ask the user to open it.` };
    const reach = this.machineHostFor(machine);
    if (reach.problem && rt && rt.config.enabled !== false) return { problem: `Cannot open places on '${machine}': ${reach.problem}` };
    return reach;
  }


  // Tests: a machine whose Studio processes are the fixture file's. Tests
  // never reach a real Studio process this way.
  fixtureHost(machine) {
    const read = () => JSON.parse(fs.readFileSync(PROCESS_FIXTURE, "utf8"));
    return {
      async listStudioProcesses() { const fixture = read(); return Array.isArray(fixture[machine]) ? fixture[machine] : []; },
    };
  }

  // The listed Studio on one machine that has this place open, or null. A
  // published place is matched by the placeId in its name or its probed
  // place; a file by its file name. skip(target_studio_id) leaves windows
  // out (open_place: ones close_studio ended that are still listed).
  async findOpenStudio(machine, spec, { skip = () => false } = {}) {
    const rt = this.backends.get(machine);
    if (!rt) return null;
    const parsed = await this.listedOn(rt);
    const entries = parsed.map((s) => ({ target_studio_id: `${machine}:${s.id}`, name: String(s.name ?? s.id) })).filter((e) => !skip(e.target_studio_id));
    if (spec.file) {
      const wanted = spec.file.split(/[\\/]/).pop().toLowerCase();
      return entries.find((e) => e.name.toLowerCase() === wanted) || null;
    }
    const named = (e) => Number(/\(placeId:\s*(\d+)\)/.exec(e.name)?.[1]);
    const probed = (e) => this.places.get(e.target_studio_id)?.info?.placeId;
    const hit = entries.find((e) => named(e) === spec.placeId || probed(e) === spec.placeId);
    if (hit) return hit;
    // Windows a name does not identify are asked which place they hold.
    const unknown = entries.filter((e) => !named(e) && !this.places.get(e.target_studio_id)?.info);
    await Promise.all(unknown.map((e) => {
      const target = this.parseTargetStudioId(e.target_studio_id);
      const entry = this.places.get(e.target_studio_id);
      if (target.problem || this.health.blocked(e.target_studio_id) || (entry && Date.now() - (entry.probedAt || entry.checkedAt || 0) < PLACE_FRESH_MS)) return null;
      return this.probePlace(target).catch(() => null);
    }));
    return entries.find((e) => probed(e) === spec.placeId) || null;
  }

  // What an agent needs to pick a target. The machine is already the prefix
  // of target_studio_id, and the place's DataModel name and cache time are
  // bookkeeping; the dashboard's /api/studios still gets all of it.
  async toolListStudios(args = {}) {
    const payload = await this.listStudios();
    if (!payload.problems.length) delete payload.problems;
    payload.studios = payload.studios.map(({ target_studio_id, name, state, agentPlay, place, placeStale, placeProblem, since, lastError, quarantinedUntil, identity, listedSince }) => ({
      target_studio_id,
      name,
      state,
      agentPlay,
      ...(agentPlay ? {} : { agentPlayNote: `Play is turned off for agents here (${this.playRefusal(target_studio_id).setting}): wait_for_playtest and start_stop_play are refused at once. Tools that work in Edit mode still work. Pick a Studio with agentPlay: true to playtest.` }),
      // A test copy is its agent's own, whatever its machine's autoPick.
      ...(this.testCopies?.testCopyOf(target_studio_id) ? { testCopy: true, testCopyNote: "A test copy (open_test_copy): a private copy of the game for the agent that opened it. Playtest here without asking; close it with close_studio when done." }
        : this.autoPick(target_studio_id.slice(0, target_studio_id.indexOf(":"))) ? {} : { autoPick: false, autoPickNote: "Kept out of automatic picks (its machine has \"autoPick\": false): wait_for_playtest never picks it. Do not playtest here unless the user asked you to." }),
      place: place ? { placeId: place.placeId, universeId: place.universeId, creatorType: place.creatorType, creatorId: place.creatorId, ...(placeStale ? { stale: true } : {}) } : null,
      ...(placeProblem ? { placeProblem } : {}),
      ...(state !== "ok" ? {
        since, lastError,
        ...(quarantinedUntil ? { quarantinedUntil } : {}),
        listedSince,
        note: "Connected but not answering (loading, a modal dialog, or a busy main thread). Calls to it fail fast until it answers again; it rejoins by itself. Pick another Studio or ask the user to check this window.",
      } : {}),
      ...(identity ? { identity } : {}),
    }));
    // Each kind of note is said once, not on every Studio it applies to.
    const notes = {};
    for (const studio of payload.studios) {
      for (const [field, key] of [["agentPlayNote", "agentPlay: false"], ["autoPickNote", "autoPick: false"], ["testCopyNote", "testCopy: true"]]) {
        if (studio[field] == null) continue;
        notes[key] ??= studio[field];
        delete studio[field];
      }
    }
    if (args.compact === true) {
      const studios = payload.studios.map((s) => [s.target_studio_id, s.name, s.place?.placeId ?? null,
        [s.state !== "ok" && s.state, s.agentPlay === false && "noPlay", s.autoPick === false && "noAutoPick", s.testCopy && "testCopy"].filter(Boolean).join(",")]);
      const machines = (payload.machines || []).map((m) => `${m.name}:${m.state}${m.hub ? ",hub" : ""}${m.autoPick === false ? ",noAutoPick" : ""}`);
      return textResult(JSON.stringify({ machines, columns: ["target_studio_id", "name", "placeId", "flags"], studios, ...(payload.problems ? { problems: payload.problems } : {}) }));
    }
    if (Object.keys(notes).length) payload.notes = notes;
    return textResult(JSON.stringify(payload));
  }

  // get_console_output with errors_only / since / tail. errors_only and since
  // read each running datamodel's LogService, which keeps each line's type
  // and time; tail alone trims Studio's own output.
  async toolConsoleCompact(args) {
    const target = this.parseTargetStudioId(args?.target_studio_id);
    if (target.problem) return textResult(`get_console_output needs a target_studio_id. ${target.problem}`, true);
    const tail = Number(args.tail) > 0 ? Math.floor(Number(args.tail)) : null;
    let since = 0;
    if (args.since != null && String(args.since).trim()) {
      const raw = String(args.since).trim();
      since = /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : Date.parse(raw) / 1000;
      if (!Number.isFinite(since)) return textResult(`since must be an ISO time or Unix seconds, not '${raw}'.`, true);
    }
    if (args.errors_only !== true && !since) {
      const { errors_only: _e, warnings: _w, since: _s, tail: _t, ...rest } = args;
      const full = await this.callUnified("get_console_output", rest);
      if (full.isError || !tail) return full;
      return textResult(textOf(full).split(/\r?\n/).slice(-tail).join("\n"));
    }
    const state = await this.studioState(target.fullId);
    const datamodels = state?.available?.length ? state.available : ["Edit"];
    const types = args.errors_only === true ? (args.warnings === true ? "warnings" : "errors") : "all";
    const lines = [];
    for (const datamodel of datamodels) {
      const read = await this.callDirect("execute_luau", { target_studio_id: target.fullId, datamodel_type: datamodel, code: logLuau({ types, since, limit: tail || 200 }) });
      if (read.isError) { lines.push({ t: 0, text: `[${datamodel}] could not read its log: ${textOf(read).slice(0, 200)}` }); continue; }
      try { for (const e of JSON.parse(textOf(read))) lines.push({ t: e.t, text: `[${datamodel} ${e.k} ${new Date(e.t * 1000).toISOString().slice(11, 19)}] ${e.m}` }); } catch {}
    }
    lines.sort((a, b) => a.t - b.t);
    // Back in Edit mode, the Play datamodels and their logs are gone, but
    // Studio's own console still has their lines, untyped: pick out errors.
    if (args.errors_only === true && !since && datamodels.length === 1 && datamodels[0] === "Edit") {
      const { errors_only: _e, warnings: _w, since: _s, tail: _t, ...rest } = args;
      const full = await this.callUnified("get_console_output", rest);
      if (!full.isError) {
        const pattern = args.warnings === true ? CONSOLE_PROBLEM_OR_WARNING : CONSOLE_PROBLEM;
        for (const line of textOf(full).split(/\r?\n/)) if (pattern.test(line)) lines.push({ t: Infinity, text: `[Console] ${line}` });
      }
    }
    const shown = lines.slice(-(tail || 200)).map((l) => l.text);
    return textResult(shown.length ? shown.join("\n") : `No ${types === "all" ? "output" : types} in ${datamodels.join(", ")}${since ? ` since ${new Date(since * 1000).toISOString()}` : ""}.`);
  }

  parseTargetStudioId(rawValue) {
    const fullId = String(rawValue ?? "").trim();
    const colon = fullId.indexOf(":");
    if (colon <= 0 || !fullId.slice(colon + 1)) {
      return { problem: `Invalid target_studio_id '${fullId || "(missing)"}'. Call list_roblox_studios and use the full machine-prefixed id, for example 'win:<id>'.` };
    }
    const machine = fullId.slice(0, colon);
    const studioId = fullId.slice(colon + 1);
    const rt = this.backends.get(machine);
    if (!rt || rt.config.enabled === false) return { problem: `Machine '${machine}' from target_studio_id '${fullId}' is not enabled in the gateway.` };
    return { fullId: `${machine}:${studioId}`, machine, studioId, rt };
  }

  // Studio proxies take the studio per call as studio_id. Agents only ever see
  // target_studio_id, so the gateway fills studio_id in from it here.
  withStudioId(rt, name, args, studioId) {
    const tool = rt.tools.find((t) => t.name === name);
    return tool?.inputSchema?.properties?.studio_id ? { ...args, studio_id: studioId } : args;
  }

  // Every Studio-bound call goes through here. A quarantined Studio is not
  // called at all; a call that times out marks its Studio unresponsive and
  // never restarts the machine's backend unless the backend itself is dead.
  async callOnTarget(rt, target, name, args, { timeoutMs } = {}) {
    if (this.health.blocked(target.fullId)) {
      return name === "get_studio_state" ? this.unresponsiveState(target) : textResult(this.health.message(target.fullId), true);
    }
    const callTimeoutMs = this.health.settings.callTimeoutMs;
    // get_studio_state is answered in milliseconds by a live Studio, so a
    // short wait is enough to say "connected but not responding".
    const timeout = timeoutMs ?? (LONG_RUNNING_TOOLS.has(name) ? CALL_TIMEOUT
      : MODE_TRANSITION_TOOLS.has(name) ? TRANSITION_TIMEOUT
      : name === "get_studio_state" ? this.health.settings.probeTimeoutMs
      : callTimeoutMs);
    this.markBusy(target.fullId, 1);
    const generation = rt.generation;
    let result;
    try {
      try {
        result = await this.callOnBackend(rt, name, args, timeout, false);
      } catch (e) {
        if (isTimeout(e) || isServerError(e)) throw e;
        // Transport failure (the backend process or its pipe died): reconnect
        // it once and retry the call. If something else already restarted it
        // under this call, join that instead of restarting it again.
        if (rt.generation !== generation) await this.connect(rt);
        else await this.restart(rt.config.name, { reason: `transport failure during '${name}' on ${target.fullId}: ${errorText(e)}`, triggeringCall: { tool: name, targetStudioId: target.fullId } });
        result = await this.callOnBackend(rt, name, args, timeout, false);
      }
    } catch (e) {
      this.markBusy(target.fullId, -1);
      // The backend answered with an error: it is alive, and so is the call path.
      if (!isTimeout(e)) throw e;
      // The SDK has cancelled the request downstream. It is never repeated:
      // it may be expensive or mutating, and may still have run in Studio.
      // A timeout while another call to the same Studio is running says the
      // Studio is busy, not stuck; that other call will tell.
      if (!MODE_TRANSITION_TOOLS.has(name) && !this.busy(target.fullId)) {
        this.health.timedOut(target.fullId, { error: errorText(e), tool: name, severe: timeout >= callTimeoutMs });
      }
      // Only a backend that no longer answers a ping is restarted.
      void this.checkBackendAfterTimeout(rt, target, name);
      if (MODE_TRANSITION_TOOLS.has(name)) {
        return textResult(`'${name}' did not respond within ${Math.round(TRANSITION_TIMEOUT / 60000)} minutes, but the transition may still be completing in Studio. The backend was left running. Poll get_studio_state on '${target.fullId}' until the datamodel you need appears; do NOT re-send '${name}'.`, true);
      }
      if (name === "get_studio_state") return this.unresponsiveState(target);
      const marked = this.health.blocked(target.fullId) ? " It is now quarantined: further calls to it fail fast until it answers again."
        : this.health.unresponsive(target.fullId) ? " It is now marked unresponsive and is being re-checked." : "";
      throw new Error(`Tool '${name}' got no answer from ${target.fullId} within ${Math.round(timeout / 1000)}s; the request was cancelled and not repeated (it may still have run in Studio).${marked} The machine's backend was not restarted, and other Studios on it are unaffected.`);
    }
    this.markBusy(target.fullId, -1);
    // Any answer, even an error, means the Studio is responding.
    this.health.succeeded(target.fullId);
    return result;
  }

  // get_studio_state for a Studio that does not answer: what the gateway
  // knows without it, instead of a timeout.
  unresponsiveState(target) {
    const health = this.health.state(target.fullId);
    const listedAt = this.listed.get(target.machine)?.get(target.fullId);
    const connection = listedAt
      ? `connected (listed by machine '${target.machine}''s Studio MCP server since ${new Date(listedAt.firstSeenAt).toISOString()})`
      : `not listed by machine '${target.machine}''s Studio MCP server at the last check (call list_roblox_studios)`;
    const since = health.since ? ` since ${health.since}` : "";
    const until = health.quarantinedUntil ? ` Calls to it fail fast; the gateway re-checks it at ${health.quarantinedUntil} and it rejoins by itself as soon as it answers.` : " The gateway is re-checking it.";
    return textResult(`- Current Studio Mode: Unknown (not responding)\n- Available DataModels: none\nStudio ${target.fullId} is ${connection} but not responding${since}: likely loading, a modal dialog, or a busy main thread. Last error: ${health.lastError || "timed out"}.${until} Pick another Studio or ask the user to check that window.`, true);
  }

  // The health monitor's cheap background re-check of an unresponsive Studio.
  async recheckTarget(fullId, timeoutMs) {
    const target = this.parseTargetStudioId(fullId);
    if (target.problem) { this.health.forget(fullId); return "skipped"; }
    const rt = target.rt;
    if (rt.state !== "connected" || !rt.client || this.busy(fullId)) return "skipped";
    // Still open? The machine's MCP server answers this without the Studio.
    try {
      const listed = this.parseStudios(await this.callOnBackend(rt, "list_roblox_studios", {}, STUDIO_TIMEOUT, false));
      if (listed) {
        this.noteListed(target.machine, listed);
        if (!listed.some((s) => String(s.id) === target.studioId)) return "skipped"; // forgotten by noteListed
      }
    } catch {
      return "skipped";
    }
    const tool = rt.tools.some((t) => t.name === "get_studio_state") ? "get_studio_state" : "execute_luau";
    const args = tool === "get_studio_state" ? {} : { datamodel_type: "Edit", code: "return 1" };
    try {
      await this.callOnBackend(rt, tool, this.withStudioId(rt, tool, args, target.studioId), timeoutMs, false);
      return "ok";
    } catch (e) {
      if (isServerError(e)) return "ok";
      if (!isTimeout(e)) return "skipped";
      void this.checkBackendAfterTimeout(rt, target, `${tool} (re-check)`);
      return { result: "timeout", error: `did not answer a ${tool} re-check within ${Math.round(timeoutMs / 1000)}s` };
    }
  }

  // After start_stop_play succeeds, Studio needs a while to bring the play
  // (or edit) datamodel up. Poll get_studio_state until it is actually usable
  // so agents get one clean "ready" result instead of a window of
  // "Target is not reachable" errors to spam through.
  async waitForPlayTransition(rt, target, isStart) {
    if (!rt.tools.some((tool) => tool.name === "get_studio_state")) return null;
    const stateArgs = this.withStudioId(rt, "get_studio_state", {}, target.studioId);
    const deadline = Date.now() + 100000;
    let lastText = "";
    // A Studio coming in or out of play is slow on purpose: the gateway's own
    // probes leave it alone, and a slow answer here is not held against it.
    this.markBusy(target.fullId, 1);
    try {
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 4000));
        try {
          const state = await this.callOnBackend(rt, "get_studio_state", stateArgs, STUDIO_TIMEOUT, false);
          this.health.succeeded(target.fullId);
          lastText = textOf(state);
          if (!state.isError && lastText) {
            const hasPlay = /server|client/i.test(lastText);
            const hasEdit = /edit/i.test(lastText);
            if (isStart && hasPlay) return `Play mode is READY - get_studio_state reports: ${lastText.slice(0, 300)}`;
            if (!isStart && hasEdit && !hasPlay) return `Edit mode is READY - get_studio_state reports: ${lastText.slice(0, 300)}`;
          }
        } catch {}
      }
    } finally {
      this.markBusy(target.fullId, -1);
    }
    return `Note: the transition is still settling after ~100s${lastText ? ` (latest get_studio_state: ${lastText.slice(0, 200)})` : ""}. Poll get_studio_state until the datamodel you need is available before running other tools; do NOT re-send start_stop_play.`;
  }

  // A missing datamodel is either a transition in progress, where waiting is
  // right, or a Studio settled in the other mode (someone is playtesting, or
  // nobody is), where waiting never ends. Ask the Studio which before advising.
  async datamodelHint(rt, target, requested, errorMessage) {
    const transition = "TRANSIENT: Studio is mid play-mode transition. WAIT and poll get_studio_state on this target until the datamodel you need (Edit/Server/Client) is listed, instead of re-sending commands. Never re-send start_stop_play while a transition is in progress - it makes the window longer.";
    if (/Start play hasn't finished yet/i.test(errorMessage)) return transition;
    let state = null;
    if (rt.tools.some((tool) => tool.name === "get_studio_state")) {
      try {
        const reply = await this.callOnBackend(rt, "get_studio_state", this.withStudioId(rt, "get_studio_state", {}, target.studioId), STUDIO_TIMEOUT, false);
        if (!reply.isError) state = parseStudioState(textOf(reply));
      } catch {}
    }
    const settled = state && SETTLED_DATAMODELS[state.mode]?.every((datamodel) => state.available.includes(datamodel));
    if (!settled) return transition;
    const available = state.available.join(", ");
    if (requested && state.available.includes(requested)) {
      return `Studio has settled in ${state.mode} mode and the ${requested} datamodel is available now (datamodels: ${available}). Retry the call.`;
    }
    const missing = requested ? `, so there is no ${requested} datamodel` : "";
    if (state.mode === "Play") {
      return `PLAYTEST RUNNING: Studio is in Play mode (datamodels: ${available})${missing}. This is settled, not a transition - waiting will not change it. Use datamodel_type Server or Client if that fits the task. Otherwise stop the playtest with start_stop_play only if you started it; if the user is playtesting, tell them this needs Edit mode. If you need a playtest of your own, queue for the next one with wait_for_playtest.`;
    }
    return `EDIT MODE: no playtest is running (datamodels: ${available})${missing}. This is settled, not a transition - waiting will not change it. Use datamodel_type Edit, or if the task needs a playtest, queue for one with wait_for_playtest, then start it with start_stop_play once it is your turn.`;
  }

  // For gateway services that poll a Studio (the playtest queue re-reads
  // Studio state every few seconds): the same routing and timeouts as
  // callUnified, without an activity-log line per call.
  async callDirect(name, args, options = {}) {
    const target = this.parseTargetStudioId(args?.target_studio_id);
    if (target.problem) return textResult(target.problem, true);
    const rt = target.rt;
    if (!rt.tools.some((tool) => tool.name === name)) return textResult(`Tool '${name}' is not provided by machine '${target.machine}' (${this.label(rt)}).`, true);
    const { target_studio_id: _ignored, ...rest } = args || {};
    try {
      return await this.callOnTarget(rt, target, name, this.withStudioId(rt, name, rest, target.studioId), options);
    } catch (e) {
      return textResult(`${target.fullId}: ${errorText(e)}`, true);
    }
  }

  // A Studio's mode and datamodels ({ mode, available }), or null if it
  // cannot be read right now.
  async studioState(targetStudioId) {
    const reply = await this.callDirect("get_studio_state", { target_studio_id: targetStudioId });
    return reply.isError ? null : parseStudioState(textOf(reply));
  }

  // Whether a Studio has edits it may not have saved, for close_studio
  // (lib/studio-closer.js): its undo history and whether it is a Team Create
  // session. { report } or { error }.
  async editState(fullId) {
    const target = this.parseTargetStudioId(fullId);
    if (target.problem) return { error: target.problem };
    return this.runLuauReport(target, LUAU_EDIT_STATE, {}, "EDIT_STATE_ERROR:", "Edit", { timeoutMs: this.health.settings.probeTimeoutMs, quiet: true });
  }

  // close_studio tells edits from the noise every window collects (Studio's
  // load-time changes, the gateway's housekeeping) by the window's last undo
  // step when it opened (lib/studio-closer.js). Taken once a window the
  // gateway launched first connects, reading until two reads agree: the
  // first execute_luau in a fresh window records Studio's pending load-time
  // changes as an undo step of its own. open_place answers after it.
  captureUndoBaseline(fullId) {
    this.undoBaselines ||= new Map();
    if (this.undoBaselines.has(fullId)) return this.undoBaselines.get(fullId);
    const capture = (async () => {
      let step = undoStep(await this.editState(fullId));
      for (let i = 0; i < 3 && step !== null; i++) {
        const again = undoStep(await this.editState(fullId));
        if (again === step) break;
        step = again;
      }
      if (step !== null) this.launcher.setUndoBaseline(fullId, step);
      else this.log({ type: "close-studio", targetStudioId: fullId, message: "could not read the window's undo history when it opened; close_studio will ask before closing it" });
    })().catch(() => {}).finally(() => this.undoBaselines.delete(fullId));
    this.undoBaselines.set(fullId, capture);
    return capture;
  }

  // Runs the gateway's own housekeeping in a Studio (work that edits
  // nothing but leaves an undo step) and moves the window's undo baseline
  // past it, provided nothing had been edited before. Only windows with a
  // baseline pay the two extra reads.
  async keepingUndoBaseline(fullId, task) {
    const baseline = this.launcher.openedAs(fullId)?.undoBaseline ?? null;
    if (baseline === null) return task();
    const before = undoStep(await this.editState(fullId));
    try {
      return await task();
    } finally {
      if (before === baseline) {
        const after = undoStep(await this.editState(fullId));
        if (after !== null) this.launcher.setUndoBaseline(fullId, after);
      }
    }
  }

  // The agent holding a playtest turn on a Studio ({ state, label, ... }), or null.
  playtestHolder(fullId) {
    return this.playtests.summary()[fullId]?.holder || null;
  }

  // Whether agents may start play on a machine's Studios (see playRefusal).
  agentPlay(machine) {
    return !["start_stop_play", `${machine}:start_stop_play`].some((entry) => this.config.disabledTools.includes(entry));
  }

  // Agents may start play on a Studio unless start_stop_play is turned off for
  // it on the dashboard's Tools page - everywhere, or for its machine. null
  // when they may; otherwise the refusal wait_for_playtest and
  // start_stop_play both answer with, so nobody queues for a turn that could
  // never be used.
  playRefusal(fullId) {
    const machine = String(fullId).slice(0, String(fullId).indexOf(":"));
    if (this.agentPlay(machine)) return null;
    const everywhere = this.config.disabledTools.includes("start_stop_play");
    const entry = everywhere ? "start_stop_play" : `${machine}:start_stop_play`;
    const rt = this.backends.get(machine);
    const where = everywhere ? "on every machine" : `on machine '${machine}'${rt ? ` (${this.label(rt)})` : ""}`;
    return {
      ok: false,
      status: "refused",
      reason: "play_disabled",
      target_studio_id: fullId,
      setting: `start_stop_play ${everywhere ? "for every machine" : `for machine '${machine}'`} on the gateway dashboard's Tools page (config.json disabledTools entry '${entry}')`,
      error: `Play is turned off for agents on '${fullId}': start_stop_play is disabled ${where} in Roblox Agent Gateway, so no agent playtest can start there. This is final - do not queue, wait or retry. ${everywhere ? "Ask the user to turn start_stop_play back on in the gateway dashboard's Tools page." : `Pick another Studio whose agentPlay is true in list_roblox_studios, or ask the user to turn start_stop_play back on for '${machine}' in the gateway dashboard's Tools page.`}`,
    };
  }

  // Whether wait_for_playtest may pick this machine's Studios for an agent
  // that names none. A backend opts out with "autoPick": false (the user's
  // own Studios, say); agents then playtest there only by naming one.
  autoPick(machine) {
    return this.backends.get(machine)?.config.autoPick !== false;
  }

  // Every open Studio, for wait_for_playtest to pick from when an agent names
  // none: its place, or why it may not be picked (excluded).
  async playtestCandidates() {
    const { studios } = await this.listStudios();
    return studios.map((s) => {
      const place = s.place && !s.placeStale ? { placeId: s.place.placeId, universeId: s.place.universeId, name: s.place.name } : null;
      const excluded = !this.autoPick(s.machine) ? `kept out of automatic picks: machine '${s.machine}' has "autoPick": false in the gateway's config.json. Do not playtest here unless the user asked you to.`
        : s.state !== "ok" ? "connected but not answering"
        : !s.agentPlay ? `Play is turned off for agents here (${this.playRefusal(s.target_studio_id)?.setting})`
        : !place ? `its place is not known (${s.placeProblem || "unpublished, or not read yet"})`
        : null;
      return { target_studio_id: s.target_studio_id, name: s.name, place, ...(excluded ? { excluded } : {}) };
    });
  }

  // True once a Studio is no longer open: its machine is gone from the
  // gateway, or no longer lists it. A machine that cannot be asked right now
  // says nothing either way.
  async studioClosed(fullId) {
    const target = this.parseTargetStudioId(fullId);
    if (target.problem) return true;
    if (target.rt.state !== "connected") return false;
    const listed = await this.listedOn(target.rt).catch(() => null);
    return Boolean(listed) && !listed.some((s) => String(s.id) === target.studioId);
  }

  // Studio (seen on the Mac) segfaults now and then when play starts while a
  // place it just opened is still loading: over ~2,300 agent starts, 4% of
  // those within 30 s of the window connecting crashed it, against 0.3% of
  // later ones. So a start on a window younger than playWarmupSeconds
  // (config.json, default 30; 0 turns it off) waits until it is that old.
  // Its age comes from the launch record, or else from when this gateway
  // first listed it; a window already open when the gateway started is old.
  // Returns how long it waited (ms).
  async playWarmup(fullId) {
    const seconds = Number(this.config.playWarmupSeconds ?? 30);
    if (!(seconds > 0)) return 0;
    const opened = this.launcher.openedAs(fullId);
    let since = opened?.launched ? opened.connectedAt : null;
    if (!since) {
      const firstSeenAt = this.listed.get(fullId.slice(0, fullId.indexOf(":")))?.get(fullId)?.firstSeenAt;
      if (firstSeenAt && firstSeenAt - this.startedAt > 60_000) since = firstSeenAt;
    }
    const waitMs = since ? since + seconds * 1000 - Date.now() : 0;
    if (waitMs <= 0) return 0;
    this.log({ type: "playtest", targetStudioId: fullId, message: `holding play start ${Math.round(waitMs / 1000)}s: the window connected ${Math.round((Date.now() - since) / 1000)}s ago` });
    await sleepMs(waitMs);
    return waitMs;
  }

  // options.timeoutMs overrides the per-tool timeout (the gateway's own short
  // probes use it).
  async callUnified(name, args, options = {}) {
    if (name === "start_stop_play" && args?.is_start !== false) {
      const target = this.parseTargetStudioId(args?.target_studio_id);
      const refusal = target.problem ? null : this.playRefusal(target.fullId);
      if (refusal) return { content: [{ type: "text", text: JSON.stringify(refusal) }], structuredContent: refusal, isError: true };
    }
    if (this.config.disabledTools.includes(name)) return textResult(`Tool '${name}' is disabled in Roblox Agent Gateway.`, true);
    try {
      if (name === "list_roblox_studios") return await this.toolListStudios(args || {});
      if (name === "get_console_output" && (args?.errors_only === true || args?.since != null || args?.tail != null)) return await this.toolConsoleCompact(args);
      if (name === "copy_instance") return await this.toolCopyInstance(args);
      if (name === "paste_instance") return await this.toolPasteInstance(args);
      if (name === "insert_instance") return await this.toolInsertInstance(args);
      if (name === "upload_animations") return await this.toolUploadAnimations(args);
      if (this.assets?.toolNames.has(name)) return await this.assets.handleTool(name, args || {});
      if (this.playtests.toolNames.has(name)) return await this.playtests.handleTool(name, args || {});
      if (this.launcher.toolNames.has(name)) {
        const opened = await this.launcher.handleTool(name, args || {});
        // A window that just connected is not handed over before close_studio's
        // undo baseline is taken, so an agent's first edit is never part of it.
        const id = opened.structuredContent?.status === "connected" ? opened.structuredContent.target_studio_id : null;
        if (id && this.undoBaselines?.has(id)) await Promise.race([this.undoBaselines.get(id), sleepMs(15_000)]);
        return opened;
      }
      if (this.machineControl.toolNames.has(name)) return await this.machineControl.handleTool(name, args || {});
      if (this.deviceSimulator.toolNames.has(name)) return await this.deviceSimulator.handleTool(name, args || {});
      if (this.savedImages.toolNames.has(name)) return await this.savedImages.handleTool(name, args || {});
      if (this.rojoTools?.toolNames.has(name)) return await this.rojoTools.handleTool(name, args || {});
      if (this.testCopies?.toolNames.has(name)) return await this.testCopies.handleTool(name, args || {});
      if (this.scriptedPlaytests?.toolNames.has(name)) return await this.scriptedPlaytests.handleTool(name, args || {});
      if (this.closer?.toolNames.has(name) || this.closer?.aliases.has(name)) return await this.closer.handleTool(name, args || {});
      if (this.devices?.toolNames.has(name)) return await this.devices.handleTool(name, args || {});
    } catch (e) {
      return textResult(`Gateway could not run '${name}': ${errorText(e)}`, true);
    }
    const target = this.parseTargetStudioId(args?.target_studio_id);
    if (target.problem) return textResult(`Tool '${name}' needs a target_studio_id. ${target.problem}`, true);
    const rt = target.rt;
    if (!rt.tools.some((tool) => tool.name === name)) return textResult(`Tool '${name}' is not provided by machine '${target.machine}' (${this.label(rt)}). Choose a target_studio_id on a machine that provides it.`, true);
    if (this.config.disabledTools.includes(`${rt.config.name}:${name}`)) {
      return textResult(`Tool '${name}' is disabled on machine '${rt.config.name}' (${this.label(rt)}) in Roblox Agent Gateway. Choose a target on another machine or enable the tool in the gateway dashboard.`, true);
    }
    const { target_studio_id: _ignored, ...rest } = args || {};
    // The playtest queue watches every mode change so the next agent's turn
    // starts as soon as a playtest ends. It never blocks one.
    const isPlayCall = name === "start_stop_play";
    const warmedUpMs = isPlayCall && rest.is_start !== false ? await this.playWarmup(target.fullId) : 0;
    if (isPlayCall) this.playtests.beforePlay(target.fullId, rest.is_start !== false);
    // Stopping play under a running video_capture: stop the recording first
    // and keep its result for the agent's own stop (lib/video-capture.js).
    if (isPlayCall && rest.is_start === false) {
      await this.videoCapture.beforePlayStop(target, () => this.callOnTarget(rt, target, "video_capture", this.withStudioId(rt, "video_capture", { is_start: false, datamodel_type: "Client" }, target.studioId), {})).catch(() => {});
    }
    const isCaptureStop = name === "video_capture" && rest.is_start === false;
    if (isCaptureStop) {
      const kept = this.videoCapture.takeStoppedByPlay(target.fullId);
      if (kept) return kept;
    }
    let playAccepted = false;
    const forwardedArgs = this.withStudioId(rt, name, rest, target.studioId);
    const started = Date.now();
    const callId = this.nextCallId++;
    const activeCall = { id: callId, backend: rt.config.name, targetStudioId: target.fullId, tool: name, startedAt: started };
    this.activeCalls.set(callId, activeCall);
    this.log({ type: "tool-start", ...activeCall });
    try {
      let result = await this.callOnTarget(rt, target, name, forwardedArgs, options);
      if (name === "start_stop_play" && result) {
        // Roblox answers an accepted start asynchronously with the error text
        // "Start play hasn't finished yet" - that is initiation, not failure.
        const asyncStart = result.isError && /Start play hasn't finished yet/i.test(textOf(result));
        playAccepted = !result.isError || asyncStart;
        if (playAccepted) {
          const readiness = await this.waitForPlayTransition(rt, target, forwardedArgs.is_start !== false);
          if (readiness && asyncStart && /READY/.test(readiness)) {
            result = textResult(`start_stop_play accepted; Studio reported the transition as in progress and the gateway waited for it. ${readiness}`);
          } else if (readiness) {
            result.content = [...(result.content || []), { type: "text", text: readiness }];
          }
          if (warmedUpMs) {
            result.content = [...(result.content || []), { type: "text", text: `The gateway held this start for ${Math.round(warmedUpMs / 1000)}s: the window had just connected, and Studio crashes when play starts while a place is still loading. No need to wait yourself.` }];
          }
          if (forwardedArgs.is_start === false && this.testCopies?.testCopyOf(target.fullId)) {
            result.content = [...(result.content || []), { type: "text", text: `This is your test copy. If you are done testing, close it now with close_studio { target_studio_id: '${target.fullId}' }.` }];
          }
        }
      }
      if (name === "video_capture" && result) {
        if (isCaptureStop) result = await this.videoCapture.collect(target, result);
        else if (!result.isError) this.videoCapture.started(target);
      }
      if (result?.isError && TRANSIENT_PLAY_ERRORS.test(textOf(result))) {
        const hint = await this.datamodelHint(rt, target, forwardedArgs.datamodel_type, textOf(result));
        result.content = [...(result.content || []), { type: "text", text: hint }];
      }
      this.log({ type: "tool", backend: rt.config.name, targetStudioId: target.fullId, tool: name, durationMs: Date.now() - started, ok: !result.isError });
      return result;
    } catch (e) {
      const message = `Target '${target.fullId}' on machine '${rt.config.name}' (${this.label(rt)}) could not run '${name}': ${errorText(e)}`;
      this.log({ type: "tool", backend: rt.config.name, targetStudioId: target.fullId, tool: name, durationMs: Date.now() - started, ok: false, error: message });
      return textResult(message, true);
    } finally {
      this.activeCalls.delete(callId);
      if (isPlayCall) this.playtests.afterPlay(target.fullId, rest.is_start !== false, playAccepted);
    }
  }

  tools() {
    const merged = new Map();
    for (const rt of this.enabledBackends()) {
      for (const tool of rt.tools) if (!merged.has(tool.name)) merged.set(tool.name, JSON.parse(JSON.stringify(tool)));
    }
    // The gateway routes by target_studio_id; a legacy proxy's pointer tool is
    // never forwarded.
    merged.delete("set_active_studio");
    const listTool = merged.get("list_roblox_studios");
    if (listTool) {
      const names = this.enabledBackends().map((rt) => rt.config.name).join(", ") || "none";
      listTool.description = `Open Studios on every machine (${names}) with the target_studio_id each Studio call takes; notes explains the flags.`;
      listTool.inputSchema = { type: "object", properties: { compact: { type: "boolean", description: "One row per Studio." } }, additionalProperties: false };
    }
    // Studio marks these always-loaded; they are rarely used, so they load on
    // demand like the other tools, with a short description.
    for (const [name, description] of [
      ["list_roblox_skills", "List the Roblox skills (current guides to Roblox APIs and workflows) in a Studio. Load one with get_roblox_skill before Roblox work it covers."],
      ["get_roblox_skill", "Load one Roblox skill by name (from list_roblox_skills) and follow it."],
    ]) {
      const tool = merged.get(name);
      if (!tool) continue;
      tool.description = description;
      if (tool._meta) {
        delete tool._meta["anthropic/alwaysLoad"];
        if (!Object.keys(tool._meta).length) delete tool._meta;
      }
    }
    const consoleTool = merged.get("get_console_output");
    if (consoleTool) {
      consoleTool.inputSchema ||= { type: "object" };
      consoleTool.inputSchema.properties = {
        ...(consoleTool.inputSchema.properties || {}),
        errors_only: { type: "boolean", description: "Only errors, from every running datamodel." },
        warnings: { type: "boolean", description: "With errors_only: warnings too." },
        since: { type: "string", description: "Only lines after this ISO time or Unix seconds." },
        tail: { type: "integer", minimum: 1, description: "Only the last N lines." },
      };
    }
    const playTool = merged.get("start_stop_play");
    if (playTool) playTool.description = `${playTool.description || ""} Queue with wait_for_playtest before starting. Refused at once ('refused', reason 'play_disabled', final) where agentPlay: false.`.trim();
    const captureTool = merged.get("video_capture");
    if (captureTool) captureTool.description = `${captureTool.description || ""}\nThrough the gateway: the stop's artifact paths are on the hub PC (the gateway copies the files there from the Studio's machine; machine_artifacts has the originals), and stopping play with start_stop_play stops a running recording first and keeps its result for your stop call.`.trim();
    for (const [name, tool] of merged) {
      if (name === "list_roblox_studios") continue;
      const schema = tool.inputSchema && typeof tool.inputSchema === "object"
        ? tool.inputSchema
        : { type: "object" };
      schema.type ||= "object";
      schema.properties ||= {};
      // The gateway fills studio_id from target_studio_id - hide it from agents.
      if (schema.properties.studio_id) {
        delete schema.properties.studio_id;
        if (Array.isArray(schema.required)) schema.required = schema.required.filter((r) => r !== "studio_id");
      }
      schema.properties.target_studio_id = {
        type: "string",
        description: "Machine-prefixed Studio id from list_roblox_studios, e.g. 'win:<id>'.",
      };
      schema.required = [...new Set([...(Array.isArray(schema.required) ? schema.required : []), "target_studio_id"])];
      tool.inputSchema = schema;
    }
    const tools = [
      ...this.gatewayTools().filter((t) => !this.config.disabledTools.includes(t.name)),
      ...merged.values().filter((t) => {
        if (this.config.disabledTools.includes(t.name)) return false;
        // Hide a tool only when every machine that provides it has it disabled.
        const providers = this.enabledBackends().filter((rt) => rt.tools.some((x) => x.name === t.name)).map((rt) => rt.config.name);
        return !(providers.length && providers.every((m) => this.config.disabledTools.includes(`${m}:${t.name}`)));
      }),
    ];
    return tools.map(withIntent);
  }

  // Tools implemented by the gateway itself (not forwarded to any Studio).
  gatewayTools() {
    return [
      { name: "gateway_status", description: "Gateway diagnostics: machine connection states, last errors, in-flight calls and pending Studio-to-Studio copies.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
      { name: "gateway_restart", description: "Restart a machine's MCP backend (names from gateway_status) when the machine is down or misbehaving - not for one unresponsive Studio.", inputSchema: { type: "object", properties: { backend: { type: "string", description: "Machine name, e.g. 'win'." } }, required: ["backend"], additionalProperties: false } },
      {
        name: "copy_instance",
        description: "Copy instances out of a source Studio (Edit mode) for paste_instance into any other Studio, on any machine. The serialized bytes travel through the gateway, never your context - don't hand-roll SerializationService/HttpService in execute_luau. Returns a key, names, count and size. Services can't be copied; copies expire after 6 hours.",
        inputSchema: {
          type: "object",
          properties: {
            target_studio_id: { type: "string", description: "The source Studio, machine-prefixed." },
            instance_paths: { type: "array", items: { type: "string" }, description: "DataModel paths, e.g. [\"game.Workspace.House\"]. No services." },
            label: { type: "string", description: "Note stored with the copy." },
            check_only: { type: "boolean", description: "Only check HttpService, SerializationService and the relay here; copy nothing." },
          },
          required: ["target_studio_id"],
          additionalProperties: false,
        },
      },
      {
        name: "paste_instance",
        description: "Paste a copy_instance copy into a destination Studio under destination_parent, then delete it from the gateway unless keep: true. Only names, count and size come back.",
        inputSchema: {
          type: "object",
          properties: {
            target_studio_id: { type: "string", description: "The destination Studio, machine-prefixed." },
            key: { type: "string", description: "From copy_instance. Default: the latest pending copy." },
            destination_parent: { type: "string", description: "DataModel path to paste under. Default: game.Workspace." },
            keep: { type: "boolean", description: "Keep the copy after pasting, e.g. to paste it into several Studios." },
            check_only: { type: "boolean", description: "Only check this Studio and list pending copies; paste nothing." },
            discard: { type: "boolean", description: "With key: delete that copy without pasting." },
          },
          required: [],
          additionalProperties: false,
        },
      },
      {
        name: "insert_instance",
        description: "Load a model file from the hub's disk (.rbxm binary or .rbxmx XML) into any machine's Studio under destination_parent - for generated or exported files, e.g. KeyframeSequences from Blender. The hub reads the file and the bytes travel like paste_instance's, never through your context; prefer this over hand-rolled SerializationService in execute_luau. Only names, count and size come back.",
        inputSchema: {
          type: "object",
          properties: {
            target_studio_id: { type: "string", description: "The destination Studio, machine-prefixed." },
            file_path: { type: "string", description: "Absolute path on the hub, under an allowed folder (Documents/GitHub or T3 attachments by default), e.g. C:/Users/you/Documents/GitHub/Project/out/walk.rbxmx." },
            destination_parent: { type: "string", description: "DataModel path to insert under. Default: game.Workspace." },
            check_only: { type: "boolean", description: "Only check the file and this Studio; insert nothing." },
          },
          required: ["target_studio_id", "file_path"],
          additionalProperties: false,
        },
      },
      {
        name: "upload_animations",
        description: "Upload KeyframeSequences from a Studio (Edit mode) as Animation assets, without an approval step, by running AssetService:CreateAssetAsync in that Studio under its logged-in user or group_id - don't hand-roll it in execute_luau. Each is named after its KeyframeSequence; returns per-entry id and reference (rbxassetid://) or error. Animations can't be deleted, only archived: confirm bulk uploads with the user.",
        inputSchema: {
          type: "object",
          properties: {
            target_studio_id: { type: "string", description: "The Studio holding the KeyframeSequences, machine-prefixed." },
            instance_paths: { type: "array", items: { type: "string" }, description: "KeyframeSequence paths (not containers), e.g. [\"game.Workspace.Rig.AnimSaves.Walk\"]." },
            description: { type: "string", description: "Description for every asset. Default 'Uploaded via Roblox Agent Gateway'." },
            group_id: { type: "string", description: "Group to own them (needs upload rights there). Default: the logged-in user." },
          },
          required: ["target_studio_id", "instance_paths"],
          additionalProperties: false,
        },
      },
      ...this.playtests.TOOLS,
      ...this.launcher.TOOLS,
      ...this.machineControl.TOOLS,
      ...this.deviceSimulator.TOOLS,
      ...this.savedImages.TOOLS,
      ...(this.assets ? this.assets.TOOLS : []),
      ...(this.rojoTools ? this.rojoTools.TOOLS : []),
      ...(this.testCopies ? this.testCopies.TOOLS : []),
      ...(this.scriptedPlaytests ? this.scriptedPlaytests.TOOLS : []),
      ...(this.closer ? this.closer.TOOLS : []),
      ...(this.devices ? this.devices.TOOLS : []),
    ];
  }

  instructions() {
    const hub = this.hubMachine() ? `'${this.hubMachine()}'` : "the hub";
    const testRt = this.backends.get(this.config.playtestMachine);
    const tester = testRt && testRt.config.enabled !== false && testRt.config.name !== this.hubMachine() ? `'${testRt.config.name}'` : null;
    return `Roblox Agent Gateway (RAG) bridges Roblox Studio on several machines into one tool set. Machines: ${this.machinesSummary() || "none configured"}. The hub, ${this.hubMachine() ? `'${this.hubMachine()}'` : "the gateway's own PC"}, is the user's own PC, with their Studio and repos. Every Studio-bound call takes a target_studio_id from list_roblox_studios (machine-prefixed, e.g. 'win:<id>'); nothing is remembered between calls. Every call also takes an intent: one specific sentence on why, which the user reads in History.
Rules:
- Open Studio only through open_place (or open_test_copy), never any other way. Close a window you opened with close_studio once you are done with it; leave the user's own Studios open unless they ask you to close one.
- Make in-Studio edits (building, moving instances, editing the place) on the hub, ${hub}, where the user's place and Rojo live; never edit the game in another machine's Studio.
- Playtest in your own test copy (open_test_copy), not in the user's Studio, and close it with close_studio when done.${tester ? ` Playtests go to ${tester} only, never ${hub} or any other machine: leave out machine and open_test_copy picks it. If ${tester} is down, wait and retry, or report the test as untested; open_test_copy refuses every other machine.` : ""} Never playtest on an autoPick: false Studio unless the user asked.
- Run independent tests in parallel, each in its own copy; run them one after another only when one depends on another's result.
- Queue with wait_for_playtest before start_stop_play, and stop play as soon as you are done.
- Drive a playtest only from inside Studio: click and type in the game with user_mouse_input and user_keyboard_input (instance_path aims at a GUI button), change the emulated device and orientation with set_emulated_device, and do the rest with execute_luau. Never move a machine's real mouse or keyboard, click Studio's own UI, or bring a window to the front: those machines have people working on them.
- Use the gateway's tools instead of hand-rolled execute_luau for moving instances (copy_instance/paste_instance), loading .rbxm/.rbxmx files from the hub's disk (insert_instance), Rojo syncs (rojo_connect) and animation uploads (upload_animations).
- Every upload to Roblox goes through the gateway's upload tools and waits for the user's approval; never use another path or resend a request that is still pending. To withdraw a pending request you no longer want, cancel it with cancel_asset_request instead of asking the user to decline it.
- Every image a tool returns is also saved on the hub and the result says where. Copy it where you need it with save_image; never write or decode an image's base64 through PowerShell or another shell (antivirus blocks those commands as malicious).
- Diagnose with gateway_status; restart a machine with gateway_restart only when it is down, never for one unresponsive Studio.`;
  }

  status() {
    return {
      endpoint: `http://127.0.0.1:${this.config.port}/mcp`,
      startedAt: this.startedAt,
      activeCalls: [...this.activeCalls.values()].map((call) => ({ ...call, durationMs: Date.now() - call.startedAt })),
      transfer: this.transferSummary(),
      places: Object.fromEntries([...this.places.entries()].map(([fullId, entry]) => [fullId, { place: entry.info || null, problem: entry.problem || null, checkedAt: entry.checkedAt ? new Date(entry.checkedAt).toISOString() : null }])),
      assets: this.assets ? { pending: this.assets.pendingCount(), needsYou: this.assets.needsYouCount(), uploadsLocked: Boolean(this.assets.config.uploadsLocked), account: this.assets.accounts.describe(this.assets.accounts.active())?.label || null } : null,
      playtests: this.playtests.summary(),
      ...(this.scriptedPlaytests ? { runPlaytest: this.scriptedPlaytests.summary() } : {}),
      launches: this.launcher.summary(),
      // Per machine: signed_in / signed_out (with what to do) / unknown.
      signIn: this.signIn.summary(),
      recordings: this.videoCapture.summary(),
      rojo: this.rojo ? this.rojo.summary() : null,
      devices: this.devices ? { ...this.devices.summary(), devices: this.devices.list() } : null,
      updates: this.updates ? { ...this.updates.summary(), hub: { version: APP_VERSION, ...HUB_BUILD } } : null,
      // Studios that stopped answering, with what is known about them.
      studios: this.health.summary().map((entry) => {
        const machine = entry.targetStudioId.slice(0, entry.targetStudioId.indexOf(":"));
        const listed = this.listed.get(machine)?.get(entry.targetStudioId);
        const place = this.places.get(entry.targetStudioId);
        return {
          ...entry,
          agentPlay: this.agentPlay(machine),
          name: listed?.name || place?.info?.name || place?.lastGood?.info?.name || place?.reportedName || null,
          listedSince: listed ? new Date(listed.firstSeenAt).toISOString() : null,
          lastPlace: place?.info || place?.lastGood?.info || null,
        };
      }),
      backends: [...this.backends.values()].map((rt) => ({
        name: rt.config.name, label: this.label(rt), state: rt.state, enabled: rt.config.enabled !== false, remote: this.backendIsRemote(rt), agentPlay: this.agentPlay(rt.config.name), autoPick: this.autoPick(rt.config.name), maxTestCopies: testCopyLimit(rt.config.maxTestCopies), pid: rt.pid,
        uptimeMs: rt.connectedAt ? Date.now() - rt.connectedAt : null, toolCount: rt.tools.length, lastError: rt.lastError,
        inFlight: rt.inFlight,
        lastRestart: rt.lastRestart || null,
        restarts: rt.restarts || 0,
        unresponsiveStudios: this.health.summary().filter((entry) => entry.targetStudioId.startsWith(`${rt.config.name}:`)).length,
        relay: this.relaySummary(rt.config.name),
        signIn: this.signIn.summary()[rt.config.name]?.state || "unknown",
        command: rt.config.command, args: rt.config.args || [], env: rt.config.env || {},
      })),
    };
  }

  save() { this.config.backends = [...this.backends.values()].map((rt) => rt.config); writeConfig(this.config); }
}

const gateway = new Gateway();
export const events = new EventEmitter();
const EMBEDDED = process.env.STUDIO_GATEWAY_EMBEDDED === "1";

// The asset approval service shares the gateway's data directory, config and
// log, and reaches into Studios through the gateway for place info and
// serialization.
gateway.assets = createAssetService({
  dataRoot: DATA_ROOT,
  config: gateway.config.assets,
  saveConfig: () => gateway.save(),
  log: (entry) => gateway.log(entry),
  events,
  studio: gateway,
  endpoint: `http://127.0.0.1:${gateway.config.port}/mcp`,
  // Tests and throwaway data directories must never pull the real accounts in.
  importLegacy: process.env.STUDIO_GATEWAY_SKIP_IMPORT !== "1",
  // The desktop app seals keys and cookies with the OS keychain; plain node cannot.
  protector: await osSecretProtector(),
});

// Rojo projects (formerly the Rojo Multiplex app). The bundled rojo.exe is
// the 7.7 build with the Windows symlink fix; RAG_ROJO overrides it (e.g.
// "rojo" to use a Rokit/Aftman shim on PATH).
function bundledFile(...parts) {
  const candidates = [process.resourcesPath && path.join(process.resourcesPath, ...parts), path.join(ROOT, "bin", ...parts)].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file)) || null;
}
// The servers outlive the app and Windows locks a running exe, so they run a
// copy kept in the data directory (named by its contents); running the
// bundled file itself would stop the next build from replacing it.
function runnableRojo(bundled) {
  if (!bundled) return null;
  try {
    const bytes = fs.readFileSync(bundled);
    const hash = crypto.createHash("sha1").update(bytes).digest("hex").slice(0, 12);
    const dir = path.join(DATA_ROOT, "rojo-bin");
    const copy = path.join(dir, `rojo-${hash}${path.extname(bundled)}`);
    if (!fs.existsSync(copy)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${copy}.tmp`, bytes);
      fs.renameSync(`${copy}.tmp`, copy);
      if (process.platform !== "win32") fs.chmodSync(copy, 0o755);
    }
    // Older copies go once nothing runs them (a running one stays locked).
    for (const name of fs.readdirSync(dir)) {
      if (path.join(dir, name) !== copy) fs.rm(path.join(dir, name), { force: true }, () => {});
    }
    return copy;
  } catch {
    return bundled;
  }
}
const ROJO_COMMAND = process.env.RAG_ROJO || process.env.ROJO_MULTIPLEX_ROJO || runnableRojo(bundledFile("rojo", process.platform === "win32" ? "rojo.exe" : "rojo")) || "rojo";
gateway.rojo = createRojoProjects({
  dataRoot: DATA_ROOT,
  rojoCommand: ROJO_COMMAND,
  pluginFile: bundledFile("rojo", "RojoMultiplex.rbxm"),
  log: (entry) => gateway.log(entry),
  config: gateway.config.rojo || {},
});
gateway.rojoTools = createRojoTools({ rojo: gateway.rojo, studio: gateway, log: (entry) => gateway.log(entry) });
// Test copies: the place's latest save (the hub's Studio saved first, so it
// holds the code Rojo synced), opened on any machine, one per agent. A backend's
// "maxTestCopies" limits how many are open there; config.json's optional
// "testCopies" block overrides the defaults (see DEFAULT_TEST_COPY_CONFIG).
gateway.testCopies = createTestCopies({
  dataRoot: DATA_ROOT,
  rojo: gateway.rojo,
  credentials: () => {
    const accounts = gateway.assets?.accounts;
    const account = accounts?.active() || null;
    return { apiKey: accounts ? accounts.keyFor(account, "place") : "", cookie: account?.cookie || "" };
  },
  hubMachine: () => gateway.hubMachine(),
  playtestMachine: () => gateway.playtestMachine(),
  isConnected: (machine) => gateway.backends.get(machine)?.state === "connected",
  hostFor: (machine) => gateway.machineHostFor(machine),
  limitFor: (machine) => testCopyLimit(gateway.backends.get(machine)?.config.maxTestCopies),
  launcher: gateway.launcher,
  signInProblem: (machine) => gateway.signIn.problemNow(machine),
  // Save the hub's Studios that have the place open (never a test copy), so
  // the copy downloads with the code Rojo has synced into it.
  saveLatest: async (placeId) => {
    const hub = gateway.hubMachine();
    if (!hub) return [];
    let listing;
    try { listing = JSON.parse(textOf(await gateway.toolListStudios())); } catch { return []; }
    const open = (listing.studios || []).filter((s) => s.target_studio_id.startsWith(`${hub}:`) && s.state === "ok"
      && Number(s.place?.placeId) === Number(placeId) && !gateway.testCopies?.testCopyOf(s.target_studio_id));
    const results = [];
    for (const studio of open) {
      // A Team Create save of a large place can take minutes on a loaded PC;
      // the 90 s default cut it off and quarantined the Studio mid-save.
      const result = await gateway.callDirect("save_place", { target_studio_id: studio.target_studio_id }, { timeoutMs: HUB_SAVE_TIMEOUT });
      // save_place answers "Status: message{json}"; read the JSON, else the leading status.
      const text = textOf(result);
      let value = result.structuredContent;
      if (!value) { try { value = JSON.parse(text.slice(text.indexOf("{"))); } catch { value = null; } }
      if (!value?.status) value = { ...(value || {}), status: /^(Saved|NotNeeded|NeedsUserAction|Busy|Failed)\b/.exec(text)?.[1], message: value?.message || text };
      results.push({ target_studio_id: studio.target_studio_id, status: value?.status || (result.isError ? "Failed" : "unknown"), ...(value?.version ? { version: value.version } : {}), ...(result.isError || value?.status === "Failed" ? { error: value?.message || textOf(result) } : {}) });
    }
    if (results.length) gateway.log({ type: "test-copy", message: `saved place ${placeId} before a test copy: ${results.map((r) => `${r.target_studio_id} ${r.status}`).join(", ")}` });
    return results;
  },
  log: (entry) => gateway.log(entry),
  config: gateway.config.testCopies || {},
});
// close_studio: any Studio window on any machine, test copies included (it
// replaces close_test_copy, still accepted as a hidden alias). Windows the
// gateway did not open, a running playtest and edits that may not be saved
// are each refused unless the agent says the user asked (lib/studio-closer.js).
gateway.closer = createStudioCloser({
  studio: gateway,
  launcher: gateway.launcher,
  testCopies: gateway.testCopies,
  hostFor: (machine) => gateway.machineHostFor(machine),
  claimsProcess,
  log: (entry) => gateway.log(entry),
});
// run_playtest: a game's scripted unit tests and suites in test copies, in
// one call (lib/scripted-playtests.js). config.json's optional
// "scriptedPlaytests" block overrides DEFAULT_SCRIPTED_CONFIG.
gateway.scriptedPlaytests = createScriptedPlaytests({
  studio: gateway,
  testCopies: gateway.testCopies,
  rojo: gateway.rojo,
  log: (entry) => gateway.log(entry),
  config: gateway.config.scriptedPlaytests || {},
});
// Every minute, close copies their agents left open or that stopped
// answering; every second minute, also copy windows no listed Studio
// accounts for (one process list per machine): ones that never connected,
// or were left behind by a gateway that restarted. The first sweep runs soon
// after startup. Only test copies, never a window the user opened, and never
// one with a playtest held or a call running. Stops with the gateway: asking
// stopped backends would start them again.
let testCopySweep;
let testCopyFirstSweep;
{
  let tick = 0;
  let sweeping = false;
  const sweep = async () => {
    if (sweeping || draining) return;
    sweeping = true;
    try {
      const machines = tick++ % 2 === 0 ? gateway.enabledBackends().filter((rt) => rt.state === "connected").map((rt) => rt.config.name) : [];
      const listedMachines = new Set();
      const studios = await gateway.listStudioIds({ listedMachines });
      const holders = gateway.playtests.summary();
      await gateway.testCopies.closeIdle(studios, {
        machines,
        listedMachines,
        unresponsive: gateway.health.summary(),
        isActive: (fullId) => Boolean(holders[fullId]?.holder) || gateway.busy(fullId) > 0,
      });
    } catch (e) {
      gateway.log({ type: "test-copy", message: `closing unused test copies failed: ${errorText(e)}` });
    } finally {
      sweeping = false;
    }
  };
  const timer = testCopySweep = setInterval(sweep, 60_000);
  timer.unref?.();
  testCopyFirstSweep = setTimeout(sweep, 30_000);
  testCopyFirstSweep.unref?.();
}

// Devices: the RAG client on this PC and the app on every other machine (see
// docs/DEVICES.md), which also shows this dashboard on the device port.
// Throwaway gateways (tests) get a random device port, no
// Tailscale and no clients of their own unless asked.
const TEST_GATEWAY = process.env.STUDIO_GATEWAY_SKIP_IMPORT === "1";
// Throwaway gateways (tests) only check sign-in when asked: their machines
// are mocks, and the hub's real Studio logs are not theirs to read.
if (!TEST_GATEWAY || gateway.config.signIn?.enabled === true) {
  if (gateway.config.signIn?.enabled !== false) gateway.signIn.start();
}
const DEVICE_PORT = process.env.STUDIO_GATEWAY_DEVICE_PORT != null
  ? Number(process.env.STUDIO_GATEWAY_DEVICE_PORT)
  : TEST_GATEWAY ? 0 : Number(gateway.config.devices?.port) || 4760;
const devicesTailscale = !TEST_GATEWAY && gateway.config.devices?.tailscale !== false && gateway.config.transfer.tailscale !== false;
gateway.devices = createDevices({
  dataRoot: DATA_ROOT,
  clientFile: path.join(ROOT, "client", "rag-client.mjs"),
  machines: () => [...gateway.backends.values()].map((rt) => {
    const remote = gateway.backendIsRemote(rt);
    return { name: rt.config.name, label: gateway.label(rt), remote, os: backendOs(rt.config, remote) };
  }),
  network: async () => {
    if (!devicesTailscale) return { tailscaleHost: null };
    const status = await tailscale(["status", "--json"]);
    let host = null;
    if (!status.error) { try { host = String(JSON.parse(status.stdout)?.Self?.DNSName || "").replace(/\.$/, "") || null; } catch {} }
    return { tailscaleHost: host };
  },
  publish: async (port) => {
    const result = await tailscale(["serve", "--bg", `--http=${port}`, `http://127.0.0.1:${port}`]);
    return result.error ? `failed: ${(result.stderr || errorText(result.error)).trim()}` : "published";
  },
  unpublish: (port) => { try { execFileSync(tailscaleBinary(), ["serve", `--http=${port}`, "off"], { windowsHide: true, timeout: 10000, stdio: "ignore" }); } catch {} },
  log: (entry) => gateway.log(entry),
  config: { ...(TEST_GATEWAY ? { allowLan: false } : {}), ...(gateway.config.devices || {}) },
  port: DEVICE_PORT,
  hub: { name: "RAG - Roblox Agent Gateway", version: APP_VERSION },
  clientHome: TEST_GATEWAY ? path.join(DATA_ROOT, "client-home") : null,
  autoStart: !TEST_GATEWAY || process.env.STUDIO_GATEWAY_DEVICES === "1",
});
// Releases for the apps on devices, fetched from GitHub with this PC's gh login.
gateway.updates = createUpdates({
  dataRoot: DATA_ROOT,
  config: gateway.config.updates || {},
  log: (entry) => gateway.log(entry),
  enabled: !TEST_GATEWAY && gateway.config.updates?.enabled !== false,
});

// Behind the doorway (lib/doorway.mjs) the public ports belong to it, and the
// gateway listens on the internal ones the desktop app hands it. config.port
// and transfer.port stay the addresses agents and Studios are given.
const LISTEN_PORT = Number(process.env.STUDIO_GATEWAY_LISTEN_PORT) || gateway.config.port;
const RELAY_LISTEN_PORT = Number(process.env.STUDIO_GATEWAY_RELAY_LISTEN_PORT) || gateway.config.transfer.port;

// Draining: on the way out, new requests are turned away with a header that
// tells the doorway nothing was done, so it holds them for the next process.
// Requests already inside finish. The relay is exempt - a tool call that is
// finishing may still need it.
let draining = false;
let inflight = 0;
const DRAINING_HEADER = "x-gateway-draining";
function trackRequests(req, res, next) {
  if (draining && !req.path.startsWith("/transfer")) {
    res.set(DRAINING_HEADER, "1").set("connection", "close");
    return res.status(503).json({ error: "Roblox Agent Gateway is restarting; try again in a moment." });
  }
  inflight++;
  let counted = true;
  const done = () => { if (counted) { counted = false; inflight--; } };
  res.on("finish", done);
  res.on("close", done);
  next();
}

const app = express();
app.use(trackRequests);
app.use(createRequestGuard({ dashboard: (headers, method) => dashboardAuth.verify(headers, method) }));
// When the window's token last arrived (the app's tray polls with it too), so
// /api/status can show the dashboard is signed without ever showing the token.
let dashboardSignedAt = null;
app.use((req, _res, next) => {
  if (req.headers["x-rag-dashboard"] && dashboardAuth.verify(req.headers)) dashboardSignedAt = new Date().toISOString();
  next();
});
app.get(DASHBOARD_LOGIN_PATH, (req, res) => dashboardAuth.login(req, res));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(ROOT, "public")));
app.use("/api/assets", gateway.assets.router);
app.use("/api/rojo", gateway.rojo.router);
app.use("/api/devices", gateway.devices.router);
app.use("/api/updates", gateway.updates.router);
gateway.devices.setHttpHandler(app);

function makeMcpServer() {
  const server = new Server({ name: "roblox-agent-gateway", version: "1.1.0" }, { capabilities: { tools: {} }, instructions: gateway.instructions() });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: gateway.tools() }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    // The intent is for the History page only; no tool or backend sees it.
    const { intent, ...args } = params.arguments || {};
    const call = gateway.history.start(params.name, args, intent);
    // An agent's call on its test copy keeps the copy from being closed as unused.
    if (args.target_studio_id) gateway.testCopies.touch(String(args.target_studio_id));
    let result;
    try {
      result = gateway.savedImages.save(params.name, await handleToolCall(params.name, args), args);
      return result;
    } catch (e) {
      result = e instanceof Error ? e : new Error(errorText(e));
      throw e;
    } finally {
      gateway.history.finish(call, result);
      if (args.target_studio_id) gateway.testCopies.touch(String(args.target_studio_id));
    }
  });
  return server;
}

async function handleToolCall(name, args) {
  if ((name === "gateway_status" || name === "gateway_restart") && gateway.config.disabledTools.includes(name)) {
    return textResult(`Tool '${name}' is disabled in Roblox Agent Gateway.`, true);
  }
  if (name === "gateway_status") {
    // Diagnostics only: places live in list_roblox_studios, the endpoint is
    // the one the agent is already talking to, and the notes repeat the
    // tool descriptions. The dashboard's /api/status keeps the full view.
    const status = gateway.status();
    const { tailscale, ttlHours, pending, machines: transferMachines } = status.transfer;
    return textResult(JSON.stringify({
      machines: status.backends.map(({ command, args, env, pid, ...b }) => b),
      activeCalls: status.activeCalls,
      unresponsiveStudios: status.studios,
      transfer: { tailscale, ttlHours, pending: pending.length, machines: transferMachines },
      assets: status.assets,
      playtests: status.playtests,
      launches: status.launches,
    }));
  }
  if (name === "gateway_restart") {
    try { const ok = await gateway.restart(args?.backend, { reason: "gateway_restart tool" }); return textResult(ok ? "Backend restarted and connected." : "Restart started; backend is still unavailable.", !ok); }
    catch (e) { return textResult(errorText(e), true); }
  }
  return gateway.callUnified(name, args);
}

app.post("/mcp", async (req, res) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = makeMcpServer();
  res.on("close", () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
  try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
  catch (e) { if (!res.headersSent) res.status(500).json({ error: errorText(e) }); }
});
app.get("/mcp", (_req, res) => res.status(405).send("Stateless MCP endpoint; use POST."));
app.delete("/mcp", (_req, res) => res.status(405).send("Stateless MCP endpoint."));

// Transfer relay. Mounted on the main app (loopback) and on its own listener
// that Tailscale publishes to remote machines. Every route needs the token
// that the gateway writes into the Luau it runs, so nothing on the tailnet can
// browse or plant payloads by accident.
const transferRouter = express.Router();
transferRouter.use((req, res, next) => {
  // Header only: a token in the URL ends up in logs and proxies.
  const token = Buffer.from(String(req.get("x-transfer-token") || ""));
  const expected = Buffer.from(String(gateway.config.transfer.token || ""));
  if (!expected.length || token.length !== expected.length || !crypto.timingSafeEqual(token, expected)) return res.status(401).json({ error: "missing or invalid X-Transfer-Token" });
  next();
});
transferRouter.get("/ping", (_req, res) => res.json({ ok: true, ttlHours: TRANSFER_TTL_MS / 3600000 }));
transferRouter.get("/", (_req, res) => res.json({ transfers: gateway.transfers.list() }));
transferRouter.post("/", express.raw({ type: () => true, limit: TRANSFER_LIMIT }), (req, res) => {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: "empty body" });
  const meta = gateway.transfers.put(req.body, { name: req.query.name, source: req.query.source });
  gateway.log({ type: "transfer", message: `stored ${meta.bytes} bytes as ${meta.key}${meta.name ? ` (${meta.name})` : ""}${meta.source ? ` from ${meta.source}` : ""}` });
  res.status(201).json(meta);
});
transferRouter.get("/:key", (req, res) => {
  const found = gateway.transfers.get(req.params.key);
  if (!found) return res.status(404).json({ error: "no such transfer" });
  res.set("content-type", "application/octet-stream");
  res.set("x-transfer-bytes", String(found.meta.bytes));
  res.send(found.bytes);
  if (req.query.consume === "1") gateway.transfers.delete(req.params.key);
});
transferRouter.delete("/:key", (req, res) => {
  const deleted = gateway.transfers.delete(req.params.key);
  if (deleted) gateway.log({ type: "transfer", message: `deleted ${req.params.key}` });
  res.status(deleted ? 200 : 404).json({ deleted, key: req.params.key });
});
app.use("/transfer", transferRouter);
const relayApp = express();
relayApp.use(trackRequests);
relayApp.use("/transfer", transferRouter);
relayApp.use((_req, res) => res.status(404).json({ error: "roblox-agent-gateway transfer relay" }));
const relayServer = relayApp.listen(RELAY_LISTEN_PORT, "127.0.0.1", () => {
  gateway.log({ type: "transfer", message: `relay listening on 127.0.0.1:${RELAY_LISTEN_PORT}${RELAY_LISTEN_PORT !== gateway.config.transfer.port ? ` behind the doorway at ${gateway.transferLocalUrl()}` : ""}` });
  gateway.initTransferNetwork().catch((e) => gateway.log({ type: "transfer", message: `network init failed: ${errorText(e)}` }));
});
relayServer.on("error", (e) => gateway.log({ type: "transfer", message: `relay listener failed on port ${RELAY_LISTEN_PORT}: ${errorText(e)}` }));

// desktop: what the desktop app reports about itself (electron/main.cjs sets
// gateway.desktop), e.g. { doorway: { state: "failed", port } } while the
// doorway is down and would not restart.
app.get("/api/status", (_req, res) => res.json({ ...gateway.status(), dashboard: { signedAt: dashboardSignedAt }, desktop: gateway.desktop || null }));
// The dashboard polls these every few seconds. Given what it saw last
// (epoch + finished / after), it gets only what is new instead of the whole
// list again (hundreds of KB a poll).
app.get("/api/history", (req, res) => {
  const limit = Number(req.query.limit) || 500;
  if (req.query.epoch != null) return res.json(gateway.history.since({ after: req.query.finished, epoch: req.query.epoch, limit }));
  res.json({ entries: gateway.history.list({ limit }), running: gateway.history.runningCount });
});
app.get("/api/activity", (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 200, 500);
  if (req.query.epoch == null) return res.json(gateway.activity.slice(-limit));
  const epoch = String(gateway.startedAt);
  const count = gateway.activityCount || 0;
  const fresh = count - Number(req.query.after);
  const delta = req.query.epoch === epoch && Number.isInteger(fresh) && fresh >= 0 && fresh <= Math.min(limit, gateway.activity.length);
  res.json({ epoch, count, delta, entries: delta ? (fresh ? gateway.activity.slice(-fresh) : []) : gateway.activity.slice(-limit) });
});
// Just what the tray icon shows, polled every few seconds.
app.get("/api/tray", (_req, res) => res.json({
  backends: [...gateway.backends.values()].map((rt) => ({ name: rt.config.name, state: rt.state, enabled: rt.config.enabled !== false })),
  // Machines whose Studio is signed out: the app's "Sign in needed" alert.
  signIn: gateway.signIn.signedOut(),
  assets: gateway.assets ? { pending: gateway.assets.pendingCount(), needsYou: gateway.assets.needsYouCount() } : null,
}));
app.get("/api/tools", (_req, res) => {
  const disabled = new Set(gateway.config.disabledTools);
  res.json({
    machines: [{
      name: "gateway",
      label: "Roblox Agent Gateway (built-in tools, not forwarded to a Studio)",
      state: "connected",
      tools: gateway.gatewayTools().map((t) => ({ name: t.name, enabled: !disabled.has(t.name) })),
    }, ...[...gateway.backends.values()].map((rt) => ({
      name: rt.config.name,
      label: gateway.label(rt),
      state: rt.state,
      tools: rt.tools.map((t) => ({ name: t.name, enabled: !disabled.has(t.name) && !disabled.has(`${rt.config.name}:${t.name}`) })),
    }))],
  });
});
app.post("/api/tools/enabled", (req, res) => {
  const disabled = Array.isArray(req.body.disabled) ? req.body.disabled : [];
  const known = new Set();
  for (const [backend, rt] of gateway.backends) for (const tool of rt.tools) { known.add(tool.name); known.add(`${backend}:${tool.name}`); }
  const gatewayNames = new Set(gateway.gatewayTools().map((t) => t.name));
  // The dashboard posts "gateway:<tool>" for built-in tools; store them bare.
  const normalized = disabled.map((name) => name.startsWith("gateway:") && gatewayNames.has(name.slice(8)) ? name.slice(8) : name);
  for (const name of gatewayNames) known.add(name);
  gateway.config.disabledTools = [...new Set(normalized.filter((name) => known.has(name)))].sort();
  gateway.save();
  // Agents queued on a Studio whose Play was just turned off are told now.
  gateway.playtests.refusePlayDisabled();
  res.json({ ok: true, disabled: gateway.config.disabledTools });
});
app.get("/api/studios", async (_req, res) => res.json(await gateway.listStudios()));
// Re-run a machine's relay check now (the dashboard's pill).
app.post("/api/backends/:name/relay-check", async (req, res) => {
  const rt = gateway.backends.get(req.params.name);
  if (!rt) return res.status(404).json({ error: "Backend not found" });
  try {
    const { studios } = await gateway.listStudios();
    await gateway.checkRelayFor(rt.config.name, studios, { force: true });
    const relay = gateway.relaySummary(rt.config.name);
    if (!relay.mode) return res.status(409).json({ error: `No Studio with a place open on '${rt.config.name}' to check from.`, relay });
    res.json({ ok: true, relay });
  } catch (e) { res.status(400).json({ error: errorText(e) }); }
});
// Re-run one Studio's relay check now (the Re-check on its row).
app.post("/api/studios/:id/relay-check", async (req, res) => {
  const fullId = String(req.params.id);
  try {
    const { studios } = await gateway.listStudios();
    if (!studios.some((s) => s.target_studio_id === fullId)) return res.status(404).json({ error: `No open Studio '${fullId}'.` });
    await gateway.checkStudioRelay(fullId, { force: true });
    const relay = gateway.studioRelaySummary(fullId);
    if (!relay?.mode) return res.status(409).json({ error: `Could not check '${fullId}' (is a place open and the Studio answering?).`, relay });
    res.json({ ok: true, relay });
  } catch (e) { res.status(400).json({ error: errorText(e) }); }
});
app.post("/api/backends/:name/restart", async (req, res) => { try { res.json({ ok: await gateway.restart(req.params.name, { reason: "dashboard" }) }); } catch (e) { res.status(400).json({ error: errorText(e) }); } });
app.post("/api/backends/restart-all", async (_req, res) => { const values = await Promise.all([...gateway.backends.values()].filter((r) => r.config.enabled !== false).map((r) => gateway.restart(r.config.name, { reason: "dashboard (restart all)" }))); res.json({ ok: values.every(Boolean) }); });
app.post("/api/backends/:name/enabled", async (req, res) => {
  const rt = gateway.backends.get(req.params.name); if (!rt) return res.status(404).json({ error: "Backend not found" });
  rt.config.enabled = Boolean(req.body.enabled); gateway.save();
  if (rt.config.enabled) gateway.connect(rt); else await gateway.stop(rt, true);
  res.json({ ok: true });
});
// How many test copies may be open on a machine at once (null: no limit).
// Takes effect on the next open_test_copy; the MCP keeps running.
app.post("/api/backends/:name/test-copies", (req, res) => {
  const rt = gateway.backends.get(req.params.name); if (!rt) return res.status(404).json({ error: "Backend not found" });
  const raw = req.body?.max;
  const max = testCopyLimit(raw);
  if (raw != null && raw !== "" && max == null) return res.status(400).json({ error: "The limit must be a whole number above 0, or empty for no limit." });
  if (max == null) delete rt.config.maxTestCopies; else rt.config.maxTestCopies = max;
  gateway.save();
  res.json({ ok: true, maxTestCopies: max });
});
app.post("/api/backends", async (req, res) => {
  const value = req.body || {};
  if (!safeName(value.name)) return res.status(400).json({ error: "Name must use only letters, numbers, or hyphens (no underscores)." });
  if (!value.command || !Array.isArray(value.args)) return res.status(400).json({ error: "Command and args array are required." });
  if (value.env != null && (typeof value.env !== "object" || Array.isArray(value.env))) return res.status(400).json({ error: "Environment must be a KEY=VALUE object." });
  if (gateway.backends.has(value.name)) return res.status(409).json({ error: "Backend name already exists." });
  const rt = gateway.addRuntime({
    name: value.name,
    label: value.label || "",
    command: value.command,
    args: value.args,
    env: value.env || {},
    enabled: value.enabled !== false,
  });
  gateway.save();
  res.json({ ok: true, backend: rt.config });
});
app.put("/api/backends/:name", async (req, res) => {
  const value = req.body || {};
  if (!safeName(value.name)) return res.status(400).json({ error: "Name must use only letters, numbers, or hyphens (no underscores)." });
  if (!value.command || !Array.isArray(value.args)) return res.status(400).json({ error: "Command and args array are required." });
  if (value.env != null && (typeof value.env !== "object" || Array.isArray(value.env))) return res.status(400).json({ error: "Environment must be a KEY=VALUE object." });
  let rt = gateway.backends.get(req.params.name); if (!rt) return res.status(404).json({ error: "Backend not found" });
  try {
    if (value.name !== req.params.name) rt = await gateway.renameBackend(req.params.name, value.name);
    else await gateway.stop(rt);
    rt.config = {
      ...rt.config,
      name: value.name,
      label: value.label || "",
      command: value.command,
      args: value.args,
      env: value.env || {},
      enabled: value.enabled !== false,
    };
    gateway.save();
    if (!rt.config.enabled) rt.state = "disabled";
    else gateway.connect(rt);
    res.json({ ok: true, oldName: req.params.name, backend: rt.config });
  } catch (e) { res.status(/already exists/i.test(errorText(e)) ? 409 : 400).json({ error: errorText(e) }); }
});
app.delete("/api/backends/:name", async (req, res) => {
  const rt = gateway.backends.get(req.params.name); if (!rt) return res.status(404).json({ error: "Backend not found" });
  await gateway.stop(rt, true); gateway.backends.delete(req.params.name); gateway.save(); res.json({ ok: true });
});
app.post("/api/quit", (_req, res) => {
  if (EMBEDDED) return res.status(409).json({ error: "Quit the Roblox Agent Gateway desktop app from its tray menu." });
  res.json({ ok: true });
  setTimeout(shutdown, 100);
});

const httpServer = app.listen(LISTEN_PORT, "127.0.0.1", () => {
  gateway.log({ type: "gateway", message: `listening on http://127.0.0.1:${LISTEN_PORT}${LISTEN_PORT !== gateway.config.port ? ` behind the doorway at http://127.0.0.1:${gateway.config.port}` : ""}` });
  // Without the desktop app, a browser gets the dashboard's token from this
  // one-time link; the plain address shows the dashboard but cannot change anything.
  if (!EMBEDDED) console.log(`Dashboard: ${dashboardAuth.loginUrl(`http://127.0.0.1:${gateway.config.port}`)}`);
});
export { gateway };
export const assets = gateway.assets;

// The Rojo Multiplex Studio plugin reads the project list from this port.
// Until the old app lets go of it (or in tests), keep retrying quietly.
// Throwaway gateways (tests) leave the real port alone unless given one.
const ROJO_MANAGER_PORT = process.env.STUDIO_GATEWAY_ROJO_PORT != null
  ? Number(process.env.STUDIO_GATEWAY_ROJO_PORT)
  : process.env.STUDIO_GATEWAY_SKIP_IMPORT === "1" ? 0 : gateway.rojo.settings.managerPort;
const rojoManagerApp = express();
rojoManagerApp.use(guardRequests);
rojoManagerApp.use("/api", gateway.rojo.router);
let rojoManagerServer = null;
let rojoManagerRetry = null;
let rojoManagerWarned = false;
function listenRojoManager() {
  if (draining || ROJO_MANAGER_PORT <= 0) return;
  const server = rojoManagerApp.listen(ROJO_MANAGER_PORT, "127.0.0.1");
  server.on("listening", () => {
    rojoManagerServer = server;
    gateway.log({ type: "rojo", message: `Rojo plugin API on http://127.0.0.1:${ROJO_MANAGER_PORT}` });
  });
  server.on("error", (e) => {
    if (!rojoManagerWarned) gateway.log({ type: "rojo", level: "warn", message: `port ${ROJO_MANAGER_PORT} is busy (${e.code || e.message}); is the old Rojo Multiplex app still running? Retrying every 10s.` });
    rojoManagerWarned = true;
    rojoManagerRetry = setTimeout(listenRojoManager, 10_000);
    rojoManagerRetry.unref?.();
  });
}
if (process.env.STUDIO_GATEWAY_NO_ROJO !== "1") {
  gateway.rojo.start().catch((e) => gateway.log({ type: "rojo", level: "error", message: `could not start Rojo projects: ${e.message}` }));
  listenRojoManager();
}

gateway.updates.start();
if (process.env.STUDIO_GATEWAY_NO_DEVICES !== "1") {
  gateway.devices.start().catch((e) => gateway.log({ type: "devices", level: "error", message: `could not start devices: ${e.message}` }));
}

const DRAIN_MS = 90_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Stop taking work and let what is running finish: long-polls answer now,
// tool calls and uploads already under way complete, for up to drainMs.
async function drain(drainMs) {
  draining = true;
  clearInterval(testCopySweep);
  clearTimeout(testCopyFirstSweep);
  httpServer.close();
  gateway.assets.drain();
  gateway.playtests.drain();
  gateway.launcher.drain();
  // Warm run_playtest copies close with the gateway, not ten minutes later.
  await Promise.race([gateway.scriptedPlaytests.shutdown().catch(() => {}), sleep(15_000)]);
  const busy = () => inflight + gateway.activeCalls.size + gateway.assets.busy();
  const deadline = Date.now() + drainMs;
  if (busy()) gateway.log({ type: "gateway", message: `draining: waiting for ${inflight} request(s), ${gateway.activeCalls.size} tool call(s), ${gateway.assets.busy()} upload(s)` });
  while (busy() && Date.now() < deadline) await sleep(100);
  if (busy()) gateway.log({ type: "gateway", message: `drain gave up after ${Math.round(drainMs / 1000)}s with ${inflight} request(s) and ${gateway.assets.busy()} upload(s) still running` });
}

let shutdownPromise = null;
// unpublish: take the relay off the tailnet. A restart behind the doorway
// keeps it published, because the doorway still answers on that port.
export function shutdown(exitProcess = !EMBEDDED, { drainMs = DRAIN_MS, unpublish = true } = {}) {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    await drain(drainMs);
    relayServer.close();
    if (unpublish) gateway.unpublishTransferNetwork();
    gateway.assets.shutdown();
    gateway.playtests.shutdown();
    gateway.launcher.shutdown();
    gateway.signIn.shutdown();
    gateway.videoCapture.shutdown();
    gateway.health.shutdown();
    clearTimeout(rojoManagerRetry);
    rojoManagerServer?.close();
    // A restart leaves the Rojo servers running for the next process to adopt.
    await gateway.rojo.shutdown({ quit: unpublish });
    await gateway.devices.shutdown({ quit: unpublish });
    gateway.updates.shutdown();
    await Promise.all([...gateway.backends.values()].map((rt) => gateway.stop(rt, true)));
    if (exitProcess) process.exit(0);
  })();
  return shutdownPromise;
}
if (!EMBEDDED) {
  // The first signal drains; a second one means "now".
  const onSignal = () => { if (shutdownPromise) process.exit(1); void shutdown(true); };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
}
