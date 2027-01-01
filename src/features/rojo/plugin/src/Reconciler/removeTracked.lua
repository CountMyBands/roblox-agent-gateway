--[[
	Removes what a live update drops, by its ID, and keeps what was made by hand
	inside it, in the folder it is in. Connecting removes such items only where
	the project says so; a live update never does.
]]

local Packages = script.Parent.Parent.Parent.Packages
local Log = require(Packages.Log)

local nameList = require(script.Parent.nameList)

local function isMadeByHand(instanceMap, instance)
	if instanceMap:tracks(instance) then
		return false
	end
	-- What is never saved is nobody's work, like the Rojo session lock value.
	local success, archivable = pcall(function()
		return instance.Archivable
	end)
	return success and archivable
end

-- Notes every tracked item at or under `instance` that holds something made by hand.
local function findHolders(instanceMap, instance, holders, kept)
	for _, child in instance:GetChildren() do
		if instanceMap:tracks(child) then
			findHolders(instanceMap, child, holders, kept)
			if holders[child] then
				holders[instance] = true
			end
		elseif isMadeByHand(instanceMap, child) then
			holders[instance] = true
			table.insert(kept, child:GetFullName())
		end
	end
end

-- What has to stay goes on instanceMap.left. Throws when nothing was removed.
local function removeTracked(instanceMap, id)
	local instance = instanceMap.fromIds[id]
	local holders, kept = {}, {}
	-- A service can't be removed, so nothing in it is either.
	if instance ~= nil and instance.Parent ~= game then
		findHolders(instanceMap, instance, holders, kept)
	end
	if instance == nil or not holders[instance] then
		instanceMap:destroyId(id)
		return
	end

	local function prune(holder, parentId)
		for _, child in holder:GetChildren() do
			if holders[child] then
				prune(child, nil)
			elseif instanceMap:tracks(child) then
				local success = pcall(instanceMap.destroyInstance, instanceMap, child)
				if not success then
					instanceMap:removeInstance(child)
				end
			end
		end
		instanceMap:removeInstance(holder)
		-- Only what the update named can come back under another class, in this update or the next.
		table.insert(instanceMap.left, { instance = holder, parentId = parentId })
	end
	prune(instance, instanceMap.fromInstances[instance.Parent])

	Log.warn("The project dropped {}, but not everything in it came from the project. Kept: {}", instance:GetFullName(), nameList(kept))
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
	After the update's additions: what was made by hand moves into the item that
	came in place of the dropped one (same name and parent, another class). A
	script that is still left becomes a Folder, so dropped code never runs on.
]]
local function settle(instanceMap, added)
	local stillLeft = {}
	for _, entry in instanceMap.left do
		local instance, parent = entry.instance, entry.instance.Parent
		if parent == nil or instanceMap:tracks(instance) then
			continue -- somebody removed it, or an update added it again
		end

		local successor
		if entry.parentId ~= nil and instanceMap.fromIds[entry.parentId] == parent then
			for id, virtualInstance in added do
				if virtualInstance.Parent == entry.parentId and virtualInstance.Name == instance.Name then
					successor = instanceMap.fromIds[id]
					break
				end
			end
		end

		local folder
		if successor == nil and instance:IsA("LuaSourceContainer") then
			folder = Instance.new("Folder")
			folder.Name = instance.Name
			folder.Parent = parent
		end
		if successor or folder then
			moveChildren(instance, successor or folder)
			instance.Parent = nil
		end
		if successor == nil and entry.parentId ~= nil then
			table.insert(stillLeft, { instance = folder or instance, parentId = entry.parentId })
		end
	end
	instanceMap.left = stillLeft
end

return {
	removeTracked = removeTracked,
	settle = settle,
}
