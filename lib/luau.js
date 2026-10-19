// Luau building blocks shared by every script the gateway runs in a Studio.

// Resolve a dot path such as game.Workspace.House inside Studio.
export const LUAU_RESOLVE_PATH = String.raw`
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

// A JS value as a Luau string literal. JSON string escapes (\n, \", \\, \t)
// are valid Luau escapes; JSON.stringify of text that is itself JSON never
// contains the \uXXXX control escapes Luau would reject.
export const luauString = (value) => JSON.stringify(String(value ?? ""));
export const luauStringList = (values) => "{" + values.map(luauString).join(", ") + "}";
// Fill __NAME__ placeholders. Values are inserted verbatim, so every caller
// passes already-quoted literals (luauString) or trusted numbers/booleans.
export const fillLuau = (template, values) => template.replace(/__([A-Z_]+)__/g, (match, name) => Object.hasOwn(values, name) ? values[name] : match);
