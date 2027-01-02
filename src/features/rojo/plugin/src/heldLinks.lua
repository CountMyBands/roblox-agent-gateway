--[[
	The links an instance holds to others, such as a weld's Part0 or a model's
	PrimaryPart, kept over a swap by `ServeSession:__replaceInstances`.

	A replacement comes without them, and the server's ref patch names only the
	links that point to a swapped instance, not the ones it holds to an instance
	that stayed.
]]
local Packages = script.Parent.Parent.Packages
local Log = require(Packages.Log)
local classes = require(Packages.RbxDom.database).Classes

local Reconciler = script.Parent.Reconciler
local getProperty = require(Reconciler.getProperty)
local setProperty = require(Reconciler.setProperty)

local namesOfClass: { [string]: { string } } = {}

-- The properties of a class that hold a link, are saved and can be set.
local function linkNames(className: string): { string }
	local known = namesOfClass[className]
	if known then
		return known
	end
	local names = {}
	local class = classes[className]
	while class do
		for name, property in class.Properties do
			local canonical = property.Kind.Canonical
			if
				canonical
				and property.DataType.Value == "Ref"
				and property.Scriptability == "ReadWrite"
				and canonical.Serialization ~= "DoesNotSerialize"
			then
				table.insert(names, name)
			end
		end
		class = classes[class.Superclass]
	end
	namesOfClass[className] = names
	return names
end

local heldLinks = {}

--[[
	Every link the old instances of `swaps` hold. To be called before the first
	swap: a model lets go of its PrimaryPart when its children move out.
]]
function heldLinks.of(instanceMap, swaps)
	local links = {}
	for _, swap in swaps do
		for _, name in linkNames(swap.oldInstance.ClassName) do
			local success, target = getProperty(swap.oldInstance, name)
			if success and target ~= nil then
				table.insert(links, {
					holder = swap.id,
					name = name,
					target = target,
					targetId = instanceMap.fromInstances[target],
				})
			end
		end
	end
	return links
end

--[[
	Sets each link again that its holder lacks now. One that can't be set is
	added to `unappliedPatch`.
]]
function heldLinks.restore(instanceMap, links, unappliedPatch)
	for _, link in links do
		local holder = instanceMap.fromIds[link.holder]
		local success, held = getProperty(holder, link.name)
		if not success or held ~= nil then
			continue
		end

		-- The target may have been swapped as well.
		local target = link.targetId and instanceMap.fromIds[link.targetId] or link.target
		instanceMap:pauseInstance(holder)
		local setSuccess = setProperty(holder, link.name, target)
		local _, now = getProperty(holder, link.name)
		if setSuccess and now == target then
			continue
		end

		Log.warn("{}.{} lost its link to {} during sync replacement", holder:GetFullName(), link.name, target.Name)
		if link.targetId then
			table.insert(unappliedPatch.updated, {
				id = link.holder,
				changedProperties = { [link.name] = { Ref = link.targetId } },
			})
		end
	end
end

return heldLinks
