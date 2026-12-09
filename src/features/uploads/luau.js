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

/**
 * A Luau table of held accounts' refusals by user id (KEYS_HELD_ACCOUNT_TEXT), for the HELD placeholder.
 * @param {Record<string, string>|null|undefined} held
 */
export const luauHeld = (held) => `{${Object.entries(held ?? {}).map(([id, why]) => `[${luauString(id)}] = ${luauString(why)}`).join(', ')}}`;

// The Studio's signed-in user, for the hold check before Studio's own upload_image (KEYS_HELD_ACCOUNT_TEXT). Uploads nothing.
export const LUAU_SIGNED_IN_USER = String.raw`--[[gateway:signed-in-user]]
local ok, userId = pcall(function() return game:GetService("StudioService"):GetUserId() end)
return game:GetService("HttpService"):JSONEncode({ userId = (ok and tonumber(userId) and tonumber(userId) > 0) and tonumber(userId) or nil })
`;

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

// The Studio's signed-in account and, with GROUP_ID, its membership there
// (GroupService:GetGroupsAsync: role and rank). A non-member is refused, since
// it can't create assets for the group. Roblox has no Luau call for a role's
// permissions, so a member whose role can't create assets still fails at
// CreateAssetAsync with Roblox's own reason. Sets ACCOUNT.
const LUAU_ANIMATION_ACCOUNT = String.raw`
local ACCOUNT = { userId = nil, group = nil }
do
	local okUser, userId = pcall(function() return game:GetService("StudioService"):GetUserId() end)
	if okUser and tonumber(userId) and tonumber(userId) > 0 then ACCOUNT.userId = tonumber(userId) end
	-- KEYS_HELD_ACCOUNT_TEXT: never as a held account, checked here too since time passes between the check and the upload.
	if ACCOUNT.userId and HELD[tostring(ACCOUNT.userId)] then
		return "UPLOAD_ERROR: " .. HELD[tostring(ACCOUNT.userId)] .. "; nothing was uploaded."
	end
	if GROUP_ID then
		if not ACCOUNT.userId then
			return "UPLOAD_ERROR: Studio's signed-in account can't be read, so its membership of group " .. GROUP_ID .. " can't be checked; nothing was uploaded. Sign in to Studio there and try again."
		end
		local okGroups, groups = pcall(function() return game:GetService("GroupService"):GetGroupsAsync(ACCOUNT.userId) end)
		if not okGroups then
			return "UPLOAD_ERROR: could not read the groups of Studio's account (user " .. ACCOUNT.userId .. "): " .. tostring(groups) .. "; nothing was uploaded."
		end
		for _, g in ipairs(groups) do
			if tonumber(g.Id) == GROUP_ID then ACCOUNT.group = { id = GROUP_ID, name = g.Name, role = g.Role, rank = g.Rank } end
		end
		if not ACCOUNT.group then
			return "UPLOAD_ERROR: Studio's account (user " .. ACCOUNT.userId .. ") is not a member of group " .. GROUP_ID .. ", so it can't create assets for it; nothing was uploaded. Sign in to Studio there with an account that can create the group's assets."
		end
	end
end
`;

// Resolve PATHS to KeyframeSequences (sets SEQUENCES), refusing anything else.
const LUAU_ANIMATION_SEQUENCES = String.raw`
local SEQUENCES = {}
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
	table.insert(SEQUENCES, { path = rawPath, instance = instance })
end
if #SEQUENCES == 0 then return "UPLOAD_ERROR: no instance paths were given." end
`;

// upload_animations' check and dry run: the paths and the account only; it
// uploads nothing (no CreateAssetAsync in it).
export const LUAU_CHECK_ANIMATION = String.raw`--[[gateway:animation-check]]
local PATHS = __PATHS__
local GROUP_ID = __GROUP_ID__
local HELD = __HELD__
local HttpService = game:GetService("HttpService")
` + LUAU_RESOLVE_PATH + LUAU_ANIMATION_ACCOUNT + LUAU_ANIMATION_SEQUENCES + String.raw`
local items = {}
for _, entry in ipairs(SEQUENCES) do
	table.insert(items, { asset = entry.path, name = entry.instance.Name, keyframes = #entry.instance:GetKeyframes() })
end
return HttpService:JSONEncode({
	place = game.Name,
	creatorType = GROUP_ID and "Group" or "User",
	creatorId = GROUP_ID or ACCOUNT.userId,
	account = ACCOUNT,
	total = #items,
	items = items,
})
`;

// The Animations slot on a key (Open Cloud): one KeyframeSequence as .rbxm
// bytes (SerializationService:SerializeInstancesAsync), base64 for the trip
// back; the hub uploads them. Uploads nothing itself.
export const LUAU_EXPORT_ANIMATION = String.raw`--[[gateway:animation-export]]
local PATHS = __PATHS__
local HttpService = game:GetService("HttpService")
` + LUAU_RESOLVE_PATH + LUAU_ANIMATION_SEQUENCES + String.raw`
local entry = SEQUENCES[1]
local okSer, data = pcall(function() return game:GetService("SerializationService"):SerializeInstancesAsync({ entry.instance }) end)
if not okSer or typeof(data) ~= "buffer" then
	return "UPLOAD_ERROR: Studio could not serialize '" .. entry.path .. "' (SerializationService): " .. tostring(data) .. "; nothing was uploaded."
end
local ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local size, out = buffer.len(data), table.create(math.ceil(buffer.len(data) / 3)) -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
for i = 0, size - 1, 3 do -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
	local a = buffer.readu8(data, i) -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
	local b = i + 1 < size and buffer.readu8(data, i + 1) or 0 -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
	local c = i + 2 < size and buffer.readu8(data, i + 2) or 0 -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
	local n = a * 65536 + b * 256 + c -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
	local s1, s2 = bit32.extract(n, 18, 6) + 1, bit32.extract(n, 12, 6) + 1 -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
	local s3, s4 = bit32.extract(n, 6, 6) + 1, bit32.extract(n, 0, 6) + 1 -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
	table.insert(out, ALPHABET:sub(s1, s1) .. ALPHABET:sub(s2, s2) -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
		.. (i + 1 < size and ALPHABET:sub(s3, s3) or "=") .. (i + 2 < size and ALPHABET:sub(s4, s4) or "=")) -- not-a-rule: base64 (3 bytes to 4 six-bit letters)
end
return HttpService:JSONEncode({ asset = entry.path, name = entry.instance.Name, bytes = size, base64 = table.concat(out) })
`;

// Upload each KeyframeSequence as an Animation asset with
// AssetService:CreateAssetAsync (plugin context, no prompt), after the same
// account check as LUAU_CHECK_ANIMATION (time may pass between the two).
export const LUAU_CREATE_ANIMATION = String.raw`--[[gateway:upload-animation]]
local PATHS = __PATHS__
local DESCRIPTION = __DESCRIPTION__
local GROUP_ID = __GROUP_ID__
local HELD = __HELD__
local HttpService = game:GetService("HttpService")
local AssetService = game:GetService("AssetService")
` + LUAU_RESOLVE_PATH + String.raw`
if typeof(AssetService.CreateAssetAsync) ~= "function" then
	return "UPLOAD_ERROR: AssetService:CreateAssetAsync is not available in this Studio (update Roblox Studio)."
end
` + LUAU_ANIMATION_ACCOUNT + LUAU_ANIMATION_SEQUENCES + String.raw`
local sequences = SEQUENCES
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
	account = ACCOUNT,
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
