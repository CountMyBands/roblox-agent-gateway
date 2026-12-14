--!strict
-- Fixture places for publish-merge.test.mjs, made with Lune's own writer.
--   lune run publish-merge-places.luau make <folder>   writes live.rbxl, build.rbxl and previous.rbxl
--   lune run publish-merge-places.luau dump <place>    prints the place as JSON: every instance by path
local fs = require("@lune/fs")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local serde = require("@lune/serde")
local Instance = roblox.Instance

local function new(className: string, name: string, parent: any, props: { [string]: any }?): any
	local i = Instance.new(className)
	i.Name = name
	for k, v in props or {} do
		i[k] = v
	end
	i.Parent = parent
	return i
end

local function pathOf(instance: any): string
	local parts = {}
	local at = instance
	while at ~= nil and at.ClassName ~= "DataModel" do
		table.insert(parts, 1, at.Name)
		at = at.Parent
	end
	return table.concat(parts, "/")
end

local mode, at = process.args[1], process.args[2]

if mode == "make" then
	-- The place as it is live: Studio-made content, the scripts the last publish put there (one edited by hand
	-- since), and leftovers inside a folder Rojo fully manages.
	local live = Instance.new("DataModel")
	local workspace = new("Workspace", "Workspace", live)
	new("Part", "Map", workspace, { CFrame = roblox.CFrame.new(10, 20, 30), Size = roblox.Vector3.new(4, 1, 2) })
	local rs = new("ReplicatedStorage", "ReplicatedStorage", live)
	new("Folder", "StudioOnly", rs)
	local shared = new("Folder", "Shared", rs)
	new("ModuleScript", "Main", shared, { Source = "return 'old main'" })
	new("ModuleScript", "Old", shared, { Source = "return 'old'" })
	new("Model", "Junk", shared)
	new("Folder", "Hidden", shared, { Archivable = false })
	new("ModuleScript", "Dup", shared, { Source = "return 'a'" })
	new("ModuleScript", "Dup", shared, { Source = "return 'b'" })
	local sss = new("ServerScriptService", "ServerScriptService", live)
	local server = new("Script", "Server", sss, { Source = "print('server v1, edited in Studio')" })
	server:SetAttribute("Stale", 1)
	server:AddTag("OldTag")

	-- The commit's build (rojo build): Shared fully managed, the services not.
	local build = Instance.new("DataModel")
	local brs = new("ReplicatedStorage", "ReplicatedStorage", build)
	local bshared = new("Folder", "Shared", brs)
	local main = new("ModuleScript", "Main", bshared, { Source = "return 'new main'" })
	new("ModuleScript", "Dup", bshared, { Source = "return 'b'" })
	local added = new("Folder", "Added", bshared)
	new("ModuleScript", "New", added, { Source = "return 'new'" })
	new("ObjectValue", "Link", added, { Value = main })
	local bsss = new("ServerScriptService", "ServerScriptService", build)
	local bserver = new("Script", "Server", bsss, { Source = "print('server v2')" })
	bserver:SetAttribute("Speed", 16)
	bserver:AddTag("Fresh")

	-- The commit published last: Old was its own, Gone too (no longer in the place).
	local previous = Instance.new("DataModel")
	local prs = new("ReplicatedStorage", "ReplicatedStorage", previous)
	local pshared = new("Folder", "Shared", prs)
	new("ModuleScript", "Main", pshared, { Source = "return 'old main'" })
	new("ModuleScript", "Old", pshared, { Source = "return 'old'" })
	new("ModuleScript", "Gone", pshared, { Source = "return 'gone'" })
	new("ModuleScript", "Dup", pshared, { Source = "return 'b'" })
	local psss = new("ServerScriptService", "ServerScriptService", previous)
	new("Script", "Server", psss, { Source = "print('server v1')" })

	fs.writeFile(at .. "/live.rbxl", roblox.serializePlace(live))
	fs.writeFile(at .. "/build.rbxl", roblox.serializePlace(build))
	fs.writeFile(at .. "/previous.rbxl", roblox.serializePlace(previous))
elseif mode == "dump" then
	local place = roblox.deserializePlace(fs.readFile(at))
	local out = {}
	for _, d in place:GetDescendants() do
		local entry: { [string]: any } = { class = d.ClassName }
		if d:IsA("LuaSourceContainer") then
			entry.source = d.Source
		end
		if d.ClassName == "ObjectValue" then
			entry.value = if d.Value then pathOf(d.Value) else nil
		end
		if d:IsA("BasePart") then
			entry.position = { d.CFrame.Position.X, d.CFrame.Position.Y, d.CFrame.Position.Z }
		end
		local attributes = d:GetAttributes()
		if next(attributes) then
			entry.attributes = attributes
		end
		local tags = d:GetTags()
		if #tags > 0 then
			entry.tags = tags
		end
		local p = pathOf(d)
		out[p] = out[p] or {}
		table.insert(out[p], entry)
	end
	print(serde.encode("json", out))
end
