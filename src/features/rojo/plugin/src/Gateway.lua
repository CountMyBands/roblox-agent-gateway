--[[
	Talking to the Roblox Agent Gateway (RAG): its plugin API on
	localhost:GatewayConfig.PORT (this PC's gateway, or the hub's, carried to
	another machine by its app's link). The gateway is the one record of which
	window syncs which project, so this plugin asks it before every sync:

	  projects    every project the gateway knows, on any machine, with its
	              host machine, who syncs it, and what this window may do
	  report      every REPORT_SECONDS: what this window syncs now; the answer
	              may say to disconnect (the project moved elsewhere) and why
	  connect     a Sync or Move here: the lease first, then the address to
	              connect to (the gateway picks it: this PC, the app's tunnel,
	              Tailscale or LAN)
	  disconnect  this window stops syncing
	  code        the gateway's build, for the loader to swap in (Loader.lua)

	Every request carries the machine secret (GatewayAuth). The functions
	yield; they return nil when the gateway can't be reached.
	Server side: features/rojo/pluginApi.js.
]]

local HttpService = game:GetService("HttpService")
local CoreGui = game:GetService("CoreGui")

local GatewayConfig = require(script.Parent.GatewayConfig)
local GatewayAuth = require(script.Parent.GatewayAuth)
local PluginHost = require(script.Parent.PluginHost)

local Gateway = {}

Gateway.baseUrl = "http://localhost:" .. tostring(GatewayConfig.PORT)

-- The CoreGui folder this window's automation and identity live in
-- (AutomationApi makes it; rojo_connect stamps the window's id into it).
function Gateway.folder(): Folder?
	return CoreGui:FindFirstChild(GatewayConfig.FOLDER)
end

-- Who is asking: the gateway names the window from these (and the machine
-- from the secret).
function Gateway.identity()
	local folder = Gateway.folder()
	return {
		session = if folder then folder:GetAttribute("Session") else nil,
		studioId = if folder then folder:GetAttribute("StudioId") else nil,
		machine = GatewayConfig.MACHINE,
		placeId = game.PlaceId,
		place = game.Name,
		pluginVersion = GatewayConfig.VERSION,
		-- The build this copy was made from: the gateway reinstalls an older one.
		pluginBuild = GatewayConfig.BUILD,
		-- This panel shows the gateway's warnings in its banner (older ones get them in text they already show).
		banner = true,
		-- The loader's version: this plugin swaps a new build in without a restart (Loader.lua), and the build it
		-- could not swap in, if any (then the gateway falls back to asking for a restart).
		swap = PluginHost.loader(),
		swapFailed = PluginHost.failed(),
	}
end

-- One request with the gateway's headers and a JSON body: the raw response, or nil when nothing answered.
local function send(method: string, path: string, body: any?)
	local ok, response = pcall(function()
		return HttpService:RequestAsync({
			Url = Gateway.baseUrl .. path,
			Method = method,
			Headers = GatewayAuth.headers({ ["Content-Type"] = "application/json" }),
			Body = if body ~= nil then HttpService:JSONEncode(body) else nil,
		})
	end)
	return if ok then response else nil
end

-- One request. Returns the decoded answer and the HTTP status, or nil when
-- nothing answered.
function Gateway.request(method: string, path: string, body: any?): (any?, number?)
	local response = send(method, path, body)
	if not response then
		return nil, nil
	end
	local decoded, data = pcall(function()
		return HttpService:JSONDecode(response.Body)
	end)
	if not decoded or type(data) ~= "table" then
		return nil, response.StatusCode
	end
	return data, response.StatusCode
end

-- A plugin route with this window's identity merged into the body.
function Gateway.post(route: string, extra: { [string]: any }?)
	local body = Gateway.identity()
	if extra then
		for key, value in extra do
			body[key] = value
		end
	end
	return Gateway.request("POST", "/api/plugin/" .. route, body)
end

function Gateway.projects()
	return Gateway.post("projects")
end

-- connected: the project id this window syncs now, or is connecting to (or nil).
-- status: the sync's state ("Connecting", "Confirming", "Connected"...): the
-- gateway reconnects a dropped sync only once it has seen it Connected.
function Gateway.report(connected: string?, status: string?, errorMessage: string?, disconnected: string?)
	-- Never echo a request's secret in an error.
	if errorMessage and GatewayConfig.SECRET ~= "" and string.find(errorMessage, GatewayConfig.SECRET, 1, true) then
		errorMessage = nil
	end
	-- nil leaves the key out: the gateway reads that as "nothing synced here".
	return Gateway.post("report", {
		connected = if disconnected then nil else connected,
		status = status,
		errorMessage = errorMessage,
		disconnected = disconnected,
	})
end

-- takeover: Move here; confirm: the person confirmed it in the panel.
function Gateway.connect(projectId: string, takeover: boolean?, confirm: boolean?)
	return Gateway.post("connect", { project = projectId, takeover = takeover == true, confirm = confirm == true })
end

function Gateway.disconnect()
	return Gateway.post("disconnect")
end

-- The banner's Restart: the gateway saves this window, then closes and reopens it.
function Gateway.restart()
	return Gateway.post("restart")
end

-- The gateway's build to swap in (Loader.lua): the model's text, or nil.
function Gateway.code(): string?
	local response = send("POST", "/api/plugin/code", Gateway.identity())
	if not response or not response.Success then
		return nil
	end
	return response.Body
end

-- Starts a project's server (rojo_connect's start = true).
function Gateway.startProject(projectId: string)
	return Gateway.request("POST", "/api/projects/" .. HttpService:UrlEncode(projectId) .. "/start", {})
end

return Gateway
