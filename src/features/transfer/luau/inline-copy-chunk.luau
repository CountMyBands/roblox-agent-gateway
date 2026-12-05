--[[gateway:inline-copy-chunk]]
local KEY = __KEY__
local INDEX = __INDEX__
local LAST = __LAST__
local HttpService = game:GetService("HttpService")
--@include base64
local folder = stash(KEY, false)
if not folder then return "TRANSFER_ERROR: staged chunks for key '" .. KEY .. "' are gone from ServerStorage." end
local value = folder:FindFirstChild(tostring(INDEX))
if not value then return "TRANSFER_ERROR: chunk " .. tostring(INDEX) .. " of key '" .. KEY .. "' is missing." end
local chunk = value.Value
if LAST then folder:Destroy() end
return HttpService:JSONEncode({ index = INDEX, chunk = chunk })
