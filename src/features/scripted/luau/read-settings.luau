-- Any side: requires the run's settings and compares every key it set (READS: [{Path, Keys: [{Key, Path, Value?}]}]).
-- Answers "SETTINGS <json: {Wrong: [{Key, Is}], Read: {key: text}}>": Wrong has the keys that do not hold their Value, Read
-- what the keys without one hold; or "SETTINGS_ERROR <why>". Changes nothing.
local HttpService = game:GetService("HttpService")
local function same(a, b)
	if type(a) ~= "table" or type(b) ~= "table" then return a == b end
	for k, v in a do if not same(v, b[k]) then return false end end
	for k in b do if a[k] == nil then return false end end
	return true
end
local function shown(v)
	local ok, text = pcall(HttpService.JSONEncode, HttpService, v)
	return if ok and type(v) ~= "function" and typeof(v) ~= "Instance" then text else typeof(v)
end
local wrong, read = {}, {}
for _, r in HttpService:JSONDecode(__READS__) do
	local node = game
	for _, name in r.Path do
		local child = node:FindFirstChild(name)
		if not child and node == game then
			local ok, service = pcall(game.GetService, game, name)
			if ok then child = service end
		end
		if not child then return "SETTINGS_ERROR " .. node:GetFullName() .. " has no " .. name end
		node = child
	end
	for _, k in r.Keys do
		local module, first = node, 1
		-- A folder of settings modules: a key's first name is the child module.
		if node:IsA("Folder") then module, first = node:FindFirstChild(k.Path[1]), 2 end
		if not module or not module:IsA("ModuleScript") then return "SETTINGS_ERROR " .. node:GetFullName() .. " has no module for " .. k.Key end
		local ok, value = pcall(require, module)
		if not ok then return "SETTINGS_ERROR " .. module:GetFullName() .. " failed to load: " .. tostring(value) end
		for i = first, #k.Path do
			if type(value) ~= "table" then value = nil break end
			local under = value[k.Path[i]]
			if under == nil and tonumber(k.Path[i]) ~= nil then under = value[tonumber(k.Path[i])] end
			value = under
		end
		if k.Value == nil then read[k.Key] = if value == nil then "nil" else tostring(value)
		elseif not same(k.Value, value) then table.insert(wrong, { Key = k.Key, Is = shown(value) }) end
	end
end
return "SETTINGS " .. HttpService:JSONEncode({ Wrong = wrong, Read = read })
