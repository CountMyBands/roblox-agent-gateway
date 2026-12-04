--[[gateway:inline-paste-end]]
local KEY = __KEY__
local PARENT_PATH = __PARENT_PATH__
local CHUNKS = __CHUNKS__
local EXPECTED_BYTES = __EXPECTED_BYTES__
--@include helpers
--@include base64
local parent, problem = resolvePath(PARENT_PATH)
if not parent then return "TRANSFER_ERROR: destination parent " .. problem end
local folder = stash(KEY, false)
if not folder then return "TRANSFER_ERROR: staged chunks for key '" .. KEY .. "' are gone from ServerStorage." end
local pieces = {}
for i = 1, CHUNKS do
	local value = folder:FindFirstChild(tostring(i))
	if not value then folder:Destroy() return "TRANSFER_ERROR: chunk " .. i .. " of " .. CHUNKS .. " never arrived." end
	pieces[i] = value.Value
end
folder:Destroy()
local okDecode, raw = pcall(b64decode, table.concat(pieces))
if not okDecode then return "TRANSFER_ERROR: base64 decode failed: " .. tostring(raw) end
if #raw ~= EXPECTED_BYTES then return "TRANSFER_ERROR: decoded " .. #raw .. " bytes but expected " .. EXPECTED_BYTES end
local bytes = buffer.fromstring(raw)
local okDe, instances = pcall(function() return SerializationService:DeserializeInstancesAsync(bytes) end)
if not okDe then return "TRANSFER_ERROR: DeserializeInstancesAsync failed (" .. #raw .. " bytes): " .. tostring(instances) end
local names = {}
for _, instance in ipairs(instances) do
	instance.Parent = parent
	table.insert(names, instance:GetFullName() .. " (" .. instance.ClassName .. ")")
end
return HttpService:JSONEncode({ status = "pasted", key = KEY, bytes = #raw, count = #instances, parent = parent:GetFullName(), instances = names })
