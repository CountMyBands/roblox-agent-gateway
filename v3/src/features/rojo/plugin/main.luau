-- Agent Gateway Rojo: keeps this Studio window's Rojo sync in line with the
-- gateway's leases, so the gateway always knows which window syncs which
-- project. Rojo Multiplex (CoreGui[Config.ENGINE]) does the syncing; this
-- plugin decides, with the gateway, what it may sync:
--   every REPORT_SECONDS it tells the gateway what is synced here (also a
--   sync started by hand in Multiplex's own widget) and obeys the answer: a
--   sync this window holds no lease for is disconnected, saying why;
--   Connect asks the gateway for this window's project (the same lease rules
--   as agents: one window at a time, takeover only when asked, never from
--   the user's own Studio), then connects Multiplex to that project only.
-- Its report also sits in CoreGui[Config.FOLDER] as attributes, where
-- execute_luau can read it and rojo_connect stamps the window's gateway id.
-- Generated into AgentGatewayRojo.rbxmx by features/rojo/plugin/model.js,
-- with the values in its Config module. Contract: features/rojo/pluginApi.js.

local HttpService = game:GetService("HttpService")
local CoreGui = game:GetService("CoreGui")
local RunService = game:GetService("RunService")

local Config = require(script:WaitForChild("Config"))

if RunService:IsRunning() then
	return -- a play session's copy of the plugin stays out of it
end

local BASE = "http://localhost:" .. tostring(Config.PORT) .. "/api/plugin/"

local folder = CoreGui:FindFirstChild(Config.FOLDER)
if not folder then
	folder = Instance.new("Folder")
	folder.Name = Config.FOLDER
	folder.Parent = CoreGui
end
if not folder:GetAttribute("Session") then
	folder:SetAttribute("Session", HttpService:GenerateGUID(false))
end
folder:SetAttribute("PluginVersion", Config.VERSION)

local state = { offline = false, busy = false, message = "", holds = nil, offer = nil, takeover = false }

local function engine()
	return CoreGui:FindFirstChild(Config.ENGINE)
end

-- The project Multiplex syncs here now, or nil.
local function syncing()
	local e = engine()
	if not e then
		return nil
	end
	local ok, status = pcall(function()
		return e.GetStatus:Invoke()
	end)
	if ok and type(status) == "table" and status.connected then
		return status.projectId
	end
	return nil
end

local function stopEngine()
	local e = engine()
	if e then
		pcall(function()
			e.Disconnect:Invoke()
		end)
	end
end

local function identity()
	return {
		session = folder:GetAttribute("Session"),
		studioId = folder:GetAttribute("StudioId"),
		machine = Config.MACHINE,
		placeId = game.PlaceId,
		place = game.Name,
		pluginVersion = Config.VERSION,
	}
end

-- One request to the gateway's plugin API; nil when the gateway can't be reached.
local function post(route, body)
	local ok, response = pcall(function()
		return HttpService:RequestAsync({
			Url = BASE .. route,
			Method = "POST",
			Headers = { ["Content-Type"] = "application/json" },
			Body = HttpService:JSONEncode(body),
		})
	end)
	if not ok then
		return nil
	end
	local decoded, data = pcall(function()
		return HttpService:JSONDecode(response.Body)
	end)
	if not decoded or type(data) ~= "table" then
		return nil
	end
	return data
end

-- ---------------------------------------------------------------- the widget

local toolbar = plugin:CreateToolbar(Config.TOOLBAR)
local button = toolbar:CreateButton("Rojo", "Which Rojo project this window syncs", "")
button.ClickableWhenViewportHidden = true
local info = DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Float, false, false, 260, 96, 220, 80)
local widget = plugin:CreateDockWidgetPluginGui(Config.FOLDER, info)
widget.Title = "Rojo"
button.Click:Connect(function()
	widget.Enabled = not widget.Enabled
end)

local theme = settings().Studio.Theme
local root = Instance.new("Frame")
root.Size = UDim2.fromScale(1, 1)
root.BackgroundColor3 = theme:GetColor(Enum.StudioStyleGuideColor.MainBackground)
root.BorderSizePixel = 0
root.Parent = widget
local padding = Instance.new("UIPadding")
padding.PaddingTop = UDim.new(0, 10)
padding.PaddingLeft = UDim.new(0, 12)
padding.PaddingRight = UDim.new(0, 12)
padding.Parent = root
local list = Instance.new("UIListLayout")
list.Padding = UDim.new(0, 6)
list.SortOrder = Enum.SortOrder.LayoutOrder
list.Parent = root

local function label(order, dim)
	local t = Instance.new("TextLabel")
	t.LayoutOrder = order
	t.BackgroundTransparency = 1
	t.Size = UDim2.new(1, 0, 0, dim and 28 or 18)
	t.Font = Enum.Font.SourceSans
	t.TextSize = dim and 13 or 15
	t.TextWrapped = true
	t.TextXAlignment = Enum.TextXAlignment.Left
	t.TextYAlignment = Enum.TextYAlignment.Top
	t.TextColor3 = theme:GetColor(dim and Enum.StudioStyleGuideColor.DimmedText or Enum.StudioStyleGuideColor.MainText)
	t.Text = ""
	t.Parent = root
	return t
end

local line = label(1, false)
local note = label(2, true)
local action = Instance.new("TextButton")
action.LayoutOrder = 3
action.Size = UDim2.new(0, 96, 0, 22)
action.Font = Enum.Font.SourceSans
action.TextSize = 14
action.AutoButtonColor = true
action.BackgroundColor3 = theme:GetColor(Enum.StudioStyleGuideColor.Button)
action.TextColor3 = theme:GetColor(Enum.StudioStyleGuideColor.ButtonText)
action.BorderSizePixel = 0
action.Visible = false
action.Parent = root

local function render()
	local current = syncing()
	if state.offline then
		line.Text = "Gateway not reachable"
		action.Visible = false
	elseif current then
		line.Text = (state.holds and state.holds.name or current) .. " · synced"
		action.Text = "Disconnect"
		action.Visible = true
	elseif state.offer then
		line.Text = state.offer.name
		action.Text = state.takeover and "Take over" or "Connect"
		action.Visible = state.offer.heldBy == nil or state.takeover
	else
		line.Text = "No Rojo project for this place"
		action.Visible = false
	end
	note.Text = state.message or ""
	folder:SetAttribute("Project", current or "")
	folder:SetAttribute("Message", state.message or "")
end

-- ---------------------------------------------------------------- talking to the gateway

local function report()
	local body = identity()
	body.connected = syncing()
	local answer = post("report", body)
	if not answer then
		state.offline = true
		render()
		return
	end
	state.offline = false
	state.holds = answer.holds
	state.offer = answer.offer
	state.takeover = answer.offer ~= nil and answer.offer.heldBy ~= nil and answer.canTakeOver == true
	if answer.action == "disconnect" then
		stopEngine()
		state.message = answer.why or ""
	elseif answer.message then
		state.message = answer.message
	elseif answer.holds then
		state.message = ""
	end
	render()
end

local function connect()
	local body = identity()
	body.project = state.offer and state.offer.id or nil
	body.takeover = state.takeover
	local answer = post("connect", body)
	if not answer then
		state.offline = true
		return
	end
	if not answer.ok then
		state.message = answer.error or ""
		return
	end
	local e = engine()
	local problem = nil
	if not e then
		problem = Config.NO_ENGINE
	elseif (e:GetAttribute("AutomationVersion") or 1) < Config.MIN_ENGINE_VERSION then
		problem = Config.OLD_ENGINE
	else
		state.message = ""
		render()
		local ok, err = pcall(function()
			return e.Connect:Invoke(answer.project.id, { start = true, accept = Config.AUTO_ACCEPT, timeout = Config.CONNECT_TIMEOUT })
		end)
		if not ok then
			problem = tostring(err)
		end
	end
	if problem then
		state.message = problem
		post("disconnect", identity()) -- the lease goes: nothing syncs here
	end
end

local function disconnect()
	stopEngine()
	post("disconnect", identity())
	state.message = ""
end

action.MouseButton1Click:Connect(function()
	if state.busy then
		return
	end
	state.busy = true
	if syncing() then
		disconnect()
	else
		connect()
	end
	state.busy = false
	report()
end)

local running = true
plugin.Unloading:Connect(function()
	running = false
end)

task.spawn(function()
	while running do
		if not state.busy then
			pcall(report)
		end
		task.wait(Config.REPORT_SECONDS)
	end
end)
