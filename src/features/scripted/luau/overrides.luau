-- Edit: wraps the settings ModuleScript at __PATH__ with the run's overrides (PLAYTESTS_SCRIPTED_OVERRIDES_THIS_RUN_ONLY),
-- then requires it once so a key that does not resolve fails now, before the harness, Units and Play. Answers
-- "OVERRIDES <json: [{Key, Old}]>" or "OVERRIDES_ERROR <why>". Sent again (an answer lost on the way), it wraps nothing
-- twice: the module is marked once wrapped.
local path = __PATH__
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
if not node:IsA("ModuleScript") then
	return "OVERRIDES_ERROR " .. node:GetFullName() .. " is a " .. node.ClassName .. ", not a ModuleScript"
end
if node:GetAttribute(__MARK_ATTRIBUTE__) == nil then
	-- export type is only allowed at the top of a module; inside the wrapper's function it is a local type (types never
	-- change what runs).
	local source = string.gsub("\n" .. node.Source, "\n([ \t]*)export([ \t]+type[ \t])", "\n%1%2")
	local wrapped = __HEAD__ .. source .. __TAIL__
	local ok, err = pcall(function() node.Source = wrapped end)
	if not ok then
		ok, err = pcall(function() game:GetService("ScriptEditorService"):UpdateSourceAsync(node, function() return wrapped end) end)
	end
	if not ok then return "OVERRIDES_ERROR could not write " .. node:GetFullName() .. ": " .. tostring(err) end
	node:SetAttribute(__MARK_ATTRIBUTE__, true)
end
local ok, err = pcall(require, node)
local why = node:GetAttribute(__ERROR_ATTRIBUTE__)
if why ~= nil then return "OVERRIDES_ERROR " .. tostring(why) end
if not ok then return "OVERRIDES_ERROR " .. node:GetFullName() .. " failed to load in Edit: " .. tostring(err) end
local applied = node:GetAttribute(__APPLIED_ATTRIBUTE__)
if applied == nil then
	return "OVERRIDES_ERROR " .. node:GetFullName() .. " was loaded before its overrides were written: they would not apply"
end
return "OVERRIDES " .. applied
