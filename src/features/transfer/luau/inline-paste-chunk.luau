--[[gateway:inline-paste-chunk]]
local KEY = __KEY__
local INDEX = __INDEX__
local DATA = __DATA__
local HttpService = game:GetService("HttpService")
--@include base64
local folder = stash(KEY, true)
if INDEX == 1 then folder:ClearAllChildren() end
local value = Instance.new("StringValue")
value.Name = tostring(INDEX)
local ok, why = pcall(function() value.Value = DATA end)
if not ok then
	folder:Destroy()
	return "TRANSFER_ERROR: Studio did not take piece " .. INDEX .. " of the file: " .. tostring(why)
end
value.Parent = folder
return HttpService:JSONEncode({ index = INDEX, stored = #DATA })
