-- The end of a settings module wrapped with run_playtest overrides (overrides.luau puts the module's own code and
-- __RAG_only above this): sets each key on the table the module returned, copying frozen tables along its path and freezing the copies.
-- A key that does not resolve is an error, never skipped. Required in Edit, it also leaves each key's old value (or
-- why it failed) in attributes for the run's answer.
local __RAG_HttpService = game:GetService("HttpService")
local __RAG_overrides = __RAG_HttpService:JSONDecode(__OVERRIDES__)
local __RAG_edit = not game:GetService("RunService"):IsRunning()
local function __RAG_apply(root)
	if type(root) ~= "table" then
		error(script:GetFullName() .. " returns a " .. typeof(root) .. ", not a table", 0)
	end
	local applied = {}
	for _, o in __RAG_overrides do
		-- One module of a settings folder (__RAG_only, set above): only its keys, without the module's name.
		local p = o.Path
		if __RAG_only ~= nil then
			if p[1] ~= __RAG_only then continue end
			p = table.move(p, 2, #p, 1, {})
		end
		local holders, keys = {}, {}
		local t = root
		for i, seg in p do
			local above = if i == 1 then "the module's table" else table.concat(p, ".", 1, i - 1)
			if type(t) ~= "table" then
				error(o.Key .. " does not resolve: " .. above .. " is a " .. typeof(t) .. ", not a table", 0)
			end
			local k = seg
			if t[k] == nil and tonumber(seg) ~= nil and t[tonumber(seg)] ~= nil then k = tonumber(seg) end
			if t[k] == nil then error(o.Key .. " does not resolve: " .. above .. " has no " .. seg, 0) end
			holders[i], keys[i] = t, k
			t = t[k]
		end
		local old = t
		local value = o.Value
		local placed = false
		for i = #holders, 1, -1 do
			local holder = holders[i]
			if table.isfrozen(holder) then
				local copy = table.clone(holder)
				copy[keys[i]] = value
				table.freeze(copy)
				value = copy
			else
				holder[keys[i]] = value
				placed = true
				break
			end
		end
		if not placed then root = value end
		table.insert(applied, { Key = o.Key, Old = old })
	end
	return root, applied
end
local __RAG_ok, __RAG_root, __RAG_applied = pcall(__RAG_apply, __RAG_value)
if not __RAG_ok then
	if __RAG_edit then script:SetAttribute(__ERROR_ATTRIBUTE__, tostring(__RAG_root)) end
	error("run_playtest overrides: " .. tostring(__RAG_root), 0)
end
if __RAG_edit then
	local rows = {}
	for _, a in __RAG_applied do
		-- A function or an Instance would encode as null: its old value goes as text.
		local kind = type(a.Old)
		local plain = (kind == "string" or kind == "number" or kind == "boolean" or kind == "table")
			and pcall(__RAG_HttpService.JSONEncode, __RAG_HttpService, { a.Old })
		table.insert(rows, if plain then { Key = a.Key, Old = a.Old } else { Key = a.Key, OldText = if kind == "function" then tostring(a.Old) else typeof(a.Old) .. " " .. tostring(a.Old) })
	end
	script:SetAttribute(__APPLIED_ATTRIBUTE__, __RAG_HttpService:JSONEncode(rows))
end
return __RAG_root
