local instances, names, shortNames = {}, {}, {}
local each = nil -- only collect-each.luau fills it
for _, rawPath in ipairs(PATHS) do
	local instance, problem = resolvePath(rawPath)
	if not instance then return "TRANSFER_ERROR: " .. problem end
	if instance == game or instance.Parent == game then
		return "TRANSFER_ERROR: '" .. rawPath .. "' is a service or the DataModel; only creatable instances can be serialized."
	end
	if REQUIRE_CLASS ~= "" and not instance:IsA(REQUIRE_CLASS) then
		local found = {}
		for _, child in ipairs(instance:GetChildren()) do
			if child:IsA(REQUIRE_CLASS) then table.insert(found, instance:GetFullName() .. "." .. child.Name) end
		end
		local hint = #found > 0 and (" It contains " .. #found .. " " .. REQUIRE_CLASS .. "(s): " .. table.concat(found, ", ") .. " - pass those paths instead.") or ""
		return "TRANSFER_ERROR: '" .. rawPath .. "' is a " .. instance.ClassName .. ", not a " .. REQUIRE_CLASS .. "." .. hint
	end
	table.insert(instances, instance)
	table.insert(names, instance:GetFullName() .. " (" .. instance.ClassName .. ")")
	table.insert(shortNames, instance.Name)
end
if #instances == 0 then return "TRANSFER_ERROR: no instance paths were given." end
local okSer, bytes = pcall(function() return SerializationService:SerializeInstancesAsync(instances) end)
if not okSer then return "TRANSFER_ERROR: SerializeInstancesAsync failed: " .. tostring(bytes) end
