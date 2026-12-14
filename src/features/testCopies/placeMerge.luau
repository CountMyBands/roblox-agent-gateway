--!strict
-- publish_place's merge, run by Lune on the hub (placeMerge.js writes this file next to the build and runs it).
--
-- It does to the downloaded place what the Rojo plugin's sync does to a Studio window (plugin Reconciler: hydrate,
-- diff, applyPatch), with the same input the plugin gets: the build server's tree (names, classes, the properties
-- Rojo's snapshot sets, ignoreUnknownInstances), and the property values from `rojo build` of the same export:
--
--   * each Rojo instance is paired with an existing child of the same Name and ClassName (several: the one whose
--     snapshot properties match best, up to the plugin's 32 candidates; else child order);
--   * a paired instance gets the snapshot's properties, and nothing else of it changes;
--   * an existing child Rojo does not know is removed only where ignoreUnknownInstances is off, and never one
--     that is not Archivable;
--   * a Rojo instance with no pair is added (cloned from the build), and references are pointed at the merged
--     instances.
--
-- Everything else in the place is left as it was. It also writes the downloaded place through the same serializer
-- unmerged (roundTrip), so the gateway can see what Lune itself would drop, and reads the previous publish's build
-- (prevBuild) for the drift check. The report (JSON) lists every change.
--
--   lune run placeMerge.luau <job.json>
local fs = require("@lune/fs")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local serde = require("@lune/serde")

type Virtual = { n: string, c: string, p: { string }, u: boolean, k: { string } }
type Job = {
	live: string,
	build: string,
	prevBuild: string?,
	out: string,
	roundTrip: string,
	report: string,
	tree: { root: string, instances: { [string]: Virtual } },
}

-- The plugin's limit on scored candidates (Reconciler/hydrate.lua MAX_CANDIDATES_TO_SCORE).
local MAX_CANDIDATES_TO_SCORE = 32
-- The plugin's fuzzy equality (Reconciler/trueEquals.lua).
local EPSILON = 0.0001
local COLOR_STEPS = 255
local SCRIPT_CLASSES = { Script = true, LocalScript = true, ModuleScript = true }

local job: Job = serde.decode("json", fs.readFile(process.args[1]))
local live = roblox.deserializePlace(fs.readFile(job.live))
local built = roblox.deserializePlace(fs.readFile(job.build))
local instances = job.tree.instances

-- The downloaded place through Lune's writer, unmerged: the gateway compares it with the download.
fs.writeFile(job.roundTrip, roblox.serializePlace(live))

local report = {
	scripts = { added = {}, changed = {}, removed = {} },
	instances = { added = 0, removed = 0, updated = 0 },
	removed = {},
	notSet = {},
	skipped = {} :: { [string]: number },
	properties = {} :: { [string]: number },
	drift = nil :: any,
	problems = {},
}

local function pathOf(instance: any): string
	local parts = {}
	local at = instance
	while at ~= nil and at.ClassName ~= "DataModel" do
		table.insert(parts, 1, at.Name)
		at = at.Parent
	end
	return table.concat(parts, "/")
end

local function fuzzy(a: number, b: number): boolean
	return math.abs(a - b) < EPSILON
end

-- Reconciler/trueEquals.lua, for Lune values (references compared through the pairing).
local function equals(a: any, b: any): boolean
	if a == b then
		return true
	end
	local ta, tb = typeof(a), typeof(b)
	if ta ~= tb then
		if ta == "number" and tb == "EnumItem" then
			return a == b.Value
		elseif ta == "EnumItem" and tb == "number" then
			return a.Value == b
		end
		return false
	end
	if ta == "number" then
		return (a ~= a and b ~= b) or fuzzy(a, b)
	elseif ta == "Color3" then
		return math.floor(a.R * COLOR_STEPS) == math.floor(b.R * COLOR_STEPS)
			and math.floor(a.G * COLOR_STEPS) == math.floor(b.G * COLOR_STEPS)
			and math.floor(a.B * COLOR_STEPS) == math.floor(b.B * COLOR_STEPS)
	elseif ta == "CFrame" then
		local ca, cb = { a:GetComponents() }, { b:GetComponents() }
		for i, v in ca do
			if not fuzzy(v, cb[i]) then
				return false
			end
		end
		return true
	elseif ta == "Vector3" then
		return fuzzy(a.X, b.X) and fuzzy(a.Y, b.Y) and fuzzy(a.Z, b.Z)
	elseif ta == "Vector2" then
		return fuzzy(a.X, b.X) and fuzzy(a.Y, b.Y)
	elseif ta == "table" then
		for k, v in a do
			if not equals(v, b[k]) then
				return false
			end
		end
		for k, v in b do
			if a[k] == nil and v ~= nil then
				return false
			end
		end
		return true
	end
	return false
end

local function attributesOf(instance: any): { [string]: any }
	local ok, value = pcall(function()
		return instance:GetAttributes()
	end)
	return if ok then value else {}
end

local function tagsOf(instance: any): { [string]: boolean }
	local set = {}
	local ok, value = pcall(function()
		return instance:GetTags()
	end)
	if ok then
		for _, tag in value do
			set[tag] = true
		end
	end
	return set
end

-- A snapshot property's value on an instance: Attributes and Tags as sets, the rest as Lune reads them.
local function read(instance: any, name: string): (boolean, any)
	if name == "Attributes" then
		return true, attributesOf(instance)
	elseif name == "Tags" then
		return true, tagsOf(instance)
	end
	return pcall(function()
		return instance[name]
	end)
end

-- builtToLive: each build instance's merged counterpart (paired or added), for references.
local builtToLive: { [any]: any } = {}

local function write(target: any, name: string, value: any)
	if name == "Attributes" then
		for key in attributesOf(target) do
			if value[key] == nil then
				target:SetAttribute(key, nil)
			end
		end
		for key, v in value do
			target:SetAttribute(key, v)
		end
	elseif name == "Tags" then
		local have = tagsOf(target)
		for tag in have do
			if not value[tag] then
				target:RemoveTag(tag)
			end
		end
		for tag in value do
			if not have[tag] then
				target:AddTag(tag)
			end
		end
	else
		target[name] = value
	end
end

-- Reconciler/countMatchingProperties.lua: how many snapshot properties (references aside) a candidate already has.
local function score(candidate: any, source: any, virtual: Virtual): number
	local n = 0
	for _, name in virtual.p do
		local okA, a = read(candidate, name)
		local okB, b = read(source, name)
		if okA and okB and typeof(b) ~= "Instance" and equals(a, b) then
			n += 1
		end
	end
	return n
end

-- id -> {live, built}: the pairing (Reconciler/hydrate.lua).
local pairs_: { [string]: { live: any, built: any } } = {}

local function hydrate(id: string, liveInstance: any, builtInstance: any)
	local virtual = instances[id]
	pairs_[id] = { live = liveInstance, built = builtInstance }
	builtToLive[builtInstance] = liveInstance
	local builtChildren = builtInstance:GetChildren()
	if #builtChildren ~= #virtual.k then
		error(`the build and the build server disagree under {pathOf(builtInstance)}: {#builtChildren} children, {#virtual.k} in the tree`)
	end
	local buckets: { [string]: { [string]: { cursor: number, list: { any } } } } = {}
	for _, child in liveInstance:GetChildren() do
		local ok, name, className = pcall(function()
			return child.Name, child.ClassName
		end)
		if ok then
			buckets[name] = buckets[name] or {}
			local bucket = buckets[name][className] or { cursor = 1, list = {} }
			buckets[name][className] = bucket
			table.insert(bucket.list, child)
		end
	end
	local visited: { [any]: boolean } = {}
	for index, childId in virtual.k do
		local child = instances[childId]
		local source = builtChildren[index]
		if source.Name ~= child.n or source.ClassName ~= child.c then
			error(`the build and the build server disagree at {pathOf(source)}: {source.ClassName} {source.Name}, the tree says {child.c} {child.n}`)
		end
		local bucket = buckets[child.n] and buckets[child.n][child.c]
		if bucket == nil then
			continue
		end
		while bucket.cursor <= #bucket.list and visited[bucket.list[bucket.cursor]] do
			bucket.cursor += 1
		end
		if bucket.cursor > #bucket.list then
			continue
		end
		local match
		if #bucket.list - bucket.cursor + 1 > MAX_CANDIDATES_TO_SCORE then
			match = bucket.list[bucket.cursor]
		else
			local best = -1
			for i = bucket.cursor, #bucket.list do
				local candidate = bucket.list[i]
				if not visited[candidate] then
					local s = score(candidate, source, child)
					if s > best then
						best, match = s, candidate
					end
				end
			end
		end
		visited[match] = true
		hydrate(childId, match, source)
	end
end

local function isScript(instance: any): boolean
	return SCRIPT_CLASSES[instance.ClassName] == true
end

local function noteAdded(instance: any)
	report.instances.added += 1
	if isScript(instance) then
		table.insert(report.scripts.added, pathOf(instance))
	end
	for _, child in instance:GetChildren() do
		noteAdded(child)
	end
end

local function noteRemoved(instance: any)
	report.instances.removed += 1
	if isScript(instance) then
		table.insert(report.scripts.removed, pathOf(instance))
	end
	for _, child in instance:GetChildren() do
		noteRemoved(child)
	end
end

-- References to point at merged instances once everything is paired or added: {target, name, builtValue}.
local refs: { { target: any, name: string, value: any } } = {}

-- An added instance: its clone and source walked with the tree (every build instance has an id there), so each
-- reference in the snapshot is pointed at the merged instance afterwards, inside the clone or elsewhere.
local function addSubtree(id: string, source: any, clone: any)
	builtToLive[source] = clone
	for _, name in instances[id].p do
		local ok, value = read(source, name)
		if ok and typeof(value) == "Instance" then
			table.insert(refs, { target = clone, name = name, value = value })
		end
	end
	local sources, clones = source:GetChildren(), clone:GetChildren()
	for index, childId in instances[id].k do
		addSubtree(childId, sources[index], clones[index])
	end
end

local function apply(id: string)
	local pair = pairs_[id]
	local virtual = instances[id]
	local target, source = pair.live, pair.built
	local changed = false
	for _, name in virtual.p do
		local okSource, value = read(source, name)
		if not okSource then
			local key = `{source.ClassName}.{name}`
			report.skipped[key] = (report.skipped[key] or 0) + 1
			continue
		end
		if typeof(value) == "Instance" then
			table.insert(refs, { target = target, name = name, value = value })
			continue
		end
		local okTarget, existing = read(target, name)
		if okTarget and equals(existing, value) then
			continue
		end
		local ok, err = pcall(write, target, name, value)
		if ok then
			changed = true
			local key = `{target.ClassName}.{name}`
			report.properties[key] = (report.properties[key] or 0) + 1
		else
			table.insert(report.notSet, { path = pathOf(target), property = name, error = tostring(err) })
		end
	end
	if changed then
		report.instances.updated += 1
		if isScript(target) then
			table.insert(report.scripts.changed, pathOf(target))
		end
	end

	local paired: { [any]: boolean } = {}
	for _, childId in virtual.k do
		if pairs_[childId] then
			paired[pairs_[childId].live] = true
		end
	end
	for _, child in target:GetChildren() do
		if paired[child] then
			continue
		end
		local okArchivable, archivable = pcall(function()
			return child.Archivable
		end)
		if okArchivable and archivable == false then
			continue
		end
		if not virtual.u then
			table.insert(report.removed, { path = pathOf(child), class = child.ClassName, explained = false })
			noteRemoved(child)
			child.Parent = nil
		end
	end
	for index, childId in virtual.k do
		if pairs_[childId] then
			apply(childId)
		else
			local childSource = source:GetChildren()[index]
			local clone = childSource:Clone()
			clone.Parent = target
			addSubtree(childId, childSource, clone)
			noteAdded(clone)
		end
	end
end

-- Every path in a build (removals are explained by the previous publish's build and this one).
local function pathSet(root: any): { [string]: boolean }
	local set = {}
	for _, d in root:GetDescendants() do
		set[pathOf(d)] = true
	end
	return set
end
local prevPaths: { [string]: boolean }? = nil

-- Drift: each script of the previous publish's build, against the downloaded place at the same path (before the merge).
if job.prevBuild then
	local prev = roblox.deserializePlace(fs.readFile(job.prevBuild))
	prevPaths = pathSet(prev)
	local byPath: { [string]: { any } } = {}
	for _, d in live:GetDescendants() do
		if isScript(d) then
			local p = pathOf(d)
			byPath[p] = byPath[p] or {}
			table.insert(byPath[p], d)
		end
	end
	-- Scripts sharing a path are matched by their Source first, whatever their order.
	local drift = { changed = {}, missing = {}, checked = 0 }
	local used: { [any]: boolean } = {}
	local unmatched = {}
	for _, d in prev:GetDescendants() do
		if isScript(d) then
			drift.checked += 1
			local same
			for _, here in byPath[pathOf(d)] or {} do
				if not used[here] and here.Source == d.Source then
					same = here
					break
				end
			end
			if same then
				used[same] = true
			else
				table.insert(unmatched, d)
			end
		end
	end
	for _, d in unmatched do
		local p = pathOf(d)
		local other
		for _, here in byPath[p] or {} do
			if not used[here] then
				other = here
				break
			end
		end
		if other then
			used[other] = true
			table.insert(drift.changed, p)
		else
			table.insert(drift.missing, p)
		end
	end
	report.drift = drift
end

local ok, err = pcall(function()
	local rootId = job.tree.root
	hydrate(rootId, live, built)
	apply(rootId)
	for _, ref in refs do
		local mapped = builtToLive[ref.value]
		if mapped == nil then
			table.insert(report.notSet, { path = pathOf(ref.target), property = ref.name, error = "points at an instance outside the build" })
		else
			local okExisting, existing = read(ref.target, ref.name)
			if not (okExisting and existing == mapped) then
				ref.target[ref.name] = mapped
			end
		end
	end
end)
if not ok then
	table.insert(report.problems, tostring(err))
end

-- A removal is explained when the previous publish's build had that path and this build has not.
local newPaths = pathSet(built)
for _, removed in report.removed do
	removed.explained = prevPaths ~= nil and (prevPaths :: any)[removed.path] == true and not newPaths[removed.path]
end

if #report.problems == 0 then
	fs.writeFile(job.out, roblox.serializePlace(live))
end
fs.writeFile(job.report, serde.encode("json", report))
