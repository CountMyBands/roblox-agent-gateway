--[[gateway:transfer-upload]]
local BASE_URL = __BASE_URL__
local TOKEN = __TOKEN__
local PATHS = __PATHS__
local LABEL = __LABEL__
local REQUIRE_CLASS = __REQUIRE_CLASS__
local SOURCE = __SOURCE__
local FIRST = __FIRST__
local MAX_FILES = __MAX_FILES__
local MAX_BYTES = __MAX_BYTES__
local MAX_SECONDS = __MAX_SECONDS__
--@include helpers
--@include collect
local okHttp, response = pcall(withHttp, function()
	return HttpService:RequestAsync({
		Url = BASE_URL .. "/transfer?name=" .. HttpService:UrlEncode(LABEL) .. "&source=" .. HttpService:UrlEncode(game.Name .. " (" .. tostring(game.PlaceId) .. ")"),
		Method = "POST",
		Headers = { ["Content-Type"] = "application/octet-stream", ["X-Transfer-Token"] = TOKEN },
		Body = buffer.tostring(bytes),
	})
end)
if not okHttp then return "TRANSFER_ERROR: HTTP POST failed: " .. tostring(response) end
if not response.Success then return "TRANSFER_ERROR: gateway answered HTTP " .. tostring(response.StatusCode) .. ": " .. tostring(response.Body) end
local okJson, meta = pcall(function() return HttpService:JSONDecode(response.Body) end)
if not okJson or type(meta) ~= "table" or not meta.key then return "TRANSFER_ERROR: unexpected gateway reply: " .. tostring(response.Body) end
return HttpService:JSONEncode({ status = "uploaded", key = meta.key, bytes = buffer.len(bytes), count = #instances, instances = names, shortNames = shortNames, each = each, expiresAt = meta.expiresAt })
