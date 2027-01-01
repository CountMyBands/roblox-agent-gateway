-- Resolve a dot path such as game.Workspace.House inside Studio. A name may hold dots itself (Workspace.Mr. Smith), and
-- Name[2] is the second child of that name. Of several with one name, the first that has the rest of the path is taken.
local function childrenNamed(parent, name)
	local found = {}
	if parent == game and not game:FindFirstChild(name) then
		local ok, service = pcall(function() return game:GetService(name) end)
		if ok and service then return { service } end
	end
	if parent:FindFirstChild(name) then
		for _, child in ipairs(parent:GetChildren()) do
			if child.Name == name then table.insert(found, child) end
		end
		return found
	end
	local plain, number = name:match("^(.*)%[(%d+)%]$")
	if plain then
		local seen = 0
		for _, child in ipairs(parent:GetChildren()) do
			if child.Name == plain then
				seen += 1
				if seen == tonumber(number) then return { child } end
			end
		end
	end
	return found
end
local function resolvePath(rawPath)
	local text = tostring(rawPath or ""):gsub("^%s+", ""):gsub("%s+$", "")
	if text == "" or text == "game" then return game end
	if text:sub(1, 5) == "game." then text = text:sub(6) end
	local parts = text:split(".")
	local deepest, missing, depth = game, parts[1], 0
	local function walk(current, index)
		if index > #parts then return current end
		for last = index, #parts do
			for _, child in ipairs(childrenNamed(current, table.concat(parts, ".", index, last))) do
				local found = walk(child, last + 1)
				if found then return found end
			end
		end
		if index > depth then deepest, missing, depth = current, parts[index], index end
		return nil
	end
	local found = walk(game, 1)
	if found then return found end
	return nil, ("'%s' has no child '%s' (while resolving %s)"):format(deepest:GetFullName(), missing, tostring(rawPath))
end
