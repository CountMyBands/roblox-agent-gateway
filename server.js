import express from "express";
import crypto from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// A packaged desktop app is installed in a read-only location. Keep mutable
// state in Electron's userData directory while retaining the project folder
// layout for `npm run server` and development.
const DATA_ROOT = process.env.STUDIO_GATEWAY_DATA_DIR
  ? path.resolve(process.env.STUDIO_GATEWAY_DATA_DIR)
  : ROOT;
const CONFIG_PATH = path.join(DATA_ROOT, "config.json");
const CACHE_DIR = path.join(DATA_ROOT, "cache");
const LOG_DIR = path.join(DATA_ROOT, "logs");
const LOG_PATH = path.join(LOG_DIR, "gateway.log");
const CALL_TIMEOUT = 10 * 60 * 1000;
const ORDINARY_CALL_TIMEOUT = 90 * 1000;
const STUDIO_TIMEOUT = 30 * 1000;
const RING_SIZE = 500;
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

// Resolve a dot path such as game.Workspace.House inside Studio. Shared by
// every gateway-run Luau script.
const LUAU_RESOLVE_PATH = String.raw`
local function resolvePath(rawPath)
	local text = tostring(rawPath or ""):gsub("^%s+", ""):gsub("%s+$", "")
	if text == "" or text == "game" then return game end
	local parts = {}
	for token in text:gmatch("[^%.]+") do table.insert(parts, token) end
	local index = 1
	if parts[1] == "game" then index = 2 end
	local current = game
	while index <= #parts do
		local name = parts[index]
		local nextInstance = current:FindFirstChild(name)
		if not nextInstance and current == game then
			local ok, service = pcall(function() return game:GetService(name) end)
			if ok then nextInstance = service end
		end
		if not nextInstance then
			return nil, ("'%s' has no child '%s' (while resolving %s)"):format(current:GetFullName(), name, text)
		end
		current = nextInstance
		index += 1
	end
	return current
end
`;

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
const LUAU_UPLOAD = String.raw`
local BASE_URL = __BASE_URL__
local TOKEN = __TOKEN__
local PATHS = __PATHS__
local LABEL = __LABEL__
${LUAU_HELPERS}
local instances, names = {}, {}
for _, rawPath in ipairs(PATHS) do
	local instance, problem = resolvePath(rawPath)
	if not instance then return "TRANSFER_ERROR: " .. problem end
	if instance == game or instance.Parent == game then
		return "TRANSFER_ERROR: '" .. rawPath .. "' is a service or the DataModel; only creatable instances can be serialized."
	end
	table.insert(instances, instance)
	table.insert(names, instance:GetFullName() .. " (" .. instance.ClassName .. ")")
end
if #instances == 0 then return "TRANSFER_ERROR: no instance paths were given." end
local okSer, bytes = pcall(function() return SerializationService:SerializeInstancesAsync(instances) end)
if not okSer then return "TRANSFER_ERROR: SerializeInstancesAsync failed: " .. tostring(bytes) end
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
return HttpService:JSONEncode({ status = "uploaded", key = meta.key, bytes = buffer.len(bytes), count = #instances, instances = names, expiresAt = meta.expiresAt })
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

// Run inside the Studio that holds the KeyframeSequences: upload each one as
// an Animation asset with AssetService:CreateAssetAsync (plugin context, no
// prompt) and report the resulting ids. Nothing but ids and names comes back.
const LUAU_CREATE_ANIMATION = String.raw`--[[gateway:upload-animation]]
local PATHS = __PATHS__
local NAME = __NAME__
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
if NAME ~= "" and #sequences > 1 then return "UPLOAD_ERROR: 'name' can only be used when uploading a single KeyframeSequence; each of the " .. #sequences .. " sequences is named after itself otherwise." end
local results, uploaded, failed = {}, 0, 0
for _, entry in ipairs(sequences) do
	local params = {
		Name = NAME ~= "" and NAME or entry.instance.Name,
		Description = DESCRIPTION,
		CreatorType = GROUP_ID and Enum.AssetCreatorType.Group or Enum.AssetCreatorType.User,
	}
	if GROUP_ID then params.CreatorId = GROUP_ID end
	local ok, status, assetId = pcall(function()
		return AssetService:CreateAssetAsync(entry.instance, Enum.AssetType.Animation, params)
	end)
	local item = { path = entry.path, sequence = entry.instance.Name, name = params.Name }
	if ok and status == Enum.CreateAssetResult.Success and assetId then
		item.ok = true
		item.assetId = tonumber(assetId) or tostring(assetId)
		item.assetUrl = "rbxassetid://" .. tostring(assetId)
		uploaded += 1
	else
		item.ok = false
		if not ok then
			item.error = tostring(status)
		else
			item.result = tostring(status)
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
	results = results,
})
`;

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
${LUAU_HELPERS}
${LUAU_BASE64}
local instances, names = {}, {}
for _, rawPath in ipairs(PATHS) do
	local instance, problem = resolvePath(rawPath)
	if not instance then return "TRANSFER_ERROR: " .. problem end
	if instance == game or instance.Parent == game then
		return "TRANSFER_ERROR: '" .. rawPath .. "' is a service or the DataModel; only creatable instances can be serialized."
	end
	table.insert(instances, instance)
	table.insert(names, instance:GetFullName() .. " (" .. instance.ClassName .. ")")
end
if #instances == 0 then return "TRANSFER_ERROR: no instance paths were given." end
local okSer, bytes = pcall(function() return SerializationService:SerializeInstancesAsync(instances) end)
if not okSer then return "TRANSFER_ERROR: SerializeInstancesAsync failed: " .. tostring(bytes) end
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
return HttpService:JSONEncode({ status = "staged", key = KEY, bytes = buffer.len(bytes), encodedLength = #encoded, chunks = chunks, count = #instances, instances = names })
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

const luauString = (value) => JSON.stringify(String(value ?? ""));
const luauStringList = (values) => "{" + values.map(luauString).join(", ") + "}";
const fillLuau = (template, values) => template.replace(/__([A-Z_]+)__/g, (match, name) => Object.hasOwn(values, name) ? values[name] : match);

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
    // Remove the legacy global route if this config was written by an older
    // gateway. It is intentionally not consulted for agent tool calls.
    // Legacy on-demand fields are ignored: every machine stays connected and
    // auto-reconnects, exactly like the local Windows backend.
    let legacy = false;
    for (const backend of this.config.backends || []) {
      for (const key of ["onDemand", "idleMinutes"]) if (Object.hasOwn(backend, key)) { delete backend[key]; legacy = true; }
    }
    if (legacy) writeConfig(this.config);
    if (Object.hasOwn(this.config, "activeStudio")) {
      delete this.config.activeStudio;
      writeConfig(this.config);
    }
    this.backends = new Map();
    this.activity = [];
    this.activeCalls = new Map();
    this.nextCallId = 1;
    this.startedAt = Date.now();
    // Routing is explicit and stateless at the gateway boundary. Every
    // Studio-bound tool call carries target_studio_id ("machine:id"). The
    // downstream Studio MCP process still has a mutable active-studio pointer,
    // so calls are serialized per backend while the gateway pins then invokes.
    this.lastStudios = new Map(); // backend name -> latest parsed studio list
    // Studio-to-Studio transfer relay: opaque .rbxm bytes parked on disk, keyed
    // by a random id, guarded by a per-install token that the gateway itself
    // injects into the Luau it runs in each Studio.
    this.config.transfer = { ...(this.config.transfer || {}) };
    this.config.transfer.port ||= (Number(this.config.port) || 4747) + 3;
    if (!this.config.transfer.token) { this.config.transfer.token = crypto.randomBytes(24).toString("hex"); writeConfig(this.config); }
    this.transfers = new TransferStore(TRANSFER_DIR);
    this.transferPublicUrl = this.config.transfer.publicUrl || null;
    this.transferTailscale = this.config.transfer.tailscale === false ? "disabled" : "pending";
    for (const backend of this.config.backends) this.addRuntime(backend);
  }

  transferLocalUrl() { return `http://127.0.0.1:${this.config.transfer.port}`; }
  backendIsRemote(rt) { return rt.config.remote === true || /(^|[\\/])ssh(\.exe)?$/i.test(String(rt.config.command || "")); }
  // The URL a Studio on this backend's machine must use to reach the relay.
  transferUrlFor(rt) {
    if (rt.config.transferUrl) return rt.config.transferUrl;
    if (!this.backendIsRemote(rt)) return this.transferLocalUrl();
    return this.transferPublicUrl;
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
      machines: this.enabledBackends().map((rt) => ({ name: rt.config.name, remote: this.backendIsRemote(rt), transferUrl: this.transferUrlFor(rt) })),
    };
  }

  // Run one of the transfer scripts in a Studio through its own execute_luau
  // and parse the small JSON report it returns. The serialized payload itself
  // travels Studio -> gateway -> Studio over HTTP and never enters a result.
  async runTransferLuau(targetStudioId, template, values) {
    const target = this.parseTargetStudioId(targetStudioId);
    if (target.problem) return { error: target.problem };
    const baseUrl = this.transferUrlFor(target.rt);
    if (!baseUrl) return { error: `Machine '${target.machine}' is remote but the gateway has no address it can reach the relay at. Set transfer.publicUrl (or transferUrl on that backend) in config.json, or make sure Tailscale is running on this PC.` };
    return this.runLuauReport(target, template, { BASE_URL: luauString(baseUrl), TOKEN: luauString(this.config.transfer.token), ...values }, "TRANSFER_ERROR:");
  }

  // Run a gateway Luau template in a Studio (Edit mode) and parse the JSON
  // report it returns. A line starting with errorPrefix is a script-level
  // failure and comes back as { error }.
  async runLuauReport(target, template, values, errorPrefix) {
    const code = fillLuau(template, values);
    const result = await this.callUnified("execute_luau", { target_studio_id: target.fullId, datamodel_type: "Edit", code });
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

  async transferCheck(targetStudioId) {
    const outcome = await this.runTransferLuau(targetStudioId, LUAU_CHECK, {});
    if (outcome.error) return { target: targetStudioId, ok: false, error: outcome.error };
    return { target: targetStudioId, ...outcome.report };
  }

  // Only a missing SerializationService (or a failed probe) blocks a transfer.
  // HttpService problems just switch that Studio to the inline mode; the
  // check report says why so the agent (and user) can see it.
  checkProblems(check) {
    if (check.error) return check.error;
    if (!check.serializationService) return `${check.target}: SerializationService is not available in this Studio (update Roblox Studio).`;
    return null;
  }
  describeCheck(check) {
    if (check.error || !check.serializationService) return check;
    const reasons = [];
    if (check.networkCapability === false) reasons.push("execute_luau in this Studio has no Network capability (HttpService cannot be used at all)");
    else {
      if (!check.httpEnabled && !check.canToggleHttp) reasons.push("HttpService is disabled for the place and could not be enabled from the plugin context (Game Settings > Security > Allow HTTP Requests)");
      if (check.gatewayReachable !== true) reasons.push(`this Studio could not reach the gateway relay at ${check.gatewayUrl}: ${check.gatewayError || `HTTP ${check.gatewayStatus}`}`);
    }
    return {
      ...check,
      modeReason: check.mode === "http"
        ? "HttpService works here: bytes go Studio <-> gateway relay over HTTP."
        : `Inline mode: ${reasons.join("; ") || "HttpService unusable"}. Bytes ride base64-chunked inside execute_luau (slower, still never in agent context).`,
    };
  }

  async inlineCopy(target, paths, label) {
    const key = crypto.randomBytes(8).toString("hex");
    const begin = await this.runTransferLuau(target, LUAU_INLINE_COPY_BEGIN, { KEY: luauString(key), PATHS: luauStringList(paths), CHUNK: String(INLINE_COPY_CHUNK) });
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
    return { report: { status: "uploaded", key: meta.key, bytes: meta.bytes, count: begin.report.count, instances: begin.report.instances, expiresAt: meta.expiresAt, chunks: begin.report.chunks } };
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
    const json = (value, isError = false) => textResult(JSON.stringify(value, null, 2), isError);
    const source = String(args.target_studio_id || "").trim();
    if (!source) return textResult("copy_instance requires target_studio_id (the SOURCE Studio, machine-prefixed, from list_roblox_studios).", true);
    const paths = Array.isArray(args.instance_paths) ? args.instance_paths.map((p) => String(p).trim()).filter(Boolean) : [];
    if (!paths.length && args.check_only !== true) return textResult("copy_instance requires instance_paths, e.g. [\"game.Workspace.House\"] (full DataModel paths of creatable instances; services cannot be copied). Pass check_only: true to only run the HttpService/SerializationService preflight.", true);
    const check = await this.transferCheck(source);
    const problem = this.checkProblems(check);
    if (problem) return json({ ok: false, stage: "preflight", check, problem }, true);
    const described = this.describeCheck(check);
    if (args.check_only === true) return json({ ok: true, stage: "preflight", mode: check.mode, check: described, note: `This Studio can copy (${check.mode} mode). Call copy_instance again with instance_paths.` });
    const label = String(args.label || paths.join(", ")).slice(0, 200);
    const up = check.mode === "http"
      ? await this.runTransferLuau(source, LUAU_UPLOAD, { PATHS: luauStringList(paths), LABEL: luauString(label) })
      : await this.inlineCopy(source, paths, label);
    if (up.error) return json({ ok: false, stage: "copy", mode: check.mode, check: described, error: up.error }, true);
    this.log({ type: "transfer", targetStudioId: source, message: `copied ${up.report.count} instance(s), ${up.report.bytes} bytes, key ${up.report.key} (${check.mode})` });
    return json({
      ok: true, stage: "copied", mode: check.mode, key: up.report.key, count: up.report.count, bytes: up.report.bytes, instances: up.report.instances, expiresAt: up.report.expiresAt, check: described,
      next: `Call paste_instance with target_studio_id = the DESTINATION Studio (key '${up.report.key}', or omit key to paste the latest copy) within ${TRANSFER_TTL_MS / 3600000} hours.`,
    });
  }

  // paste_instance: fetch a parked copy into the destination Studio, parent it,
  // and (by default) delete it from the relay.
  async toolPasteInstance(args = {}) {
    const json = (value, isError = false) => textResult(JSON.stringify(value, null, 2), isError);
    const pending = this.transfers.list();
    if (args.discard === true) {
      const key = String(args.key || "").trim();
      if (!TRANSFER_KEY.test(key)) return textResult("discard: true requires the key of the copy to delete (pending keys are listed in gateway_status under transfer).", true);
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
    if (problem) return json({ ok: false, stage: "preflight", check, problem }, true);
    const described = this.describeCheck(check);
    if (args.check_only === true) return json({ ok: true, stage: "preflight", mode: check.mode, check: described, pending: pending.map(({ key, name, bytes, createdAt }) => ({ key, name, bytes, createdAt })), note: `This Studio can paste (${check.mode} mode). Call paste_instance again with a key (or none for the latest copy).` });
    const parentPath = args.destination_parent || "game.Workspace";
    const keep = args.keep === true;
    let down;
    if (check.mode === "http") {
      down = await this.runTransferLuau(destination, LUAU_DOWNLOAD, { KEY: luauString(key), PARENT_PATH: luauString(parentPath), KEEP: keep ? "true" : "false" });
    } else {
      down = await this.inlinePaste(destination, key, parentPath);
      if (!down.error) { down.report.kept = keep; down.report.deletedFromGateway = keep ? false : this.transfers.delete(key); }
    }
    if (down.error) return json({ ok: false, stage: "paste", mode: check.mode, key, check: described, error: down.error, note: `The copy is still parked under key '${key}'; fix the destination problem and paste again, or discard it.` }, true);
    this.log({ type: "transfer", targetStudioId: destination, message: `pasted key ${key} into ${down.report.parent} (${check.mode})` });
    return json({ ok: true, stage: "pasted", mode: check.mode, key, count: down.report.count, bytes: down.report.bytes, parent: down.report.parent, instances: down.report.instances, deletedFromGateway: down.report.deletedFromGateway, kept: down.report.kept, check: described });
  }

  // upload_animation: publish KeyframeSequences from a Studio as Animation
  // assets through AssetService:CreateAssetAsync. Runs entirely inside the
  // target Studio under the account logged into it; only ids come back.
  async toolUploadAnimation(args = {}) {
    const json = (value, isError = false) => textResult(JSON.stringify(value, null, 2), isError);
    const studio = String(args.target_studio_id || "").trim();
    if (!studio) return textResult("upload_animation requires target_studio_id (machine-prefixed, from list_roblox_studios) of the Studio that holds the KeyframeSequence.", true);
    const paths = [];
    if (typeof args.instance_path === "string" && args.instance_path.trim()) paths.push(args.instance_path.trim());
    if (Array.isArray(args.instance_paths)) for (const p of args.instance_paths) if (String(p).trim()) paths.push(String(p).trim());
    if (!paths.length) return textResult("upload_animation requires instance_path (or instance_paths) pointing at KeyframeSequence instances, e.g. \"game.Workspace.Rig.AnimSaves.Walk\". The Animation Editor's Save creates them under <Rig>.AnimSaves.", true);
    const target = this.parseTargetStudioId(studio);
    if (target.problem) return textResult(`upload_animation requires explicit stateless routing. ${target.problem}`, true);
    const name = String(args.name || "").trim();
    if (name && paths.length > 1) return textResult("upload_animation: 'name' only applies when uploading a single KeyframeSequence. Omit it to name each asset after its KeyframeSequence.", true);
    const description = String(args.description ?? "Uploaded via Studio MCP Gateway").trim();
    let groupId = null;
    if (args.group_id !== undefined && args.group_id !== null && String(args.group_id).trim() !== "") {
      if (!/^\d+$/.test(String(args.group_id).trim())) return textResult(`upload_animation: group_id must be a numeric Roblox group id, got '${args.group_id}'.`, true);
      groupId = String(args.group_id).trim();
    }
    const run = await this.runLuauReport(target, LUAU_CREATE_ANIMATION, {
      PATHS: luauStringList(paths), NAME: luauString(name), DESCRIPTION: luauString(description), GROUP_ID: groupId ?? "nil",
    }, "UPLOAD_ERROR:");
    if (run.error) return json({ ok: false, stage: "upload", target: target.fullId, error: run.error }, true);
    const report = run.report;
    const ok = report.failed === 0;
    this.log({ type: "upload", targetStudioId: target.fullId, message: `upload_animation: ${report.uploaded}/${report.total} uploaded as ${report.creatorType}${groupId ? ` ${groupId}` : ""}${ok ? "" : ` (${report.failed} failed)`}` });
    return json({
      ok, stage: "uploaded", target: target.fullId, place: report.place, placeId: report.placeId,
      creatorType: report.creatorType, creatorId: report.creatorId ?? null,
      total: report.total, uploaded: report.uploaded, failed: report.failed, results: report.results,
      note: ok
        ? "Use each assetUrl as Animation.AnimationId. Animation assets cannot be deleted, only archived on the Creator Dashboard."
        : "Some uploads failed; see results[].error. Typical causes: Studio is not logged in, the account lacks upload rights for the group, moderation rejected the name, or the place is not published.",
    }, !ok && report.uploaded === 0);
  }

  label(rt) { return rt.config.label || rt.config.name; }
  enabledBackends() { return [...this.backends.values()].filter((rt) => rt.config.enabled !== false); }
  machinesSummary() { return this.enabledBackends().map((rt) => `'${rt.config.name}' = ${this.label(rt)} [${rt.state}]`).join(", "); }

  log(entry) {
    const item = { timestamp: now(), ...entry };
    this.activity.push(item);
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
      assertedStudio: null, verifiedAt: 0, inFlight: 0, queued: 0, setActiveBroken: false,
      routeTail: Promise.resolve(),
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
        const client = new Client({ name: `studio-mcp-gateway-${rt.config.name}`, version: "1.1.0" });
        const transport = new StdioClientTransport({
          command: rt.config.command,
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
        // A fresh backend process has no active-studio pointer - force re-pinning.
        rt.assertedStudio = null;
        rt.verifiedAt = 0;
        rt.setActiveBroken = false; // re-probe: an updated proxy may have fixed it
        rt.tools = await listToolsLenient(client, 30000);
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
    if (client) await client.close().catch(() => {});
  }

  async restart(name) {
    const rt = this.backends.get(name);
    if (!rt) throw new Error(`Unknown backend: ${name}`);
    if (rt.config.enabled === false) throw new Error(`Backend ${name} is disabled`);
    await this.stop(rt);
    rt.backoff = 1000;
    return this.connect(rt);
  }

  async renameBackend(oldName, newName) {
    const rt = this.backends.get(oldName);
    if (!rt) throw new Error(`Unknown backend: ${oldName}`);
    if (!safeName(newName)) throw new Error("Name must use only letters, numbers, or hyphens (no underscores)." );
    if (newName === oldName) return rt;
    if (this.backends.has(newName)) throw new Error(`Backend name '${newName}' already exists.`);
    if (rt.inFlight > 0 || rt.queued > 0) throw new Error(`Backend '${oldName}' has active or queued tool calls. Wait for them to finish before renaming it.`);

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
    if (this.lastStudios.has(oldName)) {
      this.lastStudios.set(newName, this.lastStudios.get(oldName));
      this.lastStudios.delete(oldName);
    }
    for (const entry of this.activity) if (entry.backend === oldName) entry.backend = newName;
    this.save();
    this.log({ type: "backend", backend: newName, message: `renamed from ${oldName}` });
    return rt;
  }

  async withBackendRouteLock(rt, callback) {
    const previous = rt.routeTail;
    let release;
    rt.routeTail = new Promise((resolve) => { release = resolve; });
    rt.queued++;
    await previous.catch(() => {});
    rt.queued--;
    try { return await callback(); }
    finally { release(); }
  }

  async callOnBackend(rt, tool, args, timeout = CALL_TIMEOUT, retryTransport = true) {
    if (rt.state !== "connected") await this.connect(rt).catch(() => {});
    if (!rt.client) throw new Error(rt.lastError || "backend is unavailable");
    rt.inFlight++;
    try {
      try {
        return await rt.client.callTool({ name: tool, arguments: args || {} }, undefined, { timeout, maxTotalTimeout: timeout });
      } catch (first) {
        if (!retryTransport) throw first;
        await this.restart(rt.config.name);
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

  async listStudiosMerged() {
    const studios = [];
    const problems = [];
    await Promise.all(this.enabledBackends().map(async (rt) => {
      const machine = rt.config.name;
      try {
        const result = await this.callOnBackend(rt, "list_roblox_studios", {}, STUDIO_TIMEOUT);
        if (result.isError) { problems.push(`${machine} (${this.label(rt)}): ${textOf(result)}`); return; }
        const parsed = this.parseStudios(result);
        if (!parsed) { problems.push(`${machine} (${this.label(rt)}): could not parse studio list`); return; }
        this.lastStudios.set(machine, parsed);
        for (const s of parsed) studios.push({
          machine,
          machineLabel: this.label(rt),
          rawId: String(s.id),
          rawName: s.name ?? String(s.id),
          backendPinned: rt.assertedStudio != null && String(rt.assertedStudio) === String(s.id),
          backendReportedActive: !!s.active,
        });
      } catch (e) {
        problems.push(`${machine} (${this.label(rt)}): ${errorText(e)}`);
      }
    }));
    return { studios, problems };
  }

  async toolListStudios() {
    const { studios, problems } = await this.listStudiosMerged();
    const payload = {
      note: "Stateless routing: copy a studio's full machine-prefixed id (for example 'mac:1234-...') into target_studio_id on EVERY Studio-bound tool call. Different agents may safely use different targets.",
      machines: this.enabledBackends().map((rt) => ({ name: rt.config.name, label: this.label(rt), state: rt.state })),
      studios: studios.map((s) => ({
        id: `${s.machine}:${s.rawId}`,
        target_studio_id: `${s.machine}:${s.rawId}`,
        name: `${s.rawName} [${s.machine}]`,
        machine: s.machine,
        machineLabel: s.machineLabel,
        backendPinned: s.backendPinned,
        backendReportedActive: s.backendReportedActive,
      })),
    };
    if (problems.length) payload.problems = problems;
    return textResult(JSON.stringify(payload, null, 2));
  }

  async toolSetActiveStudio(args) {
    const raw = String(args?.studio_id ?? "").trim();
    if (!raw) return textResult("set_active_studio requires studio_id (machine-prefixed, from list_roblox_studios).", true);
    const target = this.parseTargetStudioId(raw);
    if (target.problem) return textResult(target.problem, true);
    return this.withBackendRouteLock(target.rt, async () => {
      if (this.backendIsStateless(target.rt)) {
        // Nothing to pin - validate the target against the live studio list.
        const listResult = await this.callOnBackend(target.rt, "list_roblox_studios", {}, STUDIO_TIMEOUT);
        const studios = listResult.isError ? null : this.parseStudios(listResult);
        if (!studios) return textResult(`Could not validate '${target.fullId}': studio list on machine '${target.machine}' is unavailable (${listResult.isError ? textOf(listResult) : "unparseable"}).`, true);
        this.lastStudios.set(target.machine, studios);
        if (!studios.some((s) => String(s.id) === target.studioId)) {
          return textResult(`Studio '${target.fullId}' is not open on machine '${target.machine}'. Call list_roblox_studios and pick an open studio.`, true);
        }
      } else {
        const pinProblem = await this.pinTargetStudio(target.rt, target.studioId, target.fullId);
        if (pinProblem) return pinProblem;
      }
      const known = (this.lastStudios.get(target.machine) || []).find((s) => String(s.id) === target.studioId);
      return textResult(`Validated target_studio_id '${target.fullId}'${known?.name ? ` (${known.name})` : ""}. This gateway is stateless: pass target_studio_id='${target.fullId}' on EVERY subsequent Studio-bound tool call. This selection is not stored for the agent.`);
    });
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

  // Roblox Studio MCP builds from Aug 2026 are natively stateless: they have no
  // set_active_studio tool and instead take a per-call studio_id argument.
  backendIsStateless(rt) {
    return rt.tools.length > 0 && !rt.tools.some((tool) => tool.name === "set_active_studio");
  }

  async pinTargetStudio(rt, studioId, fullId) {
    // Natively stateless proxy: studio_id travels with every forwarded call,
    // so there is nothing to pin (and no set_active_studio to call).
    if (this.backendIsStateless(rt)) return null;
    // Same target pinned moments ago - skip the redundant round trip.
    if (rt.assertedStudio === studioId && Date.now() - rt.verifiedAt < 5000) return null;
    if (!rt.setActiveBroken) {
      const result = await this.callOnBackend(rt, "set_active_studio", { studio_id: studioId }, STUDIO_TIMEOUT);
      if (!result.isError) {
        rt.assertedStudio = studioId;
        rt.verifiedAt = Date.now();
        this.log({ type: "routing", backend: rt.config.name, targetStudioId: fullId, message: `pinned target ${fullId}` });
        return null;
      }
      const failure = textOf(result);
      // Roblox Studio MCP builds from Aug 2026 advertise set_active_studio in
      // tools/list but no longer handle it at the proxy layer - the call falls
      // through into Studio and fails with "Tool (handler) not found". Detect
      // that once and stop calling it (it also spams Studio's output log).
      if (!/tool (handler )?not found/i.test(failure)) {
        return textResult(`Could not route to target_studio_id '${fullId}': ${failure}`, true);
      }
      rt.setActiveBroken = true;
      this.log({ type: "backend", backend: rt.config.name, message: "proxy no longer handles set_active_studio - falling back to list-verified routing" });
    }
    // Fallback: verify the target against the live studio list and only proceed
    // when routing is unambiguous (single studio, or the proxy already reports
    // the target as its active studio).
    const listResult = await this.callOnBackend(rt, "list_roblox_studios", {}, STUDIO_TIMEOUT);
    const studios = listResult.isError ? null : this.parseStudios(listResult);
    if (!studios) return textResult(`Could not route to target_studio_id '${fullId}': the studio list on machine '${rt.config.name}' is unavailable (${listResult.isError ? textOf(listResult) : "unparseable"}).`, true);
    this.lastStudios.set(rt.config.name, studios);
    const target = studios.find((s) => String(s.id) === studioId);
    if (!target) return textResult(`Target studio '${fullId}' is no longer open on machine '${rt.config.name}'. Call list_roblox_studios and pick an open studio.`, true);
    if (studios.length === 1 || target.active) {
      rt.assertedStudio = studioId;
      rt.verifiedAt = Date.now();
      return null;
    }
    const activeStudio = studios.find((s) => s.active);
    return textResult(`Machine '${rt.config.name}' (${this.label(rt)}) is running a Roblox Studio MCP build whose instance switching is broken (set_active_studio is advertised but unhandled), and ${studios.length} studios are open, so '${fullId}' cannot be targeted reliably. ${activeStudio ? `The proxy currently targets '${rt.config.name}:${activeStudio.id}' (${activeStudio.name}) - use that target_studio_id, or` : "Ask the user to"} close the other Studio windows on that machine.`, true);
  }

  async callOnTarget(rt, target, name, args) {
    const run = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const pinProblem = await this.pinTargetStudio(rt, target.studioId, target.fullId);
        if (pinProblem) return pinProblem;
        try {
          // Retry the whole pin+call transaction, never the tool by itself: a
          // backend restart clears its active-studio pointer.
          const timeout = LONG_RUNNING_TOOLS.has(name) ? CALL_TIMEOUT
            : MODE_TRANSITION_TOOLS.has(name) ? TRANSITION_TIMEOUT
            : ORDINARY_CALL_TIMEOUT;
          return await this.callOnBackend(rt, name, args, timeout, false);
        } catch (e) {
          // A timeout means the request itself may still be running downstream.
          // Kill/reconnect that backend to clear it, but do not repeat the same
          // potentially expensive or mutating operation.
          if (/timed?\s*out|timeout/i.test(errorText(e))) {
            if (MODE_TRANSITION_TOOLS.has(name)) {
              // Deliberately NOT restarting: that would kill the play session
              // and disconnect every studio on this machine.
              return textResult(`'${name}' did not respond within ${Math.round(TRANSITION_TIMEOUT / 60000)} minutes, but the transition may still be completing in Studio. The backend was left running. Poll get_studio_state on '${target.fullId}' until the datamodel you need appears; do NOT re-send '${name}'.`, true);
            }
            await this.restart(rt.config.name).catch(() => {});
            throw new Error(`Tool '${name}' timed out after ${LONG_RUNNING_TOOLS.has(name) ? "10 minutes" : "90 seconds"}; the backend was restarted and the call was not repeated.`);
          }
          if (attempt > 0) throw e;
          await this.restart(rt.config.name);
        }
      }
    };
    // New Studio proxies route by a studio_id argument on every request. They
    // have no shared active-studio pointer, so serializing them needlessly makes
    // one slow tool block every other agent on the machine.
    if (this.backendIsStateless(rt)) return run();
    return this.withBackendRouteLock(rt, run);
  }

  // After start_stop_play succeeds, Studio needs a while to bring the play
  // (or edit) datamodel up. Poll get_studio_state until it is actually usable
  // so agents get one clean "ready" result instead of a window of
  // "Target is not reachable" errors to spam through.
  async waitForPlayTransition(rt, target, isStart) {
    const stateTool = rt.tools.find((tool) => tool.name === "get_studio_state");
    if (!stateTool) return null;
    const stateArgs = {};
    if (stateTool.inputSchema?.properties?.studio_id) stateArgs.studio_id = target.studioId;
    const deadline = Date.now() + 100000;
    let lastText = "";
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      try {
        const state = await this.callOnBackend(rt, "get_studio_state", stateArgs, STUDIO_TIMEOUT, false);
        lastText = textOf(state);
        if (!state.isError && lastText) {
          const hasPlay = /server|client/i.test(lastText);
          const hasEdit = /edit/i.test(lastText);
          if (isStart && hasPlay) return `Play mode is READY - get_studio_state reports: ${lastText.slice(0, 300)}`;
          if (!isStart && hasEdit && !hasPlay) return `Edit mode is READY - get_studio_state reports: ${lastText.slice(0, 300)}`;
        }
      } catch {}
    }
    return `Note: the transition is still settling after ~100s${lastText ? ` (latest get_studio_state: ${lastText.slice(0, 200)})` : ""}. Poll get_studio_state until the datamodel you need is available before running other tools; do NOT re-send start_stop_play.`;
  }

  async callUnified(name, args) {
    if (this.config.disabledTools.includes(name)) return textResult(`Tool '${name}' is disabled in Studio MCP Gateway.`, true);
    try {
      if (name === "list_roblox_studios") return await this.toolListStudios();
      if (name === "set_active_studio") return await this.toolSetActiveStudio(args);
      if (name === "copy_instance") return await this.toolCopyInstance(args);
      if (name === "paste_instance") return await this.toolPasteInstance(args);
      if (name === "upload_animation") return await this.toolUploadAnimation(args);
    } catch (e) {
      return textResult(`Gateway could not run '${name}': ${errorText(e)}`, true);
    }
    const target = this.parseTargetStudioId(args?.target_studio_id);
    if (target.problem) return textResult(`Tool '${name}' requires explicit stateless routing. ${target.problem}`, true);
    const rt = target.rt;
    if (!rt.tools.some((tool) => tool.name === name)) return textResult(`Tool '${name}' is not provided by machine '${target.machine}' (${this.label(rt)}). Choose a target_studio_id on a machine that provides it.`, true);
    if (this.config.disabledTools.includes(`${rt.config.name}:${name}`)) {
      return textResult(`Tool '${name}' is disabled on machine '${rt.config.name}' (${this.label(rt)}) in Studio MCP Gateway. Choose a target on another machine or enable the tool in the gateway dashboard.`, true);
    }
    const forwardedArgs = { ...(args || {}) };
    delete forwardedArgs.target_studio_id;
    // New-API proxies take the studio per call - inject it from the routing
    // target so agents only ever deal with target_studio_id.
    const backendTool = rt.tools.find((tool) => tool.name === name);
    if (backendTool?.inputSchema?.properties?.studio_id) forwardedArgs.studio_id = target.studioId;
    const started = Date.now();
    const callId = this.nextCallId++;
    const activeCall = { id: callId, backend: rt.config.name, targetStudioId: target.fullId, tool: name, startedAt: started };
    this.activeCalls.set(callId, activeCall);
    this.log({ type: "tool-start", ...activeCall });
    try {
      let result = await this.callOnTarget(rt, target, name, forwardedArgs);
      if (name === "start_stop_play" && result) {
        // Roblox answers an accepted start asynchronously with the error text
        // "Start play hasn't finished yet" - that is initiation, not failure.
        const asyncStart = result.isError && /Start play hasn't finished yet/i.test(textOf(result));
        if (!result.isError || asyncStart) {
          const readiness = await this.waitForPlayTransition(rt, target, forwardedArgs.is_start !== false);
          if (readiness && asyncStart && /READY/.test(readiness)) {
            result = textResult(`start_stop_play accepted; Studio reported the transition as in progress and the gateway waited for it. ${readiness}`);
          } else if (readiness) {
            result.content = [...(result.content || []), { type: "text", text: readiness }];
          }
        }
      }
      if (result?.isError && TRANSIENT_PLAY_ERRORS.test(textOf(result))) {
        result.content = [...(result.content || []), { type: "text", text: "TRANSIENT: Studio is mid play-mode transition. WAIT and poll get_studio_state on this target until the datamodel you need (Edit/Server/Client) is listed, instead of re-sending commands. Never re-send start_stop_play while a transition is in progress - it makes the window longer." }];
      }
      this.log({ type: "tool", backend: rt.config.name, targetStudioId: target.fullId, tool: name, durationMs: Date.now() - started, ok: !result.isError });
      return result;
    } catch (e) {
      const message = `Target '${target.fullId}' on machine '${rt.config.name}' (${this.label(rt)}) could not run '${name}': ${errorText(e)}`;
      this.log({ type: "tool", backend: rt.config.name, targetStudioId: target.fullId, tool: name, durationMs: Date.now() - started, ok: false, error: message });
      return textResult(message, true);
    } finally {
      this.activeCalls.delete(callId);
    }
  }

  tools() {
    const merged = new Map();
    for (const rt of this.enabledBackends()) {
      for (const tool of rt.tools) if (!merged.has(tool.name)) merged.set(tool.name, JSON.parse(JSON.stringify(tool)));
    }
    const machines = this.enabledBackends().map((rt) => `'${rt.config.name}' (${this.label(rt)})`).join(", ") || "none";
    const listTool = merged.get("list_roblox_studios");
    if (listTool) listTool.description = `List all open Roblox Studio instances across every connected machine: ${machines}. Copy the returned machine-prefixed id (for example 'win:<id>') into target_studio_id on EVERY subsequent Studio-bound tool call. Each agent can use a different target independently.`;
    const setTool = merged.get("set_active_studio");
    if (setTool) setTool.description = `Validate and temporarily pin a Roblox Studio target. Use the machine-prefixed studio_id from list_roblox_studios (for example 'mac:<id>'). This does NOT store routing for later calls: pass the same value as target_studio_id on EVERY Studio-bound tool call.`;
    for (const [name, tool] of merged) {
      if (name === "list_roblox_studios" || name === "set_active_studio") continue;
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
        description: "Required stateless routing target from list_roblox_studios, including the machine prefix (for example 'win:<id>'). Pass it on every call; selections are never inherited from another call or agent.",
      };
      schema.required = [...new Set([...(Array.isArray(schema.required) ? schema.required : []), "target_studio_id"])];
      tool.inputSchema = schema;
      tool.description = `STATELESS ROUTING: target_studio_id is required on every call. ${tool.description || ""}`.trim();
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
    return tools;
  }

  // Tools implemented by the gateway itself (not forwarded to any Studio).
  gatewayTools() {
    return [
      { name: "gateway_status", description: "Studio MCP Gateway diagnostics: stateless routing mode, machine connection states, last errors, and each backend's most recently pinned Studio.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
      { name: "gateway_restart", description: "Restart a machine's MCP backend process by name (names via gateway_status). Use when a machine shows as down or misbehaves.", inputSchema: { type: "object", properties: { backend: { type: "string", description: "Machine/backend name, e.g. 'win' or 'mac'" } }, required: ["backend"], additionalProperties: false } },
      {
        name: "copy_instance",
        description: "Step 1 of moving instances between two open Roblox Studios (same or different machines) WITHOUT the serialized data entering your context. Runs SerializationService:SerializeInstancesAsync inside the SOURCE Studio (target_studio_id) for the given DataModel paths and POSTs the .rbxm bytes to the gateway's relay; you get back a key, names, count and byte size only. Then call paste_instance on the destination. Automatically preflights the source Studio first (SerializationService present; HttpService enabled or enable-able from the plugin context - HttpEnabled is raised only for the request and restored - and the relay reachable from that machine). If HttpService is unusable there (e.g. the Studio's execute_luau sandbox lacks the Network capability) it falls back to an inline mode that chunks the bytes base64 through execute_luau itself - slower but still never in your context; the result reports mode and why. Pass check_only: true to run just that preflight. Anything creatable can be copied (models, folders, scripts, UI); services cannot. Studio must be in Edit mode. Copies expire after 6 hours; pending keys are listed in gateway_status.",
        inputSchema: {
          type: "object",
          properties: {
            target_studio_id: { type: "string", description: "The SOURCE Studio, machine-prefixed, from list_roblox_studios (e.g. 'win:<id>')." },
            instance_paths: { type: "array", items: { type: "string" }, description: "Full DataModel paths to copy, e.g. [\"game.Workspace.House\", \"game.ReplicatedStorage.Assets.Sword\"]. Each must be a creatable instance, not a service." },
            label: { type: "string", description: "Optional human label stored with the copy." },
            check_only: { type: "boolean", description: "Only run the HttpService/SerializationService/relay preflight on this Studio; copy nothing." },
          },
          required: ["target_studio_id"],
          additionalProperties: false,
        },
      },
      {
        name: "paste_instance",
        description: "Step 2 of moving instances between Studios: GETs a copy made by copy_instance from the gateway relay inside the DESTINATION Studio (target_studio_id), runs SerializationService:DeserializeInstancesAsync, parents the result under destination_parent (default game.Workspace) and deletes the relay copy (unless keep: true). Omit key to paste the most recent copy. Preflights the destination Studio first exactly like copy_instance, including the same inline fallback when HttpService is unusable there (pass check_only: true for just the preflight, which also lists pending copies). discard: true with a key deletes a pending copy without pasting. The serialized bytes never enter your context; only names, count and byte size come back.",
        inputSchema: {
          type: "object",
          properties: {
            target_studio_id: { type: "string", description: "The DESTINATION Studio, machine-prefixed, from list_roblox_studios (e.g. 'agent:<id>')." },
            key: { type: "string", description: "Key returned by copy_instance. Defaults to the latest pending copy." },
            destination_parent: { type: "string", description: "DataModel path in the destination that receives the instances. Default: game.Workspace." },
            keep: { type: "boolean", description: "Leave the copy on the gateway after a successful paste (default false = delete it), e.g. to paste it into several Studios." },
            check_only: { type: "boolean", description: "Only run the HttpService/SerializationService/relay preflight on this Studio and list pending copies; paste nothing." },
            discard: { type: "boolean", description: "With key: delete that pending copy from the gateway without pasting." },
          },
          required: [],
          additionalProperties: false,
        },
      },
      {
        name: "upload_animation",
        description: "Upload KeyframeSequence instances from an open Roblox Studio as Animation assets, directly and without a prompt, by running AssetService:CreateAssetAsync(sequence, Enum.AssetType.Animation, ...) inside that Studio. The upload happens under the Roblox account logged into that Studio (CreatorType User), or under a group when group_id is given (the account must have upload rights there). Point instance_path (one) or instance_paths (many) at KeyframeSequence instances - the Animation Editor saves them under <Rig>.AnimSaves.<Name>; passing a container instead fails and lists the KeyframeSequences it holds. Each asset is named after its KeyframeSequence unless name is given (single upload only). Returns per-sequence assetId / assetUrl (rbxassetid://...) to use as Animation.AnimationId, or the error. Studio must be in Edit mode. Animation assets cannot be deleted afterwards, only archived - confirm with the user before bulk uploads. Only animations are supported right now.",
        inputSchema: {
          type: "object",
          properties: {
            target_studio_id: { type: "string", description: "The Studio holding the KeyframeSequence(s), machine-prefixed, from list_roblox_studios (e.g. 'win:<id>')." },
            instance_path: { type: "string", description: "Full DataModel path of one KeyframeSequence, e.g. \"game.Workspace.Rig.AnimSaves.Walk\"." },
            instance_paths: { type: "array", items: { type: "string" }, description: "Full DataModel paths of several KeyframeSequences to upload in one call, each becoming its own Animation asset." },
            name: { type: "string", description: "Asset name for a single upload. Defaults to the KeyframeSequence's Name." },
            description: { type: "string", description: "Asset description. Defaults to 'Uploaded via Studio MCP Gateway'." },
            group_id: { type: "string", description: "Roblox group id that should own the animation(s). Omit to upload under the logged-in user." },
          },
          required: ["target_studio_id"],
          additionalProperties: false,
        },
      },
    ];
  }

  instructions() {
    return `Studio MCP Gateway bridges Roblox Studio on multiple machines into one shared, statelessly routed tool set. Machines: ${this.machinesSummary() || "none configured"}. REQUIRED WORKFLOW: (1) call list_roblox_studios to get machine-prefixed ids such as 'win:<id>' or 'mac:<id>'; (2) choose the intended Studio for your task; (3) pass that full id as target_studio_id on EVERY Studio-bound tool call. Never assume a target carries over from set_active_studio or from a previous call. Different agents may safely use different target_studio_id values: the gateway serializes pin-and-call operations per machine so they cannot redirect one another mid-call. set_active_studio only validates a target and does not create session state. Diagnose problems with gateway_status and recover a dead machine with gateway_restart. Opening or closing Studio windows is the user's job - if a target is not open, ask the user to open it. To move instances from one open Studio into another (any machines), use the gateway tools copy_instance (on the source) then paste_instance (on the destination); they relay SerializationService output through the gateway so the serialized bytes never enter your context, and both preflight HttpService/SerializationService on their Studio (check_only: true runs just that) - do NOT hand-roll SerializationService + HttpService scripts in execute_luau for this. To publish a KeyframeSequence (Animation Editor save under <Rig>.AnimSaves) as an Animation asset, use the gateway tool upload_animation (target_studio_id + instance_path); it runs AssetService:CreateAssetAsync inside that Studio under the logged-in account (or a group_id) and returns the rbxassetid - do not hand-roll CreateAssetAsync in execute_luau either.`;
  }

  status() {
    return {
      endpoint: `http://127.0.0.1:${this.config.port}/mcp`,
      startedAt: this.startedAt,
      routing: { mode: "explicit-per-call", targetArgument: "target_studio_id", serializedPerMachine: "legacy-stateful-only", statelessBackendsConcurrent: true },
      activeCalls: [...this.activeCalls.values()].map((call) => ({ ...call, durationMs: Date.now() - call.startedAt })),
      transfer: this.transferSummary(),
      backends: [...this.backends.values()].map((rt) => ({
        name: rt.config.name, label: this.label(rt), state: rt.state, enabled: rt.config.enabled !== false, pid: rt.pid,
        uptimeMs: rt.connectedAt ? Date.now() - rt.connectedAt : null, toolCount: rt.tools.length, lastError: rt.lastError,
        pinnedStudioId: rt.assertedStudio ? `${rt.config.name}:${rt.assertedStudio}` : null, inFlight: rt.inFlight, queued: rt.queued,
        command: rt.config.command, args: rt.config.args || [], env: rt.config.env || {},
      })),
    };
  }

  save() { this.config.backends = [...this.backends.values()].map((rt) => rt.config); writeConfig(this.config); }
}

const gateway = new Gateway();
const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(ROOT, "public")));

function makeMcpServer() {
  const server = new Server({ name: "studio-mcp-gateway", version: "1.1.0" }, { capabilities: { tools: {} }, instructions: gateway.instructions() });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: gateway.tools() }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if ((params.name === "gateway_status" || params.name === "gateway_restart") && gateway.config.disabledTools.includes(params.name)) {
      return textResult(`Tool '${params.name}' is disabled in Studio MCP Gateway.`, true);
    }
    if (params.name === "gateway_status") {
      const status = gateway.status();
      return textResult(JSON.stringify({
        machines: status.backends.map(({ command, args, env, ...b }) => b),
        routing: {
          ...status.routing,
          note: "Call list_roblox_studios, then pass its machine-prefixed id as target_studio_id on every Studio-bound tool call. No active target is stored between calls.",
        },
        endpoint: status.endpoint,
        transfer: { ...status.transfer, pending: status.transfer.pending.length, note: "Use copy_instance (source Studio) then paste_instance (destination Studio) to move instances between Studios." },
      }, null, 2));
    }
    if (params.name === "gateway_restart") {
      try { const ok = await gateway.restart(params.arguments?.backend); return textResult(ok ? "Backend restarted and connected." : "Restart started; backend is still unavailable.", !ok); }
      catch (e) { return textResult(errorText(e), true); }
    }
    return gateway.callUnified(params.name, params.arguments);
  });
  return server;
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
  const token = req.get("x-transfer-token") || req.query.token;
  if (token !== gateway.config.transfer.token) return res.status(401).json({ error: "missing or invalid X-Transfer-Token" });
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
relayApp.use("/transfer", transferRouter);
relayApp.use((_req, res) => res.status(404).json({ error: "studio-mcp-gateway transfer relay" }));
const relayServer = relayApp.listen(gateway.config.transfer.port, "127.0.0.1", () => {
  gateway.log({ type: "transfer", message: `relay listening on ${gateway.transferLocalUrl()}` });
  gateway.initTransferNetwork().catch((e) => gateway.log({ type: "transfer", message: `network init failed: ${errorText(e)}` }));
});
relayServer.on("error", (e) => gateway.log({ type: "transfer", message: `relay listener failed on port ${gateway.config.transfer.port}: ${errorText(e)}` }));

app.get("/api/status", (_req, res) => res.json(gateway.status()));
app.get("/api/activity", (req, res) => res.json(gateway.activity.slice(-Math.min(Number(req.query.limit) || 200, 500))));
app.get("/api/tools", (_req, res) => {
  const disabled = new Set(gateway.config.disabledTools);
  res.json({
    machines: [{
      name: "gateway",
      label: "Studio MCP Gateway (built-in tools, not forwarded to a Studio)",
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
  res.json({ ok: true, disabled: gateway.config.disabledTools });
});
app.get("/api/studios", async (_req, res) => {
  const { studios, problems } = await gateway.listStudiosMerged();
  res.json({
    machines: gateway.enabledBackends().map((rt) => ({ name: rt.config.name, label: gateway.label(rt), state: rt.state })),
    routing: gateway.status().routing,
    studios: studios.map((s) => ({ ...s, targetStudioId: `${s.machine}:${s.rawId}` })),
    problems,
  });
});
app.post("/api/studios/activate", async (req, res) => {
  const { machine, id } = req.body || {};
  if (!machine || !id) return res.status(400).json({ error: "machine and id are required" });
  try {
    const result = await gateway.toolSetActiveStudio({ studio_id: `${machine}:${id}` });
    res.json({ ok: !result.isError, message: textOf(result) });
  } catch (e) { res.status(500).json({ error: errorText(e) }); }
});
app.post("/api/backends/:name/restart", async (req, res) => { try { res.json({ ok: await gateway.restart(req.params.name) }); } catch (e) { res.status(400).json({ error: errorText(e) }); } });
app.post("/api/backends/restart-all", async (_req, res) => { const values = await Promise.all([...gateway.backends.values()].filter((r) => r.config.enabled !== false).map((r) => gateway.restart(r.config.name))); res.json({ ok: values.every(Boolean) }); });
app.post("/api/backends/:name/enabled", async (req, res) => {
  const rt = gateway.backends.get(req.params.name); if (!rt) return res.status(404).json({ error: "Backend not found" });
  rt.config.enabled = Boolean(req.body.enabled); gateway.save();
  if (rt.config.enabled) gateway.connect(rt); else await gateway.stop(rt, true);
  res.json({ ok: true });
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
const EMBEDDED = process.env.STUDIO_GATEWAY_EMBEDDED === "1";
app.post("/api/quit", (_req, res) => {
  if (EMBEDDED) return res.status(409).json({ error: "Quit the Studio MCP Gateway desktop app from its tray menu." });
  res.json({ ok: true });
  setTimeout(shutdown, 100);
});

const httpServer = app.listen(gateway.config.port, "127.0.0.1", () => gateway.log({ type: "gateway", message: `listening on http://127.0.0.1:${gateway.config.port}` }));
let shutdownPromise = null;
export function shutdown(exitProcess = !EMBEDDED) {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    httpServer.close();
    relayServer.close();
    gateway.unpublishTransferNetwork();
    await Promise.all([...gateway.backends.values()].map((rt) => gateway.stop(rt, true)));
    if (exitProcess) process.exit(0);
  })();
  return shutdownPromise;
}
if (!EMBEDDED) {
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
