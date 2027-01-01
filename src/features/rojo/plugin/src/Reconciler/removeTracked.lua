--[[
	Removes what a live update drops, by its ID, and keeps what was made by hand
	inside it, in the folder it is in. Connecting removes such items only where
	the project says so; a live update never does.
]]

local Packages = script.Parent.Parent.Parent.Packages
local Log = require(Packages.Log)

local nameList = require(script.Parent.nameList)

-- Whether an instance is part of what the project dropped: wherever it is now, its place in the project was under droppedId.
local function isDropped(instanceMap, instance, droppedId)
	if not instanceMap:tracks(instance) then
		return false
	end
	local id = instanceMap.fromInstances[instance]
	while id ~= nil do
		if id == droppedId then
			return true
		end
		id = instanceMap.parentIds[id]
	end
	return false
end

-- What is never saved is nobody's work, like the Rojo session lock value.
local function isSaved(instance)
	local success, archivable = pcall(function()
		return instance.Archivable
	end)
	return success and archivable
end

--[[
	Notes in `dropped` what goes under `instance`, and in `staying` what doesn't: items made by hand, items the project
	still has that somebody moved here, and whatever holds one of these. Answers whether `instance` holds any.
]]
local function look(instanceMap, droppedId, instance, dropped, staying, kept, inKept)
	local holds = false
	for _, child in instance:GetChildren() do
		local goes = isDropped(instanceMap, child, droppedId)
		if goes then
			dropped[child] = true
		end
		local childHolds = look(instanceMap, droppedId, child, dropped, staying, kept, inKept or not goes)
		if childHolds or (not goes and isSaved(child)) then
			holds = true
			staying[child] = true
			if not goes and not inKept then
				table.insert(kept, child:GetFullName())
			end
		end
	end
	return holds
end

-- What has to stay goes on instanceMap.left. Throws when nothing was removed.
local function removeTracked(instanceMap, id)
	local instance = instanceMap.fromIds[id]
	if instance == nil then
		instanceMap:removeId(id)
		return
	end

	-- A service can't be removed. As on connecting, what is in it stays, and a mapping that comes back finds it.
	if instance.Parent == game then
		local name = instance:GetFullName()
		for _, descendant in instance:GetDescendants() do
			if isDropped(instanceMap, descendant, id) then
				instanceMap:removeInstance(descendant)
			end
		end
		instanceMap:removeInstance(instance)
		Log.warn("The project dropped {}. It is a service, so it stays with all that is in it, and no longer follows the project.", name)
		return
	end

	local dropped, staying, kept = {}, {}, {}
	if not look(instanceMap, id, instance, dropped, staying, kept, false) then
		instanceMap:destroyId(id)
		return
	end

	local name = instance:GetFullName()
	local function prune(holder)
		for _, child in holder:GetChildren() do
			if staying[child] then
				if dropped[child] then
					instanceMap:removeInstance(child)
					table.insert(instanceMap.left, child)
				end
				prune(child)
			elseif dropped[child] then
				local success = pcall(instanceMap.destroyInstance, instanceMap, child)
				if not success then
					instanceMap:removeInstance(child)
				end
			end
		end
	end
	instanceMap:removeInstance(instance)
	table.insert(instanceMap.left, instance)
	prune(instance)

	Log.warn("The project dropped {}, but not everything in it was the project's. Kept: {}", name, nameList(kept))
end

local function moveChildren(from, to)
	for _, child in from:GetChildren() do
		-- Some children cannot be reparented, such as a TouchTransmitter
		pcall(function()
			child.Parent = to
		end)
	end
end

--[[
	After the update's additions: what stayed moves into the item that came in
	place of the dropped one (same name and parent, another class), in this
	update or a later one. A script that is still left becomes a Folder, so
	dropped code never runs on.
]]
local function settle(instanceMap, added)
	if #instanceMap.left == 0 then
		return
	end

	local idsByName = {}
	for id, virtualInstance in added do
		local ids = idsByName[virtualInstance.Name]
		if ids == nil then
			ids = {}
			idsByName[virtualInstance.Name] = ids
		end
		table.insert(ids, id)
	end

	local stillLeft = {}
	-- Outer ones come first: what is in them is looked for where it is after they moved.
	for _, instance in instanceMap.left do
		local parent = instance.Parent
		if parent == nil or instanceMap:tracks(instance) then
			continue -- somebody removed it, or an update added it again
		end

		local successor
		for _, id in idsByName[instance.Name] or {} do
			local candidate = instanceMap.fromIds[id]
			if candidate ~= nil and candidate.Parent == parent then
				successor = candidate
				break
			end
		end

		if successor ~= nil then
			moveChildren(instance, successor)
			instance.Parent = nil
		elseif instance:IsA("LuaSourceContainer") then
			local folder = Instance.new("Folder")
			folder.Name = instance.Name
			folder.Parent = parent
			moveChildren(instance, folder)
			instance.Parent = nil
			table.insert(stillLeft, folder)
		else
			table.insert(stillLeft, instance)
		end
	end
	instanceMap.left = stillLeft
end

return {
	removeTracked = removeTracked,
	settle = settle,
}
