-- Resolve a dot path such as game.Workspace.House inside Studio.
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
