--@include find-folders
-- Writes the harness and the test modules into the copy (Edit mode), in one or
-- more parts (PLAYTESTS_SCRIPTED_INJECT_PART_BYTES): each part writes its
-- modules into a staging folder away from the harness; the last part then
-- swaps them in at once, so a part that fails leaves the copy's harness as it
-- was. Each module is a fresh ModuleScript, so nothing reads a cached require;
-- test folders not on disk are removed, so the run is the disk's.
local FIRST = __FIRST__
local LAST = __LAST__
local entries = __ENTRIES__
local roots = findFolders()
if not roots.Server then return "ERROR no " .. __HARNESS_FOLDER__ .. " folder with a " .. __SERVER_MODULE__ .. " module (the PlayTest harness) in this place" end
if not roots.Client then return "ERROR no " .. __HARNESS_FOLDER__ .. " folder with a " .. __CLIENT_MODULE__ .. " module (the PlayTest harness) in this place" end
local service = game:GetService(__STAGING_SERVICE__)
local staging = service:FindFirstChild(__STAGING_NAME__)
if FIRST and staging then
	-- Left by a write that failed part-way: never mixed into this one.
	staging:Destroy()
	staging = nil
end
if not staging then
	if not FIRST then return "ERROR the parts written before this one are gone from " .. __STAGING_SERVICE__ .. "." .. __STAGING_NAME__ end
	staging = Instance.new("Folder")
	staging.Name = __STAGING_NAME__
	staging.Parent = service
end
local sides = {}
for _, side in { "Server", "Client" } do
	local folder = staging:FindFirstChild(side)
	if not folder then folder = Instance.new("Folder"); folder.Name = side; folder.Parent = staging end
	sides[side] = folder
end
for _, entry in entries do
	local parent = sides[entry[1]]
	if entry[2] ~= "" then
		local folder = parent:FindFirstChild(entry[2])
		if not folder then folder = Instance.new("Folder"); folder.Name = entry[2]; folder.Parent = parent end
		parent = folder
	end
	-- Below the top of Units or Suites: inside the folder or module that holds it (written before it, maybe in an earlier part).
	for _, name in entry[5] or {} do
		local inside = parent:FindFirstChild(name)
		if not inside then inside = Instance.new("Folder"); inside.Name = name; inside.Parent = parent end
		parent = inside
	end
	local old = parent:FindFirstChild(entry[3])
	if old then old:Destroy() end
	if entry[4] == nil then
		local folder = Instance.new("Folder")
		folder.Name = entry[3]
		folder.Parent = parent
	else
		local module = Instance.new("ModuleScript")
		module.Name = entry[3]
		module.Source = entry[4]
		module.Parent = parent
	end
end
if not LAST then return "STAGED " .. #entries end

-- The swap: the old test folders out, everything staged in.
for _, side in { "Server", "Client" } do
	for _, folderName in __TEST_FOLDERS__ do
		local folder = roots[side]:FindFirstChild(folderName)
		if folder then folder:Destroy() end
	end
end
local count = 0
for _, item in staging:GetDescendants() do
	if item:IsA("ModuleScript") then count += 1 end
end
for _, side in { "Server", "Client" } do
	local root = roots[side]
	for _, child in sides[side]:GetChildren() do
		local live = root:FindFirstChild(child.Name)
		if child:IsA("Folder") and live and live:IsA("Folder") then
			-- The other side's test folder, moved in just now (both sides share one harness folder).
			for _, inner in child:GetChildren() do
				local same = live:FindFirstChild(inner.Name)
				if same then same:Destroy() end
				inner.Parent = live
			end
		else
			if live then live:Destroy() end
			child.Parent = root
		end
	end
end
staging:Destroy()
-- Where the two folders are, names from game (a service by its class: its name can be changed), for the code check.
local function pathOf(item)
	local names = {}
	while item ~= game do
		table.insert(names, 1, if item.Parent == game then item.ClassName else item.Name)
		item = item.Parent
	end
	return names
end
local at = game:GetService("HttpService"):JSONEncode({ Server = pathOf(roots.Server), Client = pathOf(roots.Client) })
-- The last word: ContentProvider's request queue in Edit now (a place still loading its assets), for the gateway's Play-crash log.
return "OK " .. count .. " " .. roots.Server:GetFullName() .. " " .. roots.Client:GetFullName() .. " AT " .. at .. " LOADQ " .. game:GetService("ContentProvider").RequestQueueSize
