-- Shared by every transfer script. HttpEnabled is raised only for the request
-- and restored afterwards (the MCP plugin context may toggle it), and only
-- while the transfer.allowToggleHttpEnabled rule allows it (ALLOW_TOGGLE).
local ALLOW_TOGGLE = __ALLOW_TOGGLE__
local HttpService = game:GetService("HttpService")
local SerializationService = game:GetService("SerializationService")
--@include resolve-path
local function withHttp(callback)
	local before = HttpService.HttpEnabled
	local toggled = false
	if not before and ALLOW_TOGGLE then
		local okSet = pcall(function() HttpService.HttpEnabled = true end)
		toggled = okSet and HttpService.HttpEnabled
	end
	local ok, result = pcall(callback)
	if toggled then pcall(function() HttpService.HttpEnabled = before end) end
	if not ok then error(result, 0) end
	return result
end
