// @ts-check
// The gateway's own Luau scripts for uploads, run in a Studio through
// execute_luau: read which place a Studio has open, check and insert under a
// parent (upload_meshes), and upload KeyframeSequences (upload_animations).
// Each returns one JSON report, or a line starting with its error prefix
// (UPLOADS_LUAU_ERROR_PREFIXES). Copied from v2 server.js:435-565 and
// lib/luau.js.

// Resolve a dot path such as game.Workspace.House inside Studio.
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

/** A JS value as a Luau string literal (JSON string escapes are valid Luau escapes). @param {*} value */
export const luauString = (value) => JSON.stringify(String(value ?? ''));
/** @param {*[]} values */
export const luauStringList = (values) => `{${values.map(luauString).join(', ')}}`;
/**
 * Fills __NAME__ placeholders verbatim, so callers pass quoted literals
 * (luauString) or trusted numbers.
 * @param {string} template @param {Record<string, string>} values
 */
export const fillLuau = (template, values) => template.replace(/__([A-Z_]+)__/g, (match, name) => (Object.hasOwn(values, name) ? values[name] : match));

// Which place a Studio has open: place id, universe (GameId) and creator.
// An unpublished place reports 0 for all of them.
export const LUAU_PLACE_INFO = String.raw`--[[gateway:place-info]]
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

// Upload each KeyframeSequence as an Animation asset with
// AssetService:CreateAssetAsync (plugin context, no prompt).
export const LUAU_CREATE_ANIMATION = String.raw`--[[gateway:upload-animation]]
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

// Load an uploaded asset with InsertService:LoadAsset under PARENT_PATH, as
// one undoable change; with ASSET_ID nil it only resolves the parent.
export const LUAU_INSERT_ASSET = String.raw`--[[gateway:insert-asset]]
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
