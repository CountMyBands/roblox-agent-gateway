--!strict
-- Lays a Rojo build over a snapshot of the real place, the way a live Rojo
-- sync would, so the result is the place with the repo's code in it
-- (lib/test-copies.js runs this with Lune on the hub PC).
--
--   lune run place-merge.luau <snapshot.rbxl> <build.rbxl> <tree.json> <out.rbxl>
--
-- tree.json is the project's tree reduced to what the merge needs, per node:
-- { path, ignoreUnknown?, properties, children }. Rojo's rules:
--   - A project node without $path only names children; anything else in the
--     snapshot under it is kept (unknown instances are ignored by default).
--   - A node with $path takes its children from the files; unknown instances
--     in the snapshot are removed unless $ignoreUnknownInstances is true.
--   - Instances that come from files (not named in the project) are replaced
--     whole, so their own extras go too, as a sync would remove them.
-- Only the properties a project node sets are written onto the snapshot's
-- instance, so services keep their own settings (Lighting, Workspace, ...).
-- Prints one JSON line of counts.

local fs = require("@lune/fs")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local serde = require("@lune/serde")

type Node = { path: boolean, ignoreUnknown: boolean?, properties: { string }, children: { [string]: Node } }

local snapshotPath, buildPath, treePath, outPath = process.args[1], process.args[2], process.args[3], process.args[4]
if not (snapshotPath and buildPath and treePath and outPath) then
	error("usage: place-merge.luau <snapshot.rbxl> <build.rbxl> <tree.json> <out.rbxl>")
end

local function readPlace(file: string)
	return roblox.deserializePlace(fs.readFile(file))
end

local snapshot = readPlace(snapshotPath)
local build = readPlace(buildPath)
local tree: Node = serde.decode("json", fs.readFile(treePath))

local counts = { replaced = 0, added = 0, removed = 0, updated = 0 }

local SCRIPT_CLASSES = { Script = true, LocalScript = true, ModuleScript = true }

local function takeMatch(children: { any }, used: { [number]: boolean }, name: string, className: string)
	for index, child in children do
		if not used[index] and child.Name == name and child.ClassName == className then
			used[index] = true
			return child
		end
	end
	return nil
end

local function applyProperties(target: any, built: any, node: Node)
	for _, name in node.properties do
		if name == "Attributes" then
			for key, value in built:GetAttributes() do
				target:SetAttribute(key, value)
			end
		else
			target[name] = built[name]
		end
	end
	-- A project node pointing at a script file: the file is its Source.
	if node.path and SCRIPT_CLASSES[built.ClassName] and target.Source ~= built.Source then
		target.Source = built.Source
		counts.updated += 1
	end
end

local function overlay(target: any, built: any, node: Node)
	local ignoreUnknown = node.ignoreUnknown
	if ignoreUnknown == nil then
		ignoreUnknown = not node.path
	end
	local existing = target:GetChildren()
	local used: { [number]: boolean } = {}
	for _, child in built:GetChildren() do
		local childNode = node.children[child.Name]
		-- Without $path only the project's own children can be in the build.
		if not node.path and not childNode then
			continue
		end
		local match = takeMatch(existing, used, child.Name, child.ClassName)
		if childNode and match then
			applyProperties(match, child, childNode)
			overlay(match, child, childNode)
		else
			if match then
				match:Destroy()
				counts.replaced += 1
			else
				counts.added += 1
			end
			child:Clone().Parent = target
		end
	end
	if not ignoreUnknown then
		for index, child in existing do
			if not used[index] then
				child:Destroy()
				counts.removed += 1
			end
		end
	end
end

overlay(snapshot, build, tree)

local out = roblox.serializePlace(snapshot, string.lower(outPath):sub(-6) == ".rbxlx")
fs.writeFile(outPath, out)
print(serde.encode("json", counts))
