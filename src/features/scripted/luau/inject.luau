--@include find-folders
-- Writes the harness and the test modules into the copy (Edit mode). Each
-- module is a fresh ModuleScript, so nothing reads a cached require; test
-- folders not on disk are removed, so the run is the disk's.
local entries = __ENTRIES__
local roots = findFolders()
if not roots.Server then return "ERROR no " .. __HARNESS_FOLDER__ .. " folder with a " .. __SERVER_MODULE__ .. " module (the PlayTest harness) in this place" end
if not roots.Client then return "ERROR no " .. __HARNESS_FOLDER__ .. " folder with a " .. __CLIENT_MODULE__ .. " module (the PlayTest harness) in this place" end
for _, side in { "Server", "Client" } do
	for _, folderName in __TEST_FOLDERS__ do
		local folder = roots[side]:FindFirstChild(folderName)
		if folder then folder:Destroy() end
	end
end
local count = 0
for _, entry in entries do
	local parent = roots[entry[1]]
	if entry[2] ~= "" then
		local folder = parent:FindFirstChild(entry[2])
		if not folder then folder = Instance.new("Folder"); folder.Name = entry[2]; folder.Parent = parent end
		parent = folder
	end
	-- Below the top of Units or Suites: inside the folder or module that holds it (written before it).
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
		count += 1
	end
end
return "OK " .. count .. " " .. roots.Server:GetFullName() .. " " .. roots.Client:GetFullName()
