--[[
	Studio doesn't undo a change of a script's Source. So a script made by hand
	makes way for a copy, which gets the project's Source: Undo brings back the
	script itself, as it was.
]]
local function swapForCopy(instanceMap, id)
	local script = instanceMap.fromIds[id]
	local copy = script:Clone()
	if copy == nil then
		return -- not Archivable
	end
	instanceMap:insert(id, copy)
	table.insert(instanceMap.swapped, { id = id, script = script, copy = copy })
	instanceMap.swappedScripts[script] = true
	copy:ClearAllChildren()
	-- In the place before anything moves into it, or Undo doesn't bring that back.
	copy.Parent = script.Parent
	for _, child in script:GetChildren() do
		-- Some children cannot be reparented, such as a TouchTransmitter
		pcall(function()
			child.Parent = copy
		end)
	end
	script.Parent = nil
end

return swapForCopy
