local ChangeHistoryService = game:GetService("ChangeHistoryService")
local Players = game:GetService("Players")
local ServerStorage = game:GetService("ServerStorage")
local RunService = game:GetService("RunService")

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)
local Log = require(Packages.Log)
local Promise = require(Packages.Promise)
local Http = require(Packages.Http)

local Icons = require(Plugin.Icons)
local Version = require(Plugin.Version)
local Config = require(Plugin.Config)
local Settings = require(Plugin.Settings)
local strict = require(Plugin.strict)
local Dictionary = require(Plugin.Dictionary)
local ServeSession = require(Plugin.ServeSession)
local ApiContext = require(Plugin.ApiContext)
local PatchSet = require(Plugin.PatchSet)
local PatchTree = require(Plugin.PatchTree)
local preloadAssets = require(Plugin.preloadAssets)
local soundPlayer = require(Plugin.soundPlayer)
local ignorePlaceIds = require(Plugin.ignorePlaceIds)
local placeProjects = require(Plugin.placeProjects)
local timeUtil = require(Plugin.timeUtil)
local Theme = require(script.Theme)

local Page = require(script.Page)
local Notifications = require(script.Components.Notifications)
local Tooltip = require(script.Components.Tooltip)
local StudioPluginAction = require(script.Components.Studio.StudioPluginAction)
local StudioToolbar = require(script.Components.Studio.StudioToolbar)
local StudioToggleButton = require(script.Components.Studio.StudioToggleButton)
local StudioPluginGui = require(script.Components.Studio.StudioPluginGui)
local StudioPluginContext = require(script.Components.Studio.StudioPluginContext)
local StatusPages = require(script.StatusPages)
local AutomationApi = require(script.AutomationApi)
local ProjectsPage = require(script.Gateway.ProjectsPage)
local ChangeWindows = require(script.Gateway.ChangeWindows)
-- The change windows are not a Page (no fade), so they are always opaque.
local OPAQUE = Roact.createBinding(0)
local Gateway = require(Plugin.Gateway)
local PluginHost = require(Plugin.PluginHost)
local GatewayConfig = require(Plugin.GatewayConfig)

local AppStatus = strict("AppStatus", {
	NotConnected = "NotConnected",
	Settings = "Settings",
	Connecting = "Connecting",
	Confirming = "Confirming",
	Connected = "Connected",
	Error = "Error",
})

local e = Roact.createElement

-- The plugin port's answer to a plugin it did not install (no valid machine secret).
local REFUSED = 401
-- How long a swap waits after the gateway did not send its build (s).
local SWAP_RETRY_SECONDS = 60

local App = Roact.Component:extend("App")

function App:init()
	-- Main keeps this App, to ask it for the handoff when a swap stops it (Loader.lua).
	if self.props.register then
		self.props.register(self)
	end
	preloadAssets()

	local priorSyncInfo = self:getPriorSyncInfo()
	self.host, self.setHost = Roact.createBinding(priorSyncInfo.host or "")
	self.port, self.setPort = Roact.createBinding(priorSyncInfo.port or "")

	self.confirmationBindable = Instance.new("BindableEvent")
	self.confirmationEvent = self.confirmationBindable.Event
	self.knownProjects = {}
	self.notifId = 0

	self.waypointConnection = ChangeHistoryService.OnUndo:Connect(function(action: string)
		if not string.find(action, "^Rojo: Patch") then
			return
		end

		local undoConnection, redoConnection = nil, nil
		local function cleanup()
			undoConnection:Disconnect()
			redoConnection:Disconnect()
		end

		Log.warn(
			string.format(
				"You've undone '%s'.\nIf this was not intended, please Redo in the topbar or with Ctrl/⌘+Y.",
				action
			)
		)
		local dismissNotif = self:addNotification({
			text = string.format("You've undone '%s'.\nIf this was not intended, please restore.", action),
			timeout = 10,
			onClose = function()
				cleanup()
			end,
			actions = {
				Restore = {
					text = "Restore",
					style = "Solid",
					layoutOrder = 1,
					onClick = function()
						ChangeHistoryService:Redo()
					end,
				},
				Dismiss = {
					text = "Dismiss",
					style = "Bordered",
					layoutOrder = 2,
				},
			},
		})

		undoConnection = ChangeHistoryService.OnUndo:Once(function()
			-- Our notif is now out of date- redoing will not restore the patch
			-- since we've undone even further. Dismiss the notif.
			cleanup()
			dismissNotif()
		end)
		redoConnection = ChangeHistoryService.OnRedo:Once(function(redoneAction: string)
			if redoneAction == action then
				-- The user has restored the patch, so we can dismiss the notif
				cleanup()
				dismissNotif()
			end
		end)
	end)

	self.disconnectUpdatesCheckChanged = Settings:onChanged("checkForUpdates", function()
		self:checkForUpdates()
	end)
	self.disconnectPrereleasesCheckChanged = Settings:onChanged("checkForPrereleases", function()
		self:checkForUpdates()
	end)

	self:setState({
		appStatus = AppStatus.NotConnected,
		guiEnabled = false,
		confirmData = {},
		patchData = {
			patch = PatchSet.newEmpty(),
			unapplied = PatchSet.newEmpty(),
			timestamp = os.time(),
		},
		notifications = {},
		toolbarIcon = Icons.normal(),
		managedProjects = {},
		managerStatus = "Looking for projects...",
		managerOnline = nil,
		-- The gateway's view of this window: its name there, the project it
		-- syncs (and by whom), a note to show, and the rows asking to confirm.
		gatewayWindow = nil,
		gatewayHolds = nil,
		gatewayNote = nil,
		-- "Restart Studio to finish the update" (the report's answer), or nil.
		gatewayRestart = nil,
		confirmMove = nil,
		showChanges = false,
	})

	-- RAG's logo on the toolbar; an image that does not load here falls back to Rojo's R (Icons).
	Icons.check(function()
		self:setState(function(state)
			return {
				toolbarIcon = if Icons.isWarning(state.toolbarIcon) then Icons.warning() else Icons.normal(),
			}
		end)
	end)

	self.automationApi = AutomationApi.new(self, self.props.handoff)
	self.lastExternalStatus = self:getExternalStatus()

	if RunService:IsEdit() then
		-- The gateway decides what syncs here, so Rojo's own update check,
		-- auto-reconnect and sync reminders (which connect to a typed address)
		-- are left out. On place open the place's own project syncs through
		-- the gateway, like a Sync click; then this window reports to it.
		-- This also fills the project list, so no separate refresh is needed.
		-- Deferred so a request that fails at once cannot set state mid-init.
		local handoff = self.props.handoff
		if handoff and handoff.projectId then
			-- A swap (Loader.lua) stopped the code that synced here: the same sync reconnects at once, already
			-- accepted in this window. Reports wait for it (gatewayBusy), so the gateway never sees it dropped.
			self.gatewayBusy = true
			task.defer(function()
				self.gatewayBusy = false
				self:syncProject(handoff.project or { id = handoff.projectId }, false, true)
			end)
		else
			task.defer(function()
				self:tryAutoConnectPlaceProject()
			end)
		end
		self:startGatewayReports()
	else
		task.defer(function()
			self:refreshManagedProjects()
		end)
	end

	if self:isAutoConnectPlaytestServerAvailable() then
		self:useRunningConnectionInfo()
		self:startSession()
	end
	self.autoConnectPlaytestServerListener = Settings:onChanged("autoConnectPlaytestServer", function(enabled)
		if enabled then
			if self:isAutoConnectPlaytestServerWriteable() and self.serveSession ~= nil then
				-- Write the existing session
				local baseUrl = self.serveSession.__apiContext.__baseUrl
				self:setRunningConnectionInfo(baseUrl)
			end
		else
			self:clearRunningConnectionInfo()
		end
	end)
end

function App:refreshManagedProjects()
	self:setState({
		managerStatus = "Refreshing projects...",
	})

	return self:fetchManagedProjects():catch(function()
		return {}
	end)
end

-- Unlike refreshManagedProjects, this rejects when the gateway is unreachable so
-- automation callers can report why. The project list shown in the UI is updated
-- either way. The list is the gateway's: every project on any machine, with
-- who syncs it and what this window may do (features/rojo/pluginApi.js).
function App:fetchManagedProjects()
	return Promise.new(function(resolve, reject)
		task.spawn(function()
			local answer, status = Gateway.projects()
			if status == REFUSED then
				self:gatewayRefused(if answer then answer.error else nil)
				reject(if answer and answer.error then answer.error else `HTTP {status}`)
				return
			end
			if answer == nil or answer.ok == false or type(answer.projects) ~= "table" then
				Log.trace("Gateway project list unavailable: {:?}", status)
				self:gatewayOffline(if answer then answer.error else nil)
				if answer == nil and status == nil then
					reject(Http.Error.new(Http.Error.Kind.ConnectFailed))
				else
					reject(if answer and answer.error then answer.error else `HTTP {status}`)
				end
				return
			end
			self:applyGatewayAnswer(answer)
			resolve(answer.projects)
		end)
	end)
end

-- What the gateway answered (the project list, or a report's answer).
function App:applyGatewayAnswer(answer)
	self:setState({
		managedProjects = if type(answer.projects) == "table" then answer.projects else self.state.managedProjects,
		-- The project page describes the list itself once it has one.
		managerStatus = Roact.None,
		managerOnline = true,
		gatewayRefused = Roact.None,
		gatewayWindow = answer.window or Roact.None,
		gatewayHolds = answer.holds or Roact.None,
		-- Studios on this machine sync only what the user picks on the dashboard.
		gatewayPickOnly = answer.pickOnly == true,
	})
end

-- The gateway answered but refused this plugin (not one it installed here, or
-- from before a reinstall): the banner says so, never "Can't reach the gateway".
function App:gatewayRefused(message: string?)
	self:setState({
		managerStatus = "Gateway refused this plugin",
		managerOnline = false,
		gatewayRefused = message or "The gateway refused this plugin",
	})
end

-- The gateway did not answer.
function App:gatewayOffline(message: string?)
	self:setState({
		managerStatus = "Gateway not reachable",
		managerOnline = false,
		gatewayNote = if message then { text = message, fromReport = true } else Roact.None,
	})
end

-- Every REPORT_SECONDS: what syncs here. The gateway keeps the lease, takes
-- one for a sync it did not know of under the agents' rules, or answers
-- "disconnect" (the project moved elsewhere, or this window can't hold it).
function App:startGatewayReports()
	self.gatewayReportThread = task.spawn(function()
		while true do
			self:reportToGateway()
			task.wait(GatewayConfig.REPORT_SECONDS)
		end
	end)
end

function App:reportToGateway()
	if self.gatewayBusy or self.reporting then
		return
	end
	self.reporting = true
	local ok, err = pcall(function()
		self:sendGatewayReport()
	end)
	self.reporting = false
	if not ok then
		Log.trace("Gateway report failed: {}", err)
	end
end

function App:sendGatewayReport()
	local external = self:getExternalStatus()
	local disconnected = self.pendingDisconnect
	local answer, status = Gateway.report(external.projectId, external.status, external.errorMessage, disconnected)
	if self.pendingDisconnect ~= disconnected then
		return -- the session changed while this report was in flight
	end
	if status == REFUSED then
		self:gatewayRefused(if answer then answer.error else nil)
		return
	end
	if answer == nil or answer.ok == false then
		self:gatewayOffline(if answer then answer.error else nil)
		return
	end
	if disconnected and answer.disconnected == disconnected then
		self.pendingDisconnect = nil
	end
	self:applyGatewayAnswer(answer)
	-- A note a report left (a refusal, the gateway offline) goes once a report names this window and keeps its sync:
	-- it must never sit under a sync that works.
	local note = self.state.gatewayNote
	if note and note.fromReport and answer.window ~= nil and answer.action ~= "disconnect" then
		self:setState({ gatewayNote = Roact.None })
	end
	-- The gateway installed a newer plugin on this machine: the banner says so
	-- until Studio loads it (a restart, or Studio reloading the changed file);
	-- while it is still installing it, the banner says that.
	local swap = if type(answer.swap) == "string" and answer.swap ~= "" then answer.swap else nil
	self:setState({
		gatewayRestart = if answer.restart == true then (answer.message or "Restart Studio to finish the update") else Roact.None,
		-- A build this window swaps in by itself needs no banner (Loader.lua).
		gatewayUpdating = answer.update == true and answer.restart ~= true and swap == nil,
	})
	if swap then
		self:swapPlugin(swap)
	end
	if answer.action == "disconnect" and self.serveSession ~= nil then
		local why = answer.why or "This project syncs in another window now"
		self:setState({ gatewayNote = { text = why, fromReport = true } })
		self:addNotification({ text = why, timeout = 10 })
		self.automationApi:disconnect()
	end
end

-- Sync (or, with takeover, Move here after the person confirmed) a project
-- from the panel: the gateway's lease first, then Rojo connects to the
-- address the gateway gives. One project per window: a sync here ends first.
function App:syncProject(project, takeover: boolean?, accepted: boolean?)
	if self.gatewayBusy then
		return
	end
	self.gatewayBusy = true
	self:setState({ confirmMove = Roact.None, gatewayNote = Roact.None })
	task.spawn(function()
		if self.serveSession ~= nil then
			self.automationApi:disconnect()
			Gateway.disconnect()
		end
		local answer = Gateway.connect(project.id, takeover, takeover)
		if answer == nil then
			self.gatewayBusy = false
			self:gatewayOffline()
			return
		end
		if not answer.ok then
			self.gatewayBusy = false
			self:setState({ gatewayNote = { project = project.id, text = answer.error or "The gateway refused" } })
			self:refreshManagedProjects()
			return
		end
		local target = answer.project
		-- accepted: a sync this window had before a swap (no Accept click again).
		local accept = accepted == true
			or (GatewayConfig.AUTO_ACCEPT_PLACE_PROJECT and placeProjects.targets(project, game.PlaceId))
		self.gatewayBusy = false
		local ok, err = pcall(function()
			return self.automationApi:connect(target.id, {
				start = true,
				accept = accept,
				host = target.host,
				port = target.port,
			})
		end)
		if not ok then
			if self.serveSession == nil then
				Gateway.disconnect() -- nothing syncs here: the lease goes
			end
			self:setState({ gatewayNote = { project = project.id, text = tostring(err) } })
		end
		self:refreshManagedProjects()
	end)
end

-- The gateway has a newer build and this plugin has the loader: swap it in
-- now, with no restart (ROJO_GATEWAY_PLUGIN_SWAP, Loader.lua). Not while
-- something waits on the person or on Rojo (a Move here confirm, Rojo's
-- Accept, a connect), and never in Play. A build that fails is reported
-- (PluginHost.failed), and the gateway asks for a restart instead.
function App:swapPlugin(build: string)
	if self.swapping or self.gatewayBusy or self.pendingDisconnect or PluginHost.loader() == nil or PluginHost.failed() == build then
		return
	end
	-- The build that runs already: swapping it in again changes nothing, and every swap loads a whole new copy of
	-- the plugin that Studio keeps until it closes. Told so on every report (a gateway that kept asking, 2026-12-08),
	-- a window swapped hundreds of times until the plugin ran out of memory and could no longer sync.
	if PluginHost.build() == build then
		return
	end
	local status = self.state.appStatus
	if self.state.confirmMove ~= nil or status == AppStatus.Confirming or status == AppStatus.Connecting then
		return
	end
	if RunService:IsRunning() or os.clock() < (self.swapRetryAt or 0) then
		return
	end
	self.swapping = true
	task.spawn(function()
		local code = Gateway.code()
		if self.pendingDisconnect then
			self.swapping = false
			return
		end
		if code == nil then
			-- The gateway did not answer: ask again in a minute, not on every report.
			self.swapping = false
			self.swapRetryAt = os.clock() + SWAP_RETRY_SECONDS
			return
		end
		local ok, why = PluginHost.swap(code, build)
		if not ok then
			self.swapping = false
			Log.warn("Could not update the Gateway plugin without a restart: {}", why)
		end
		-- Swapped: this App is unmounted, and the new code runs.
	end)
end

-- What the code that takes over needs when a swap stops this one (Main,
-- Loader.lua): the sync to reconnect, and the window's stamp (its session and
-- the id the gateway wrote), so the gateway knows it as the same window.
function App:handoff()
	local projectId = if self.serveSession ~= nil then self.managedProjectId else nil
	local project = nil
	for _, candidate in self.state.managedProjects or {} do
		if candidate.id == projectId then
			project = candidate
		end
	end
	return {
		projectId = projectId,
		project = project,
		folder = self.automationApi:attributes(),
	}
end

-- The toolbar's Sync: this place's project, when exactly one lists the
-- place and this window may sync it.
function App:syncPlaceProject()
	local matches = {}
	for _, project in placeProjects.forPlace(self.state.managedProjects or {}, game.PlaceId) do
		if project.action == "sync" then
			table.insert(matches, project)
		end
	end
	if #matches == 1 then
		self:syncProject(matches[1], matches[1].takeover == true)
	else
		self:setState({ guiEnabled = true })
	end
end

-- The banner's Restart: the gateway saves this window, then closes and
-- reopens it on the new plugin. Only a failure comes back (the window closes).
function App:restartFromBanner()
	if self.state.gatewayRestarting then
		return
	end
	self:setState({ gatewayRestarting = true, gatewayRestartError = Roact.None })
	task.spawn(function()
		local answer = Gateway.restart()
		if answer == nil or answer.ok ~= true then
			self:setState({
				gatewayRestarting = false,
				gatewayRestartError = if answer and answer.error then answer.error else "Could not restart Studio: the gateway did not answer",
			})
		end
	end)
end

-- What the panel's banner says, with the one button that fixes it, or nil:
-- this window's plugin is refused, out of date, or a window the gateway
-- can't name (2026-12-06: "the feedback on this is terrible").
function App:gatewayBanner()
	local state = self.state
	local refresh = function()
		self:refreshManagedProjects()
	end
	if state.gatewayRefused then
		return {
			text = "RAG can't use this plugin. Install it from the dashboard's Projects page, then restart Studio",
			tip = state.gatewayRefused,
			button = "Try again",
			onClick = refresh,
		}
	elseif state.gatewayRestart then
		if state.gatewayRestarting then
			return { text = "Saving and restarting Studio…" }
		end
		return {
			text = state.gatewayRestartError or "Plugin out of date. Restart Studio to update",
			button = "Restart",
			tip = "Saves this place, then closes and reopens it with the new plugin",
			onClick = function()
				self:restartFromBanner()
			end,
		}
	elseif state.gatewayUpdating then
		return { text = "Plugin out of date. The gateway is installing the new one" }
	elseif state.managerOnline == true and state.gatewayWindow == nil then
		return { text = "Lost track of this window", button = "Try again", onClick = refresh }
	end
	return nil
end

-- Mark the click before Rojo stops. Even if the gateway is offline, the next
-- report names the project we stopped until the gateway acknowledges it.
function App:stopSyncing()
	self.pendingDisconnect = self.managedProjectId
	self.automationApi:disconnect()
	self:setState({ showChanges = false })
	task.spawn(function()
		self:reportToGateway()
	end)
end

-- On place open: when exactly one managed project lists this place in its
-- servePlaceIds, it is serving and no window syncs it, sync it through the
-- gateway. With several candidates there is no safe guess, so the user picks
-- one from the list.
function App:tryAutoConnectPlaceProject()
	if not Settings:get("autoConnectPlaceProject") or game.PlaceId == 0 then
		return self:refreshManagedProjects():andThen(function()
			return false
		end)
	end

	return self:fetchManagedProjects()
		:andThen(function(projects)
			local matches = placeProjects.forPlace(projects, game.PlaceId)
			if #matches ~= 1 then
				Log.trace("Place auto-connect found {} projects for place {}, not connecting", #matches, game.PlaceId)
				return false
			end

			local project = matches[1]
			if project.state ~= "running" then
				Log.trace("Place auto-connect found project '{}' but it is not serving", project.name)
				return false
			end
			if project.action ~= "sync" or (project.takeover == true and project.holderGone ~= true) then
				-- A lease whose window is closed is taken over on place open (this place reopened,
				-- after a restart, say); one held by a live window of the same name, only by Sync here.
				Log.trace("Place auto-connect found project '{}' but this window can't sync it now", project.name)
				return false
			end
			if self.serveSession ~= nil then
				-- Something else (an automation caller, say) connected first.
				return false
			end

			self:addNotification({
				text = `Auto-connecting to '{project.name or project.id}', the project for this place...`,
			})
			-- The project names this place, so its files are what belongs here.
			self:syncProject(project, project.takeover == true)
			return true
		end)
		:catch(function()
			return false
		end)
end

-- autoAccept: accept the initial sync without the confirmation prompt (used
-- by automation callers such as the RAG gateway, which have no one to click).
-- copyOf: a gateway test copy's one-time sync (AutomationApi): the place it was made from.
function App:connectManagedProject(project, autoAccept: boolean?, copyOf: number?)
	local host = project.host or "localhost"
	local port = tostring(project.port)
	self.setHost(host)
	self.setPort(port)
	self:startSession(host, port, project.id, autoAccept, copyOf)
end

-- The sync state as reported to automation callers. appStatus alone is not
-- enough because the Settings page replaces it while a session may be active.
function App:getExternalStatus()
	local status = self.state.appStatus
	if status == AppStatus.Settings then
		status = if self.serveSession ~= nil and self.serveSession:getStatus() == ServeSession.Status.Connected
			then AppStatus.Connected
			else AppStatus.NotConnected
	end

	local sessionActive = status == AppStatus.Connecting
		or status == AppStatus.Confirming
		or status == AppStatus.Connected

	return {
		status = status,
		projectId = if sessionActive then self.managedProjectId else nil,
		projectName = if status == AppStatus.Connected then self.state.projectName else nil,
		address = if status == AppStatus.Connected then self.state.address else nil,
		-- Rojo's "use 'rojo serve'" advice reworded: the gateway runs the server here.
		errorMessage = if status == AppStatus.Error then AutomationApi.sessionError(self.state.errorMessage) else nil,
	}
end

function App:didUpdate()
	local status = self:getExternalStatus()
	local last = self.lastExternalStatus
	if
		status.status ~= last.status
		or status.projectId ~= last.projectId
		or status.projectName ~= last.projectName
		or status.address ~= last.address
		or status.errorMessage ~= last.errorMessage
	then
		self.lastExternalStatus = status
		self.automationApi:fireStatusChanged(status)
	end
end

function App:willUnmount()
	self:endSession()

	self.waypointConnection:Disconnect()
	self.confirmationBindable:Destroy()
	self.automationApi:destroy()

	self.disconnectUpdatesCheckChanged()
	self.disconnectPrereleasesCheckChanged()
	if self.disconnectSyncReminderPollingChanged then
		self.disconnectSyncReminderPollingChanged()
	end

	self:stopSyncReminderPolling()
	if self.gatewayReportThread then
		task.cancel(self.gatewayReportThread)
		self.gatewayReportThread = nil
	end

	self.autoConnectPlaytestServerListener()
	self:clearRunningConnectionInfo()
end

function App:addNotification(notif: {
	text: string,
	isFullscreen: boolean?,
	timeout: number?,
	actions: { [string]: { text: string, style: string, layoutOrder: number, onClick: (any) -> ()? } }?,
	onClose: (any) -> ()?,
})
	if not Settings:get("showNotifications") then
		return
	end

	self.notifId += 1
	local id = self.notifId

	self:setState(function(prevState)
		local notifications = table.clone(prevState.notifications)
		notifications[id] = Dictionary.merge({
			timeout = notif.timeout or 5,
			isFullscreen = notif.isFullscreen or false,
		}, notif)

		return {
			notifications = notifications,
		}
	end)

	return function()
		self:closeNotification(id)
	end
end

function App:closeNotification(id: number)
	if not self.state.notifications[id] then
		return
	end

	self:setState(function(prevState)
		local notifications = table.clone(prevState.notifications)
		notifications[id] = nil

		return {
			notifications = notifications,
		}
	end)
end

function App:checkForUpdates()
	local updateMessage = Version.getUpdateMessage()

	if updateMessage then
		self:addNotification({
			text = updateMessage,
			timeout = 500,
			actions = {
				Dismiss = {
					text = "Dismiss",
					style = "Bordered",
					layoutOrder = 2,
				},
			},
		})
	end
end

function App:getPriorSyncInfo(): { host: string?, port: string?, projectName: string?, timestamp: number? }
	local priorSyncInfos = Settings:get("priorEndpoints")
	if not priorSyncInfos then
		return {}
	end

	local id = tostring(game.PlaceId)
	if ignorePlaceIds[id] then
		return {}
	end

	return priorSyncInfos[id] or {}
end

function App:setPriorSyncInfo(host: string, port: string, projectName: string)
	local priorSyncInfos = Settings:get("priorEndpoints")
	if not priorSyncInfos then
		priorSyncInfos = {}
	end

	local now = os.time()

	-- Clear any stale saves to avoid disc bloat
	for placeId, syncInfo in priorSyncInfos do
		if now - (syncInfo.timestamp or now) > 12_960_000 then
			priorSyncInfos[placeId] = nil
			Log.trace("Cleared stale saved endpoint for {}", placeId)
		end
	end

	local id = tostring(game.PlaceId)
	if ignorePlaceIds[id] then
		return
	end

	priorSyncInfos[id] = {
		host = if host ~= Config.defaultHost then host else nil,
		port = if port ~= Config.defaultPort then port else nil,
		projectName = projectName,
		timestamp = now,
	}
	Log.trace("Saved last used endpoint for {}", game.PlaceId)

	Settings:set("priorEndpoints", priorSyncInfos)
end

function App:forgetPriorSyncInfo()
	local priorSyncInfos = Settings:get("priorEndpoints")
	if not priorSyncInfos then
		priorSyncInfos = {}
	end

	local id = tostring(game.PlaceId)
	priorSyncInfos[id] = nil
	Log.trace("Erased last used endpoint for {}", game.PlaceId)

	Settings:set("priorEndpoints", priorSyncInfos)
end

function App:getHostAndPort()
	local host = self.host:getValue()
	local port = self.port:getValue()

	return if #host > 0 then host else Config.defaultHost, if #port > 0 then port else Config.defaultPort
end

function App:isSyncLockAvailable()
	if #Players:GetPlayers() == 0 then
		-- Team Create is not active, so no one can be holding the lock
		return true
	end

	local lock = ServerStorage:FindFirstChild("__Rojo_SessionLock")
	if not lock then
		-- No lock is made yet, so it is available
		return true
	end

	if lock.Value and lock.Value ~= Players.LocalPlayer and lock.Value.Parent then
		-- Someone else is holding the lock
		return false, lock.Value
	end

	-- The lock exists, but is not claimed
	return true
end

function App:claimSyncLock()
	if #Players:GetPlayers() == 0 then
		Log.trace("Skipping sync lock because this isn't in Team Create")
		return true
	end

	local isAvailable, priorOwner = self:isSyncLockAvailable()
	if not isAvailable then
		Log.trace("Skipping sync lock because it is already claimed")
		return false, priorOwner
	end

	local lock = ServerStorage:FindFirstChild("__Rojo_SessionLock")
	if not lock then
		lock = Instance.new("ObjectValue")
		lock.Name = "__Rojo_SessionLock"
		lock.Archivable = false
		lock.Value = Players.LocalPlayer
		lock.Parent = ServerStorage
		Log.trace("Created and claimed sync lock")
		return true
	end

	lock.Value = Players.LocalPlayer
	Log.trace("Claimed existing sync lock")
	return true
end

function App:releaseSyncLock()
	local lock = ServerStorage:FindFirstChild("__Rojo_SessionLock")
	if not lock then
		Log.trace("No sync lock found, assumed released")
		return
	end

	if lock.Value == Players.LocalPlayer then
		lock.Value = nil
		Log.trace("Released sync lock")
		return
	end

	Log.trace("Could not relase sync lock because it is owned by {}", lock.Value)
end

function App:findActiveServer()
	local host, port = self:getHostAndPort()
	local baseUrl = if string.find(host, "^https?://")
		then string.format("%s:%s", host, port)
		else string.format("http://%s:%s", host, port)

	Log.trace("Checking for active sync server at {}", baseUrl)

	local apiContext = ApiContext.new(baseUrl)
	return apiContext:connect():andThen(function(serverInfo)
		apiContext:disconnect()
		return serverInfo, host, port
	end)
end

function App:tryAutoReconnect()
	if not Settings:get("autoReconnect") then
		return Promise.resolve(false)
	end

	local priorSyncInfo = self:getPriorSyncInfo()
	if not priorSyncInfo.projectName then
		Log.trace("No prior sync info found, skipping auto-reconnect")
		return Promise.resolve(false)
	end

	return self:findActiveServer()
		:andThen(function(serverInfo)
			-- change
			if serverInfo.projectName == priorSyncInfo.projectName then
				Log.trace("Auto-reconnect found matching server, reconnecting...")
				self:addNotification({
					text = `Auto-reconnect discovered project '{serverInfo.projectName}'...`,
				})
				self:startSession()
				return true
			end
			Log.trace("Auto-reconnect found different server, not reconnecting")
			return false
		end)
		:catch(function()
			Log.trace("Auto-reconnect did not find a server, not reconnecting")
			return false
		end)
end

function App:checkSyncReminder()
	local syncReminderMode = Settings:get("syncReminderMode")
	if syncReminderMode == "None" then
		return
	end

	if self.serveSession ~= nil or not self:isSyncLockAvailable() then
		-- Already syncing or cannot sync, no reason to remind
		return
	end

	local priorSyncInfo = self:getPriorSyncInfo()

	self:findActiveServer()
		:andThen(function(serverInfo, host, port)
			self:sendSyncReminder(
				`Project '{serverInfo.projectName}' is serving at {host}:{port}.\nWould you like to connect?`,
				{ "Connect", "Dismiss" }
			)
		end)
		:catch(function()
			if priorSyncInfo.timestamp and priorSyncInfo.projectName then
				-- We didn't find an active server,
				-- but this place has a prior sync
				-- so we should remind the user to serve

				local timeSinceSync = timeUtil.elapsedToText(os.time() - priorSyncInfo.timestamp)
				self:sendSyncReminder(
					`You synced project '{priorSyncInfo.projectName}' to this place {timeSinceSync}.\nDid you mean to run 'rojo serve' and then connect?`,
					{ "Connect", "Forget", "Dismiss" }
				)
			end
		end)
end

function App:startSyncReminderPolling()
	if
		self.syncReminderPollingThread ~= nil
		or Settings:get("syncReminderMode") == "None"
		or not Settings:get("syncReminderPolling")
	then
		return
	end

	Log.trace("Starting sync reminder polling thread")
	self.syncReminderPollingThread = task.spawn(function()
		while task.wait(30) do
			if self.syncReminderPollingThread == nil then
				-- The polling thread was stopped, so exit
				return
			end
			if self.dismissSyncReminder then
				-- There is already a sync reminder being shown
				task.wait(5)
				continue
			end
			self:checkSyncReminder()
		end
	end)
end

function App:stopSyncReminderPolling()
	if self.syncReminderPollingThread then
		Log.trace("Stopping sync reminder polling thread")
		task.cancel(self.syncReminderPollingThread)
		self.syncReminderPollingThread = nil
	end
end

function App:sendSyncReminder(message: string, shownActions: { string })
	local syncReminderMode = Settings:get("syncReminderMode")
	if syncReminderMode == "None" then
		return
	end

	local connectIndex = table.find(shownActions, "Connect")
	local forgetIndex = table.find(shownActions, "Forget")
	local dismissIndex = table.find(shownActions, "Dismiss")

	self.dismissSyncReminder = self:addNotification({
		text = message,
		timeout = 120,
		isFullscreen = Settings:get("syncReminderMode") == "Fullscreen",
		onClose = function()
			self.dismissSyncReminder = nil
		end,
		actions = {
			Connect = if connectIndex
				then {
					text = "Connect",
					style = "Solid",
					layoutOrder = connectIndex,
					onClick = function()
						self:startSession()
					end,
				}
				else nil,
			Forget = if forgetIndex
				then {
					text = "Forget",
					style = "Bordered",
					layoutOrder = forgetIndex,
					onClick = function()
						-- The user doesn't want to be reminded again about this sync
						self:forgetPriorSyncInfo()
					end,
				}
				else nil,
			Dismiss = if dismissIndex
				then {
					text = "Dismiss",
					style = "Bordered",
					layoutOrder = dismissIndex,
					onClick = function()
						-- If the user dismisses the reminder,
						-- then we don't need to remind them again
						self:stopSyncReminderPolling()
					end,
				}
				else nil,
		},
	})
end

function App:isAutoConnectPlaytestServerAvailable()
	return RunService:IsRunning()
		and RunService:IsStudio()
		and RunService:IsServer()
		and Settings:get("autoConnectPlaytestServer")
		and workspace:GetAttribute("__Rojo_ConnectionUrl")
end

function App:isAutoConnectPlaytestServerWriteable()
	return RunService:IsEdit() and Settings:get("autoConnectPlaytestServer")
end

function App:setRunningConnectionInfo(baseUrl: string)
	if not self:isAutoConnectPlaytestServerWriteable() then
		return
	end

	Log.trace("Setting connection info for play solo auto-connect")
	workspace:SetAttribute("__Rojo_ConnectionUrl", baseUrl)
end

function App:clearRunningConnectionInfo()
	if not RunService:IsEdit() then
		-- Only write connection info from edit mode
		return
	end

	Log.trace("Clearing connection info for play solo auto-connect")
	workspace:SetAttribute("__Rojo_ConnectionUrl", nil)
end

function App:useRunningConnectionInfo()
	local connectionInfo = workspace:GetAttribute("__Rojo_ConnectionUrl")
	if not connectionInfo then
		return
	end

	Log.trace("Using connection info for play solo auto-connect")
	local host, port = string.match(connectionInfo, "^(.+):(.-)$")

	self.setHost(host)
	self.setPort(port)
end

function App:startSession(hostOverride: string?, portOverride: string?, managedProjectId: string?, autoAccept: boolean?, copyOf: number?)
	local claimedLock, priorOwner = self:claimSyncLock()
	if not claimedLock then
		local msg = string.format("Could not sync because user '%s' is already syncing", tostring(priorOwner))

		Log.warn(msg)
		self:addNotification({
			text = msg,
			timeout = 10,
		})
		self:setState({
			appStatus = AppStatus.Error,
			errorMessage = msg,
			toolbarIcon = Icons.warning(),
		})

		return
	end

	-- Set before the session starts so the first Connecting status already
	-- reports which managed project it belongs to.
	self.managedProjectId = managedProjectId
	self.pendingDisconnect = nil
	self.autoAcceptSession = autoAccept == true

	local host, port
	if hostOverride ~= nil and portOverride ~= nil then
		host, port = hostOverride, portOverride
	else
		host, port = self:getHostAndPort()
	end

	local baseUrl = if string.find(host, "^https?://")
		then string.format("%s:%s", host, port)
		else string.format("http://%s:%s", host, port)
	-- A test copy's one-time sync: Rojo checks its source place, never sets the copy's place, never writes back.
	local apiContext = ApiContext.new(baseUrl, if copyOf ~= nil then { placeId = copyOf } else nil)

	local serveSession = ServeSession.new({
		apiContext = apiContext,
		twoWaySync = if copyOf ~= nil then false else Settings:get("twoWaySync"),
		copySync = copyOf ~= nil,
	})

	serveSession:setUpdateLoadingTextCallback(function(text: string)
		self:setState({
			connectingText = text,
		})
	end)

	self.cleanupPrecommit = serveSession:hookPrecommit(function(patch, instanceMap)
		-- Build new tree for patch
		self:setState({
			patchTree = PatchTree.build(patch, instanceMap, { "Property", "Old", "New" }),
		})
	end)
	self.cleanupPostcommit = serveSession:hookPostcommit(function(patch, instanceMap, unappliedPatch)
		local now = DateTime.now().UnixTimestamp
		self:setState(function(prevState)
			local oldPatchData = prevState.patchData
			local newPatchData = {
				patch = patch,
				unapplied = unappliedPatch,
				timestamp = now,
			}

			if PatchSet.isEmpty(patch) then
				-- Keep existing patch info, but use new timestamp
				newPatchData.patch = oldPatchData.patch
				newPatchData.unapplied = oldPatchData.unapplied
			elseif now - oldPatchData.timestamp < 2 then
				-- Patches that apply in the same second are combined for human clarity
				newPatchData.patch = PatchSet.assign(PatchSet.newEmpty(), oldPatchData.patch, patch)
				newPatchData.unapplied = PatchSet.assign(PatchSet.newEmpty(), oldPatchData.unapplied, unappliedPatch)
			end

			return {
				patchTree = PatchTree.updateMetadata(prevState.patchTree, patch, instanceMap, unappliedPatch),
				patchData = newPatchData,
			}
		end)
	end)

	serveSession:onStatusChanged(function(status, details)
		if status == ServeSession.Status.Connecting then
			if self.dismissSyncReminder then
				self.dismissSyncReminder()
				self.dismissSyncReminder = nil
			end

			self:setState({
				appStatus = AppStatus.Connecting,
				toolbarIcon = Icons.normal(),
			})
			self:addNotification({
				text = "Connecting to session...",
			})
		elseif status == ServeSession.Status.Connected then
			self.knownProjects[details] = true
			self:setPriorSyncInfo(host, port, details)
			self:setRunningConnectionInfo(baseUrl)

			local address = ("%s:%s"):format(host, port)
			self:setState({
				appStatus = AppStatus.Connected,
				projectName = details,
				address = address,
				toolbarIcon = Icons.normal(),
			})
			self:addNotification({
				text = string.format("Connected to session '%s' at %s.", details, address),
			})
		elseif status == ServeSession.Status.Disconnected then
			self.serveSession = nil
			self:releaseSyncLock()
			self:clearRunningConnectionInfo()
			self:setState({
				patchData = {
					patch = PatchSet.newEmpty(),
					unapplied = PatchSet.newEmpty(),
					timestamp = os.time(),
				},
			})

			-- Details being present indicates that this
			-- disconnection was from an error.
			if details ~= nil then
				Log.warn("Disconnected from an error: {}", details)

				self:setState({
					appStatus = AppStatus.Error,
					errorMessage = tostring(details),
					toolbarIcon = Icons.warning(),
				})
				self:addNotification({
					text = tostring(details),
					timeout = 10,
				})
			else
				self:setState({
					appStatus = AppStatus.NotConnected,
					toolbarIcon = Icons.normal(),
				})
				self:addNotification({
					text = "Disconnected from session.",
					timeout = 10,
				})
			end
		end
	end)

	serveSession:setConfirmCallback(function(instanceMap, patch, serverInfo)
		if PatchSet.isEmpty(patch) then
			Log.trace("Accepting patch without confirmation because it is empty")
			return "Accept"
		end

		-- An automation caller connected this session and asked to accept.
		if self.autoAcceptSession then
			Log.trace("Accepting patch without confirmation because an automation caller asked to")
			return "Accept"
		end

		-- Play solo auto-connect does not require confirmation
		if self:isAutoConnectPlaytestServerAvailable() then
			Log.trace("Accepting patch without confirmation because play solo auto-connect is enabled")
			return "Accept"
		end

		local confirmationBehavior = Settings:get("confirmationBehavior")
		if confirmationBehavior == "Initial" then
			-- Only confirm if we haven't synced this project yet this session
			if self.knownProjects[serverInfo.projectName] then
				Log.trace(
					"Accepting patch without confirmation because project has already been connected and behavior is set to Initial"
				)
				return "Accept"
			end
		elseif confirmationBehavior == "Large Changes" then
			-- Only confirm if the patch impacts many instances
			if PatchSet.countInstances(patch) < Settings:get("largeChangesConfirmationThreshold") then
				Log.trace(
					"Accepting patch without confirmation because patch is small and behavior is set to Large Changes"
				)
				return "Accept"
			end
		elseif confirmationBehavior == "Unlisted PlaceId" then
			-- Only confirm if the current placeId is not in the servePlaceIds allowlist
			if serverInfo.expectedPlaceIds then
				local isListed = table.find(serverInfo.expectedPlaceIds, game.PlaceId) ~= nil
				if isListed then
					Log.trace(
						"Accepting patch without confirmation because placeId is listed and behavior is set to Unlisted PlaceId"
					)
					return "Accept"
				end
			end
		elseif confirmationBehavior == "Never" then
			Log.trace("Accepting patch without confirmation because behavior is set to Never")
			return "Accept"
		end

		-- The datamodel name gets overwritten by Studio, making confirmation of it intrusive
		-- and unnecessary. This special case allows it to be accepted without confirmation.
		if
			PatchSet.hasAdditions(patch) == false
			and PatchSet.hasRemoves(patch) == false
			and PatchSet.containsOnlyInstance(patch, instanceMap, game)
		then
			local datamodelUpdates = PatchSet.getUpdateForInstance(patch, instanceMap, game)
			if
				datamodelUpdates ~= nil
				and next(datamodelUpdates.changedProperties) == nil
				and datamodelUpdates.changedClassName == nil
			then
				Log.trace("Accepting patch without confirmation because it only contains a datamodel name change")
				return "Accept"
			end
		end

		self:setState({
			connectingText = "Computing diff view...",
		})
		self:setState({
			appStatus = AppStatus.Confirming,
			patchTree = PatchTree.build(patch, instanceMap, { "Property", "Current", "Incoming" }),
			confirmData = {
				serverInfo = serverInfo,
			},
			toolbarIcon = Icons.normal(),
		})

		self:addNotification({
			text = string.format(
				"Please accept%sor abort the initializing sync session.",
				Settings:get("twoWaySync") and ", reject, " or " "
			),
			timeout = 7,
		})

		return self.confirmationEvent:Wait()
	end)

	serveSession:start()

	self.serveSession = serveSession
end

function App:endSession()
	if self.serveSession == nil then
		return
	end

	Log.trace("Disconnecting session")

	self.serveSession:stop()
	self.serveSession = nil
	self:setState({
		appStatus = AppStatus.NotConnected,
	})

	if self.cleanupPrecommit ~= nil then
		self.cleanupPrecommit()
	end
	if self.cleanupPostcommit ~= nil then
		self.cleanupPostcommit()
	end

	Log.trace("Session terminated by user")
end

function App:render()
	-- The gateway's one plugin: Rojo's client with the gateway's project list.
	local pluginName = GatewayConfig.NAME
	local status = self.state.appStatus
	-- The gateway's page shows every state but Rojo's own Accept and Settings
	-- pages: connected, connecting and a failed sync too, in one view and one
	-- style (2026-12-07: no second "Details" page in Rojo's stock style; the
	-- sync tick opens Rojo's View changes window instead, ChangeWindows).
	local showProjects = status == AppStatus.NotConnected
		or status == AppStatus.Connecting
		or status == AppStatus.Error
		or status == AppStatus.Connected

	local function createPageElement(appStatus, additionalProps)
		additionalProps = additionalProps or {}

		local props = Dictionary.merge(additionalProps, {
			component = StatusPages[appStatus],
			active = self.state.appStatus == appStatus,
		})

		return e(Page, props)
	end

	return e(StudioPluginContext.Provider, {
		value = self.props.plugin,
	}, {
		e(Theme.StudioProvider, nil, {
			tooltip = e(Tooltip.Provider, nil, {
				gui = e(StudioPluginGui, {
					id = pluginName,
					title = pluginName,
					active = self.state.guiEnabled,
					isEphemeral = false,

					initDockState = Enum.InitialDockState.Right,
					overridePreviousState = false,
					floatingSize = Vector2.new(360, 390),
					minimumSize = Vector2.new(320, 320),

					zIndexBehavior = Enum.ZIndexBehavior.Sibling,

					onInitialState = function(initialState)
						self:setState({
							guiEnabled = initialState,
						})
					end,

					onClose = function()
						self:setState({
							guiEnabled = false,
						})
					end,
				}, {
					Tooltips = e(Tooltip.Container, nil),

					-- The gateway's project list (Rojo's not-connected, connecting
					-- and error pages, and the connected one until Details is opened).
					ProjectsPage = e(Page, {
						component = ProjectsPage,
						active = showProjects,
						status = status,
						sessionId = self.managedProjectId,
						errorMessage = self.state.errorMessage,
						projects = self.state.managedProjects,
						online = self.state.managerOnline,
						window = self.state.gatewayWindow,
						banner = self:gatewayBanner(),
						refused = self.state.gatewayRefused ~= nil,
						holds = self.state.gatewayHolds,
						pickOnly = self.state.gatewayPickOnly,
						note = self.state.gatewayNote,
						confirmMove = self.state.confirmMove,
						syncingId = if status == AppStatus.Connected then self.managedProjectId else nil,
						patchData = self.state.patchData,
						address = if status == AppStatus.Connected then self.state.address else nil,

						onSync = function(project)
							-- Sync here over a stale lease (its window is gone, or is this place again) takes it over.
							self:syncProject(project, project.takeover == true)
						end,
						onAskMove = function(project)
							self:setState({ confirmMove = project.id })
						end,
						onCancelMove = function()
							self:setState({ confirmMove = Roact.None })
						end,
						onMove = function(project)
							self:syncProject(project, true)
						end,
						onDisconnect = function()
							self:stopSyncing()
						end,
						onDetails = function()
							self:setState({ showChanges = true })
						end,
						onRetry = function()
							self:refreshManagedProjects()
						end,
						onDismissError = function()
							self:setState({
								appStatus = AppStatus.NotConnected,
								toolbarIcon = Icons.normal(),
							})
						end,
						onTryAgain = function(project)
							self:setState({
								appStatus = AppStatus.NotConnected,
								toolbarIcon = Icons.normal(),
							})
							self:syncProject(project, project.takeover == true)
						end,
						onNavigateSettings = function()
							self.backPage = status
							self:setState({
								appStatus = AppStatus.Settings,
							})
						end,
					}),

					ConfirmingPage = createPageElement(AppStatus.Confirming, {
						confirmData = self.state.confirmData,
						patchTree = self.state.patchTree,
						createPopup = not self.state.guiEnabled,

						onAbort = function()
							self.confirmationBindable:Fire("Abort")
						end,
						onAccept = function()
							self.confirmationBindable:Fire("Accept")
						end,
						onReject = function()
							self.confirmationBindable:Fire("Reject")
						end,
					}),

					-- Rojo's View changes window (and its diffs), from the panel's sync tick.
					Changes = e(ChangeWindows, {
						open = status == AppStatus.Connected and self.state.showChanges,
						onClose = function()
							self:setState({ showChanges = false })
						end,
						patchTree = self.state.patchTree,
						patchData = self.state.patchData,
						serveSession = self.serveSession,
						transparency = OPAQUE,
					}),

					Settings = createPageElement(AppStatus.Settings, {
						syncActive = self.serveSession ~= nil
							and self.serveSession:getStatus() == ServeSession.Status.Connected,

						onBack = function()
							self:setState({
								appStatus = self.backPage or AppStatus.NotConnected,
							})
						end,
					}),
				}),

				RojoNotifications = e("ScreenGui", {
					ZIndexBehavior = Enum.ZIndexBehavior.Sibling,
					ResetOnSpawn = false,
					DisplayOrder = 100,
				}, {
					Notifications = e(Notifications, {
						soundPlayer = self.props.soundPlayer,
						notifications = self.state.notifications,
						onClose = function(id)
							self:closeNotification(id)
						end,
					}),
				}),
			}),

			-- Studio shortcuts go through the gateway like the panel's buttons:
			-- Connect syncs this place's project (when it is the only one and
			-- free), Disconnect stops the sync here.
			toggleAction = e(StudioPluginAction, {
				name = "GatewayRojoConnection",
				title = "Gateway: Sync/Disconnect",
				description = "Syncs this place's Rojo project here, or stops the sync",
				icon = Icons.normal(),
				bindable = true,
				onTriggered = function()
					if self.serveSession == nil then
						self:syncPlaceProject()
					else
						self:stopSyncing()
					end
				end,
			}),

			connectAction = e(StudioPluginAction, {
				name = "GatewayRojoConnect",
				title = "Gateway: Sync",
				description = "Syncs this place's Rojo project here",
				icon = Icons.normal(),
				bindable = true,
				onTriggered = function()
					if self.serveSession == nil then
						self:syncPlaceProject()
					end
				end,
			}),

			disconnectAction = e(StudioPluginAction, {
				name = "GatewayRojoDisconnect",
				title = "Gateway: Disconnect",
				description = "Stops the Rojo sync in this window",
				icon = Icons.normal(),
				bindable = true,
				onTriggered = function()
					if self.serveSession ~= nil then
						self:stopSyncing()
					end
				end,
			}),

			toolbar = e(StudioToolbar, {
				name = pluginName,
			}, {
				button = e(StudioToggleButton, {
					name = GatewayConfig.NAME,
					tooltip = "Show or hide the gateway's Rojo projects",
					icon = self.state.toolbarIcon,
					active = self.state.guiEnabled,
					enabled = true,
					onClick = function()
						self:setState(function(state)
							return {
								guiEnabled = not state.guiEnabled,
							}
						end)
					end,
				}),
			}),
		}),
	})
end

return function(props)
	local mergedProps = Dictionary.merge(props, {
		soundPlayer = soundPlayer.new(Settings),
	})

	return e(App, mergedProps)
end
