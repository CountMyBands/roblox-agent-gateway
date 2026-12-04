--[[gateway:transfer-download]]
local BASE_URL = __BASE_URL__
local TOKEN = __TOKEN__
local KEY = __KEY__
local PARENT_PATH = __PARENT_PATH__
local KEEP = __KEEP__
--@include helpers
local parent, problem = resolvePath(PARENT_PATH)
if not parent then return "TRANSFER_ERROR: destination parent " .. problem end
local okHttp, response = pcall(withHttp, function()
	return HttpService:RequestAsync({
		Url = BASE_URL .. "/transfer/" .. KEY,
		Method = "GET",
		Headers = { ["X-Transfer-Token"] = TOKEN },
	})
end)
if not okHttp then return "TRANSFER_ERROR: HTTP GET failed: " .. tostring(response) end
if response.StatusCode == 404 then return "TRANSFER_ERROR: key '" .. KEY .. "' is not on the gateway (already consumed, expired, or never uploaded)." end
if not response.Success then return "TRANSFER_ERROR: gateway answered HTTP " .. tostring(response.StatusCode) .. ": " .. tostring(response.Body) end
local bytes = buffer.fromstring(response.Body)
local okDe, instances = pcall(function() return SerializationService:DeserializeInstancesAsync(bytes) end)
if not okDe then return "TRANSFER_ERROR: DeserializeInstancesAsync failed (" .. buffer.len(bytes) .. " bytes): " .. tostring(instances) end
local names = {}
for _, instance in ipairs(instances) do
	instance.Parent = parent
	table.insert(names, instance:GetFullName() .. " (" .. instance.ClassName .. ")")
end
local deleted = false
if not KEEP then
	local okDel, delResponse = pcall(withHttp, function()
		return HttpService:RequestAsync({ Url = BASE_URL .. "/transfer/" .. KEY, Method = "DELETE", Headers = { ["X-Transfer-Token"] = TOKEN } })
	end)
	deleted = okDel and delResponse.Success or false
end
return HttpService:JSONEncode({ status = "downloaded", key = KEY, bytes = buffer.len(bytes), count = #instances, parent = parent:GetFullName(), instances = names, deletedFromGateway = deleted, kept = KEEP })
