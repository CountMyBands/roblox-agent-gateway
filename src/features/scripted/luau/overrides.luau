--@include source-hash
-- Edit: wraps the settings ModuleScript at __PATH__ with the run's overrides (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY),
-- then requires it once so a key that does not resolve fails now, before the harness, Units and Play. A Folder of
-- settings modules (Knit-style, no init) works too: a key's first name is the child module (Body.Machine: module Body,
-- key Machine). Answers "OVERRIDES <json: [{Key, Old}]>", then a line "WRAPPED <json: [{Path, Was, Now}]>" with each
-- wrapped module's place and source hash before and after (the code check expects the new one); or "OVERRIDES_ERROR
-- <why>". Sent again (an answer lost on the way), it wraps nothing twice: each module is marked, with the hash it had.
local HttpService = game:GetService("HttpService")
local path = __PATH__
local keys = __KEYS__
local node = game
for _, name in path do
	local child = node:FindFirstChild(name)
	if not child and node == game then
		local ok, service = pcall(game.GetService, game, name)
		if ok then child = service end
	end
	if not child then
		return "OVERRIDES_ERROR the overrides module " .. table.concat(path, ".") .. " is not in the copy: " .. node:GetFullName() .. " has no " .. name
	end
	node = child
end

-- The modules to wrap, each with the child name its keys start with (nil: the module itself).
local targets = {}
if node:IsA("ModuleScript") then
	table.insert(targets, { module = node, only = nil })
elseif node:IsA("Folder") then
	local seen = {}
	for _, key in keys do
		local first = string.split(key, ".")[1]
		local child = node:FindFirstChild(first)
		if not child or not child:IsA("ModuleScript") then
			return "OVERRIDES_ERROR " .. key .. " does not resolve: the folder " .. node:GetFullName() .. " has no module " .. first
		end
		-- Every key, not only a module's first: beside Body.Machine, a key Body would replace the whole module.
		if not string.find(key, ".", 1, true) then
			return "OVERRIDES_ERROR " .. key .. " names the module " .. child:GetFullName() .. ", not a key in it (e.g. " .. key .. ".Name)"
		end
		if not seen[first] then
			seen[first] = true
			table.insert(targets, { module = child, only = first })
		end
	end
else
	return "OVERRIDES_ERROR " .. node:GetFullName() .. " is a " .. node.ClassName .. ", not a ModuleScript or a Folder of them"
end

local function pathOf(item)
	local names = {}
	while item ~= game do
		table.insert(names, 1, if item.Parent == game then item.ClassName else item.Name)
		item = item.Parent
	end
	return names
end

local rows, wraps = {}, {}
for _, t in targets do
	local module = t.module
	if module:GetAttribute(__MARK_ATTRIBUTE__) == nil then
		-- export type is only allowed at the top of a module; inside the wrapper's function it is a local type (types
		-- never change what runs).
		local source = string.gsub("\n" .. module.Source, "\n([ \t]*)export([ \t]+type[ \t])", "\n%1%2")
		local was = sourceHash(module.Source)
		local only = if t.only then string.format("%q", t.only) else "nil"
		local wrapped = __HEAD__ .. source .. "\nend)(...)\nlocal __RAG_only = " .. only .. "\n" .. __TAIL__
		local ok, err = pcall(function() module.Source = wrapped end)
		if not ok then
			ok, err = pcall(function() game:GetService("ScriptEditorService"):UpdateSourceAsync(module, function() return wrapped end) end)
		end
		if not ok then return "OVERRIDES_ERROR could not write " .. module:GetFullName() .. ": " .. tostring(err) end
		module:SetAttribute(__MARK_ATTRIBUTE__, was)
	end
	table.insert(wraps, { Path = pathOf(module), Was = module:GetAttribute(__MARK_ATTRIBUTE__), Now = sourceHash(module.Source) })
	local ok, err = pcall(require, module)
	local why = module:GetAttribute(__ERROR_ATTRIBUTE__)
	if why ~= nil then return "OVERRIDES_ERROR " .. tostring(why) end
	if not ok then return "OVERRIDES_ERROR " .. module:GetFullName() .. " failed to load in Edit: " .. tostring(err) end
	local applied = module:GetAttribute(__APPLIED_ATTRIBUTE__)
	if applied == nil then
		return "OVERRIDES_ERROR " .. module:GetFullName() .. " was loaded before its overrides were written: they would not apply"
	end
	for _, row in HttpService:JSONDecode(applied) do table.insert(rows, row) end
end
return "OVERRIDES " .. HttpService:JSONEncode(rows) .. "\nWRAPPED " .. HttpService:JSONEncode(wraps)
