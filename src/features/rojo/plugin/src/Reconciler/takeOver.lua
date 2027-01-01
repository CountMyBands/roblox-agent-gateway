--[[
	A live update adds items the place may already have: made by hand, or left
	from an earlier sync. On connecting, hydrate pairs such items with Rojo's;
	this does the same for what a live update adds, so no second copy appears
	beside the one that is there.

	What the place has and the project doesn't stays, also where connecting
	would remove it: a live update comes when nobody is looking.
]]

local Packages = script.Parent.Parent.Parent.Packages
local Log = require(Packages.Log)

local diff = require(script.Parent.diff)
local hydrate = require(script.Parent.hydrate)
local nameList = require(script.Parent.nameList)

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
	instanceMap:insert(id, copy)
end

--[[
	Pairs what `patch` adds with existing items Rojo doesn't track, same Name and
	ClassName under the same parent (the best match of several, see hydrate).

	Answers what is left to add, and the updates with the ones that make the
	paired items like the project's. `patch` itself stays as it is.
]]
local function takeOver(instanceMap, patch)
	-- The topmost added items, by the parent they go into.
	local idsByParent = {}
	for id, virtualInstance in patch.added do
		if patch.added[virtualInstance.Parent] ~= nil or instanceMap.fromIds[id] ~= nil then
			continue
		end
		local parentInstance = instanceMap.fromIds[virtualInstance.Parent]
		-- Most added items are new; asking by name first keeps a parent with thousands of children cheap.
		if parentInstance ~= nil and parentInstance:FindFirstChild(virtualInstance.Name) then
			local ids = idsByParent[parentInstance]
			if ids == nil then
				ids = {}
				idsByParent[parentInstance] = ids
			end
			table.insert(ids, id)
		end
	end

	if next(idsByParent) == nil then
		return patch.added, patch.updated
	end

	local updated = table.clone(patch.updated)
	local changed, kept = {}, {}

	for parentInstance, ids in idsByParent do
		hydrate(instanceMap, patch.added, nil, parentInstance, ids)

		for _, id in ids do
			if instanceMap.fromIds[id] == nil then
				continue
			end

			local success, catchUp = diff(instanceMap, patch.added, id)
			if not success then
				Log.warn("Could not compare {} with the project: {:#?}", instanceMap.fromIds[id]:GetFullName(), catchUp)
				continue
			end

			for _, update in catchUp.updated do
				local names = {}
				for name in update.changedProperties do
					table.insert(names, name)
				end
				table.sort(names)
				table.insert(
					changed,
					string.format("%s (%s)", instanceMap.fromIds[update.id]:GetFullName(), table.concat(names, ", "))
				)
				table.insert(updated, update)
				if update.changedProperties.Source ~= nil and instanceMap.fromIds[update.id]:IsA("LuaSourceContainer") then
					swapForCopy(instanceMap, update.id)
				end
			end
			for _, instance in catchUp.removed do
				table.insert(kept, instance:GetFullName())
			end
		end
	end

	local added = {}
	for id, virtualInstance in patch.added do
		if instanceMap.fromIds[id] == nil then
			added[id] = virtualInstance
		end
	end

	if #changed > 0 then
		Log.info("Items that were already in the place now follow the project, and were changed: {}", nameList(changed))
	end
	if #kept > 0 then
		Log.warn(
			"The project now has a folder that holds items it doesn't know. They were kept, but connecting again removes them: {}",
			nameList(kept)
		)
	end

	return added, updated
end

return takeOver
