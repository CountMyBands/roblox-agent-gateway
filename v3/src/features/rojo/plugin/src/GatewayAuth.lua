--[[
	The one place this plugin's machine secret goes onto a request.

	The gateway writes a secret of this machine's own into GatewayConfig at
	install (it keeps only its hash). Every request the plugin makes carries
	it in the header GatewayConfig.SECRET_HEADER (the gateway's
	ROJO_PLUGIN_SECRET_HEADER): to the gateway's plugin API (Gateway.lua) and
	to the Rojo server address the gateway hands out (the Http package and
	ApiContext's WebSocket both call headers()). The gateway answers only
	requests that carry a valid one, and knows the machine from it.
]]

local GatewayConfig = require(script.Parent.GatewayConfig)

local GatewayAuth = {}

-- The headers for one request: extra (if any) plus the machine secret.
function GatewayAuth.headers(extra: { [string]: string }?): { [string]: string }
	local headers = {}
	if extra then
		for name, value in extra do
			headers[name] = value
		end
	end
	if GatewayConfig.SECRET ~= "" then
		headers[GatewayConfig.SECRET_HEADER] = GatewayConfig.SECRET
	end
	return headers
end

return GatewayAuth
