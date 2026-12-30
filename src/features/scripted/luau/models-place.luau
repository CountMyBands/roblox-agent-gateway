-- Edit: moves the run's staged models from their boxes (models-stage.luau) to where its list puts them, in that order, so
-- one may go into what another brought. LIST: [{File, Parent: names from game, Roots, Instances, Replace}].
-- Each is checked before it moves: its top instances, how many it holds, no scripts, one parent by that name, and nothing
-- there by a root's name unless the list says to replace it. Answers "MODELS_PLACED <json: [{File, Parent, Replaced}]>" or
-- "MODELS_ERROR <file>: <why>".
local HttpService = game:GetService("HttpService")
local folder = game:GetService(__SERVICE__):FindFirstChild(__NAME__)
if not folder then return "MODELS_ERROR the models: they are not in the copy any more" end
local function named(parent, name)
	local found = {}
	for _, child in parent:GetChildren() do
		if child.Name == name then table.insert(found, child) end
	end
	return found
end
local function find(path)
	local node = game
	for _, name in path do
		local found = named(node, name)
		if #found == 0 and node == game then
			local ok, service = pcall(game.GetService, game, name)
			if ok and service then found = { service } end
		end
		if #found == 0 then return nil, node:GetFullName() .. " has no " .. name end
		if #found > 1 then return nil, node:GetFullName() .. " has " .. #found .. " children named " .. name end
		node = found[1]
	end
	return node
end
local function check(model, box)
	local roots, count = box:GetChildren(), #box:GetDescendants()
	local left = {}
	for _, name in model.Roots do left[name] = true end
	local names = {}
	local fits = #roots == #model.Roots
	for _, root in roots do
		if not left[root.Name] then fits = false end
		left[root.Name] = nil
		table.insert(names, root.Name)
	end
	if not fits then return "its top instances are " .. table.concat(names, ", ") .. ", not " .. table.concat(model.Roots, ", ") .. " as the list says" end
	if count ~= model.Instances then return "it holds " .. count .. " instances, not " .. model.Instances .. " as the list says" end
	for _, item in box:GetDescendants() do
		if item:IsA("LuaSourceContainer") then return "it holds a script, " .. item.Name .. "; code comes as files only" end
	end
	return nil
end
local placed = {}
for i, model in HttpService:JSONDecode(__LIST__) do
	local box = folder:FindFirstChild(tostring(i))
	if not box then return "MODELS_ERROR " .. model.File .. ": it is not in the copy any more" end
	local wrong = check(model, box)
	if wrong then return "MODELS_ERROR " .. model.File .. ": " .. wrong end
	local parent, why = find(model.Parent)
	if not parent then return "MODELS_ERROR " .. model.File .. ": its parent " .. table.concat(model.Parent, ".") .. " is not in the place: " .. why end
	local replaced = 0
	for _, name in model.Roots do
		local there = named(parent, name)
		if #there > 0 and not model.Replace then
			return "MODELS_ERROR " .. model.File .. ": " .. parent:GetFullName() .. " already has " .. name .. ', and the list does not say "replace"'
		end
		for _, old in there do
			old:Destroy()
			replaced += 1
		end
	end
	for _, root in box:GetChildren() do root.Parent = parent end
	table.insert(placed, { File = model.File, Parent = parent:GetFullName(), Replaced = replaced })
end
folder:Destroy()
return "MODELS_PLACED " .. HttpService:JSONEncode(placed)
