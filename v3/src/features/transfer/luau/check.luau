--[[gateway:transfer-check]]
local BASE_URL = __BASE_URL__
local TOKEN = __TOKEN__
--@include helpers
local report = { place = game.Name, placeId = game.PlaceId, serializationService = SerializationService ~= nil, gatewayUrl = BASE_URL, networkCapability = true, httpEnabled = false }
local okRead, readError = pcall(function() report.httpEnabled = HttpService.HttpEnabled end)
if not okRead then
	report.networkCapability = false
	report.networkError = tostring(readError)
end
local okToggle = okRead and ALLOW_TOGGLE and pcall(function()
	local before = HttpService.HttpEnabled
	HttpService.HttpEnabled = true
	report.canToggleHttp = HttpService.HttpEnabled == true
	HttpService.HttpEnabled = before
end)
if not okToggle then report.canToggleHttp = false end
local okHttp, response = false, report.networkError
if okRead then
	okHttp, response = pcall(withHttp, function()
		return HttpService:RequestAsync({ Url = BASE_URL .. "/transfer/ping", Method = "GET", Headers = { ["X-Transfer-Token"] = TOKEN } })
	end)
end
if okHttp then
	report.gatewayReachable = response.Success
	report.gatewayStatus = response.StatusCode
	if not response.Success then report.gatewayError = tostring(response.Body) end
else
	report.gatewayReachable = false
	report.gatewayError = tostring(response)
end
report.httpUsable = report.networkCapability and (report.httpEnabled or report.canToggleHttp) and report.gatewayReachable == true
report.mode = report.httpUsable and "http" or "inline"
report.ok = report.serializationService
return HttpService:JSONEncode(report)
