--@include source-hash
--@include find-folders
-- SOURCES_CHECK: compares every script here with the run's list (scriptList.js) and answers what it found as JSON.
-- Edit, before Play: first the scripts that came into the place from the live project folder and are not in the run's code
-- (LIVE_ONLY) are taken out of this copy. Then a script that is missing, different or extra stops the run; one that lives only in the place, where
-- the project leaves room for it, is counted, and stops the run too when the project lists its place-only scripts
-- (placeScripts.js) and it is not on that list. When all is right the copy is stamped with the run and the list.
-- Play, after boot: a listed script that is here must be the listed one, and the stamp must be the run's; one that is
-- not here (server-only code on a client, or removed by the game as it booted) is counted by where it belongs.
local HttpService = game:GetService("HttpService")
local PLAY = __PLAY__
local SKIP = __SKIP_SERVICES__
local SEP = "\1"
local startedAt = os.clock()
-- {Listed: the project has a list of its place-only scripts, Scripts: how many it expects, by "<path>\t<class>"}
local LIST_OF_PLACE = HttpService:JSONDecode(__PLACE_SCRIPTS__)
-- Scripts the live project folder has and the run's code has not, as "<path>\t<class>" (scriptList.js liveOnly).
local LIVE_ONLY = {}
for _, key in HttpService:JSONDecode(__LIVE_ONLY__) do
	LIVE_ONLY[key] = true
end
local function shown(path)
	return (string.gsub(path, SEP, "."))
end

-- The list: at each path, the scripts there, and whether the project keeps what it does not know about there.
local wanted, keeps, total = {}, {}, 0
local function flatten(node, path)
	local keep = node[3] == 1
	keeps[path] = if keeps[path] == nil then keep else keeps[path] and keep
	if node[4] ~= "" then
		total += 1
		local here = wanted[path]
		if not here then here = {}; wanted[path] = here end
		table.insert(here, { class = node[2], hash = node[4] })
	end
	for _, child in node[5] do
		-- A service goes by its class: its name can be changed.
		flatten(child, if path == "" then child[2] else path .. SEP .. child[1])
	end
end
flatten(HttpService:JSONDecode(__LIST__), "")

local paths = { [game] = "" }
local function pathOf(item)
	local known = paths[item]
	if known then return known end
	local parent = item.Parent
	if not parent then return "?" end
	local path = if parent == game then item.ClassName else pathOf(parent) .. SEP .. item.Name
	paths[item] = path
	return path
end
local function kept(item)
	local above = item.Parent
	while above do
		local keep = keeps[pathOf(above)]
		if keep ~= nil then return keep end
		above = above.Parent
	end
	return true
end

local here, unreadable = {}, {}
for _, service in game:GetChildren() do
	local ok, class = pcall(function() return service.ClassName end)
	if ok and not table.find(SKIP, class) then
		for _, item in service:GetDescendants() do
			if item:IsA("LuaSourceContainer") then
				local path = pathOf(item)
				if PLAY and not wanted[path] then continue end
				local read, source = pcall(function() return item.Source end)
				if read then
					table.insert(here, { item = item, path = path, class = item.ClassName, hash = sourceHash(source) })
				else
					table.insert(unreadable, path)
				end
			end
		end
	end
end

-- A sync may leave them: a folder's own settings can tell Rojo to keep what it does not know. One that holds a script
-- neither the run's code nor the live folder has stays, with that script, for the comparison below to judge.
local removed = {}
if not PLAY and next(LIVE_ONLY) then
	local byItem, gone = {}, {}
	for _, found in here do
		byItem[found.item] = found
	end
	local function leaves(found)
		return LIVE_ONLY[found.path .. "\t" .. found.class] == true
	end
	for _, found in here do
		if gone[found.item] or not leaves(found) then continue end
		local with, known = { found }, true
		for _, item in found.item:GetDescendants() do
			if item:IsA("LuaSourceContainer") then
				local inside = byItem[item]
				if not inside or not (leaves(inside) or wanted[inside.path]) then known = false; break end
				table.insert(with, inside)
			end
		end
		if known and pcall(function() found.item:Destroy() end) then
			for _, each in with do
				gone[each.item] = true
				if leaves(each) then table.insert(removed, each.path .. "\t" .. each.class) end
			end
		end
	end
	local stay = {}
	for _, found in here do
		if not gone[found.item] then table.insert(stay, found) end
	end
	here = stay
end

local matched, others = 0, {}
for _, found in here do
	local list = wanted[found.path]
	local at = nil
	for i, want in list or {} do
		if want.class == found.class and want.hash == found.hash then at = i; break end
	end
	if at then
		matched += 1
		table.remove(list, at)
	else
		table.insert(others, found)
	end
end
local different, extra, missing, placeOnly, unlisted, notThere = {}, {}, {}, {}, {}, {}
for _, found in others do
	local list = wanted[found.path]
	if list and #list > 0 then
		table.remove(list, 1)
		table.insert(different, found.path)
	elseif list or not kept(found.item) then
		table.insert(extra, found.path)
	else
		table.insert(placeOnly, found.path .. "\t" .. found.class .. "\t" .. found.hash)
		if LIST_OF_PLACE.Listed then
			local key = shown(found.path) .. "\t" .. found.class
			local left = LIST_OF_PLACE.Scripts[key] or 0
			LIST_OF_PLACE.Scripts[key] = left - 1
			if left < 1 then table.insert(unlisted, found.path .. "\t" .. found.class) end
		end
	end
end
if not PLAY then
	for key, left in LIST_OF_PLACE.Scripts do
		for _ = 1, left do table.insert(notThere, key) end
	end
end
local away = {}
for path, list in wanted do
	for _ = 1, #list do
		table.insert(missing, path)
		local service = string.split(path, SEP)[1]
		away[service] = (away[service] or 0) + 1
	end
end

-- The harness the suites will use is the first in the place: it must be the listed one.
if not PLAY then
	local roots, harness = findFolders(), HttpService:JSONDecode(__HARNESS__)
	for side, path in harness do
		local found = roots[side] and pathOf(roots[side]) or "?"
		if found ~= path then table.insert(extra, found) end
	end
end

local storage = game:GetService("ReplicatedStorage")
local ok = #different == 0 and #unreadable == 0 and (PLAY or (#extra == 0 and #missing == 0 and #unlisted == 0))
if ok and not PLAY then storage:SetAttribute(__STAMP_ATTRIBUTE__, __STAMP__) end
local function some(list)
	table.sort(list)
	return { Count = #list, Names = table.move(list, 1, math.min(#list, __NAMED__), 1, table.create(__NAMED__)) }
end
table.sort(placeOnly)
table.sort(removed)
local own, scripts = {}, {}
for i, line in placeOnly do
	local part = string.split(line, "\t")
	table.insert(own, part[1])
	if i <= __PLACE_SCRIPTS_SHOWN__ then table.insert(scripts, part[1] .. "\t" .. part[2]) end
end
return HttpService:JSONEncode({
	Ok = ok, Total = total, Matched = matched, Stamp = storage:GetAttribute(__STAMP_ATTRIBUTE__),
	Different = some(different), Unreadable = some(unreadable), Extra = some(extra), Missing = some(missing), Away = away,
	PlaceOnly = { Count = #placeOnly, Hash = if #placeOnly > 0 then sourceHash(table.concat(placeOnly, "\n")) else nil, Names = some(own).Names, Scripts = scripts },
	Removed = { Count = #removed, Scripts = table.move(removed, 1, math.min(#removed, __PLACE_SCRIPTS_SHOWN__), 1, table.create(8)) },
	Unlisted = some(unlisted), NotThere = some(notThere),
	-- A place still loading its assets as Play is about to start (the gateway's Play-crash log).
	LoadQueue = if PLAY then nil else game:GetService("ContentProvider").RequestQueueSize,
	Seconds = math.floor((os.clock() - startedAt) * 1000) / 1000,
})
