-- Edit: an empty box for each of the run's staged models, in a folder of the gateway's own. The transfer puts each file's
-- instances in its box; models-place.luau checks them and moves them on. Answers "MODELS_STAGED <boxes>".
local service = game:GetService(__SERVICE__)
local NAME = __NAME__
for _, old in service:GetChildren() do
	if old.Name == NAME then old:Destroy() end
end
local folder = Instance.new("Folder")
folder.Name = NAME
for i = 1, __COUNT__ do
	local box = Instance.new("Folder")
	box.Name = tostring(i)
	box.Parent = folder
end
folder.Parent = service
return "MODELS_STAGED " .. #folder:GetChildren()
