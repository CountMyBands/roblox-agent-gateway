--[[
	Removes what a live update drops, by its ID, and keeps what was made by hand
	inside it, in the folder it is in. Connecting removes such items only where
	the project says so; a live update never does.
]]

local Packages = script.Parent.Parent.Parent.Packages
local Log = require(Packages.Log)

local nameList = require(script.Parent.nameList)

-- Studio makes these itself, once, and nothing else can. Services are the same.
local BUILT_IN = {
	Terrain = true,
	StarterPlayerScripts = true,
	StarterCharacterScripts = true,
	ChatWindowConfiguration = true,
	ChatInputBarConfiguration = true,
	BubbleChatConfiguration = true,
	ChannelTabsConfiguration = true,
}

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
local function look(instanceMap, droppedIds, instance, dropped, staying, kept, inKept)
	local holds = false
	for _, child in instance:GetChildren() do
		local goes = instanceMap:tracks(child)
			and droppedIds[instanceMap.fromInstances[child]] == true
			and not instanceMap.swappedScripts[child]
		if goes then
			dropped[child] = true
		end
		local childHolds = look(instanceMap, droppedIds, child, dropped, staying, kept, inKept or not goes)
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

	-- All that was under it in the project, also what somebody moved out of it.
	local droppedIds = instanceMap:idsUnder(id)
	local name = instance:GetFullName()
	local function forget()
		for droppedId in droppedIds do
			instanceMap:removeId(droppedId)
		end
	end
	-- After the removal only what stays elsewhere still has its ID.
	local function forgetAndNameTheRest()
		local rest, names = {}, {}
		for droppedId in droppedIds do
			local other = instanceMap.fromIds[droppedId]
			if other ~= nil and other:IsDescendantOf(game) then
				rest[other] = true
			end
		end
		for other in rest do
			if not rest[other.Parent] then
				table.insert(names, other:GetFullName())
			end
		end
		forget()
		if #names > 0 then
			table.sort(names)
			Log.warn(
				"The project dropped {}. What somebody moved out of it, or brought back with Undo, stays and no longer follows the project: {}",
				name,
				nameList(names)
			)
		end
	end

	-- As on connecting, what is in it stays, and a mapping that comes back finds it.
	if instance.Parent == game or BUILT_IN[instance.ClassName] then
		forget()
		Log.warn(
			"The project dropped {}. Studio needs it, so it stays with all that is in it, and no longer follows the project.",
			name
		)
		return
	end

	-- Undo brought back a script made by hand, and that is what the ID has now.
	if instanceMap.swappedScripts[instance] then
		forgetAndNameTheRest()
		return
	end

	local dropped, staying, kept = {}, {}, {}
	if not look(instanceMap, droppedIds, instance, dropped, staying, kept, false) then
		instanceMap:destroyId(id)
		forgetAndNameTheRest()
		return
	end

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
	forgetAndNameTheRest()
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

	-- Outer ones first: what is in them is looked for where it is after they moved.
	local depths = {}
	for _, instance in instanceMap.left do
		local depth, parent = 0, instance.Parent
		while parent ~= nil do
			depth += 1
			parent = parent.Parent
		end
		depths[instance] = depth
	end
	table.sort(instanceMap.left, function(a, b)
		return depths[a] < depths[b]
	end)

	local stillLeft = {}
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
