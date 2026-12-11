--[[
	Lets other code drive the plugin without clicking through its UI. A folder
	named GatewayConfig.FOLDER (the gateway's ROJO_GATEWAY_PLUGIN_FOLDER) is
	placed in CoreGui with:

	- ListProjects (BindableFunction): () -> { project }
	- Connect (BindableFunction): (project: string, options: { start: boolean?, timeout: number?, accept: boolean?, host: string?, port: number? }?) -> status
	  accept = true accepts the initial sync without the confirmation prompt.
	  host and port: the address the gateway picked for this window (its
	  rojo_connect passes them); without them, the address the project list
	  gives. copyOf (version 4): the place a gateway test copy (a local file,
	  PlaceId 0) was made from, for its one-time sync: allowed only when the
	  project serves that place; Rojo checks the place against it, the copy
	  keeps PlaceId 0 (Rojo never sets its place or game) and two-way sync
	  stays off.
	- SyncOnce (BindableFunction, version 5): (project: string, options: { copyOf: number, host: string?, port: number?, start: boolean?, timeout: number? }) -> result
	  A gateway test copy's sync with no live connection: Rojo's own first sync of the project (adds, changes,
	  removals) applied once, then nothing: no session, no WebSocket, nothing written back. Only in a test copy
	  (a local file, PlaceId 0) of a place the project serves (copyOf), and only while no session runs here.
	  result: { projectName, added, updated, removed, unapplied, unappliedSummary? } (instance counts).
	- Disconnect (BindableFunction): () -> boolean
	- GetStatus (BindableFunction): () -> status
	- StatusChanged (BindableEvent): fired with the new status

	CoreGui is used because it belongs to this Studio window alone: it is never
	saved into the place or replicated to Team Create collaborators, and only
	code running with plugin security (other plugins, the command bar, Studio
	automation) can reach it.

	Failures are raised as errors so callers can tell them apart with pcall.

	The folder's AutomationVersion attribute is 2 since Connect takes accept,
	3 since it takes host and port, 4 since it takes copyOf and 5 since
	SyncOnce (GatewayConfig.AUTOMATION_VERSION).

	The gateway's agents (rojo_connect) drive this: the gateway takes the
	project's lease first, then runs Connect here. The folder also holds this
	window's identity for the gateway: Session (made here), PluginVersion, and
	StudioId (stamped by rojo_connect).
]]

local CoreGui = game:GetService("CoreGui")

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Log = require(Packages.Log)
local Http = require(Packages.Http)

local Config = require(Plugin.Config)
local ServeSession = require(Plugin.ServeSession)
local ApiContext = require(Plugin.ApiContext)
local Gateway = require(Plugin.Gateway)
local GatewayConfig = require(Plugin.GatewayConfig)

local HttpService = game:GetService("HttpService")

local FOLDER_NAME = GatewayConfig.FOLDER
local AUTOMATION_VERSION = GatewayConfig.AUTOMATION_VERSION
local DEFAULT_TIMEOUT = 60
local SESSION_POLL_INTERVAL = 0.1
local MANAGER_POLL_INTERVAL = 0.5

local function now(): number
	return DateTime.now().UnixTimestampMillis / 1000
end

-- Promise:expect() would rethrow the raw Http.Error table, and its connect
-- failure message tells the user to run 'rojo serve', which is wrong here.
local function awaitManager(promise)
	local success, result = promise:await()
	if success then
		return result
	end

	if type(result) == "table" and result.type == Http.Error.Kind.ConnectFailed then
		error(`Could not reach the gateway at {Config.managerUrl}. Make sure it is running.`, 0)
	end
	error(`RAG (Roblox Agent Gateway) request failed: {tostring(result)}`, 0)
end

--[[
	A session that ended before it connected, in words that fit the gateway:
	Rojo's own connect failure says to run 'rojo serve', which is the
	gateway's job here, so it names the project and the address instead.
	label and project are optional (GetStatus has only the message).
]]
local function sessionError(message: string?, label: string?, project): string?
	if message == nil or message == "" then
		return if label then `Sync session for '{label}' was disconnected before it connected` else message
	end
	if string.find(message, "Couldn't connect to the Rojo server", 1, true) then
		local address = if project and project.host then ` at {project.host}:{project.port}` else ""
		local name = if label then ` for '{label}'` else ""
		return `Couldn't reach Rojo{name}{address}: its server in the gateway isn't answering (check the project on the gateway's Projects page)`
	end
	return message
end

local function normalize(text: string): string
	-- Lets "Folder / Name", "folder/name" and Windows paths match regardless of
	-- spacing, slash direction, or case.
	return string.lower((string.gsub(text, "%s*[/\\]%s*", "/")))
end

local AutomationApi = {}
AutomationApi.__index = AutomationApi
AutomationApi.sessionError = sessionError

function AutomationApi.projectLabel(project): string
	local name = tostring(project.name or project.id)
	local folderName = if type(project.folderPath) == "string"
		then string.match(project.folderPath, "[^/\\]+$") or project.folderPath
		else nil

	return if folderName then `{folderName}/{name}` else name
end

-- Resolves a caller's project reference against the manager's project list.
-- Ids win outright; otherwise a name, folder/name label, or project file path
-- must match exactly one project.
function AutomationApi.findProject(projects, query: string)
	for _, project in projects do
		if project.id == query then
			return project
		end
	end

	local wanted = normalize(query)
	local matches = {}
	for _, project in projects do
		if
			(type(project.name) == "string" and normalize(project.name) == wanted)
			or normalize(AutomationApi.projectLabel(project)) == wanted
			or (type(project.projectPath) == "string" and normalize(project.projectPath) == wanted)
		then
			table.insert(matches, project)
		end
	end

	if #matches == 1 then
		return matches[1]
	end

	local labels = {}
	for _, project in if #matches == 0 then projects else matches do
		table.insert(labels, AutomationApi.projectLabel(project))
	end
	local list = if #labels > 0 then table.concat(labels, ", ") else "none"

	if #matches == 0 then
		return nil, `No Rojo project matches '{query}'. Available projects: {list}`
	end
	return nil, `'{query}' matches more than one project ({list}). Use the folder/name label or the project id.`
end

-- handoff: what the code before it handed over in a swap (App:handoff): the folder keeps its session and stamp.
function AutomationApi.new(app, handoff)
	local self = setmetatable({
		__app = app,
	}, AutomationApi)

	if CoreGui:FindFirstChild(FOLDER_NAME) then
		Log.warn("Another CoreGui.{} already exists; automation callers may find the wrong one", FOLDER_NAME)
	end

	local folder = Instance.new("Folder")
	folder.Name = FOLDER_NAME
	folder.Archivable = false
	folder:SetAttribute("AutomationVersion", AUTOMATION_VERSION)
	folder:SetAttribute("PluginVersion", GatewayConfig.VERSION)
	folder:SetAttribute("Session", HttpService:GenerateGUID(false))
	if type(handoff) == "table" and type(handoff.folder) == "table" then
		for name, value in handoff.folder do
			if name ~= "AutomationVersion" and name ~= "PluginVersion" then
				folder:SetAttribute(name, value)
			end
		end
	end

	local function bindFunction(name: string, callback)
		local bindable = Instance.new("BindableFunction")
		bindable.Name = name
		bindable.OnInvoke = callback
		bindable.Parent = folder
	end

	bindFunction("ListProjects", function()
		return self:listProjects()
	end)
	bindFunction("Connect", function(query, options)
		return self:connect(query, options)
	end)
	bindFunction("SyncOnce", function(query, options)
		return self:syncOnce(query, options)
	end)
	bindFunction("Disconnect", function(options)
		-- A caller's Disconnect frees the gateway's lease first, as the panel's does:
		-- otherwise the gateway reconnects the sync it still holds (ROJO_SYNC_REATTACH).
		-- The gateway's own rojo_connect frees it itself after (options.gateway).
		local fromGateway = type(options) == "table" and options.gateway == true
		if app.serveSession ~= nil and not fromGateway then
			pcall(Gateway.disconnect)
		end
		return self:disconnect()
	end)
	bindFunction("GetStatus", function()
		return app:getExternalStatus()
	end)

	local statusChanged = Instance.new("BindableEvent")
	statusChanged.Name = "StatusChanged"
	statusChanged.Parent = folder

	folder.Parent = CoreGui

	self.__folder = folder
	self.__statusChanged = statusChanged

	return self
end

function AutomationApi:fireStatusChanged(status)
	self.__statusChanged:Fire(status)
end

function AutomationApi:destroy()
	self.__folder:Destroy()
end

-- The folder's attributes (its session, and the window id the gateway stamped), for a swap's handoff.
function AutomationApi:attributes()
	return self.__folder:GetAttributes()
end

function AutomationApi:listProjects()
	local projects = {}
	for _, project in awaitManager(self.__app:fetchManagedProjects()) do
		local copy = table.clone(project)
		copy.label = AutomationApi.projectLabel(project)
		table.insert(projects, copy)
	end
	return projects
end

function AutomationApi:connect(query, options)
	if type(query) ~= "string" then
		error("Connect expects a project id, name, or folder/name label", 0)
	end
	options = if type(options) == "table" then options else {}

	local app = self.__app
	local deadline = now() + (tonumber(options.timeout) or DEFAULT_TIMEOUT)
	local accept = options.accept == true

	local project, findError = AutomationApi.findProject(awaitManager(app:fetchManagedProjects()), query)
	if project == nil then
		error(findError, 0)
	end
	local label = AutomationApi.projectLabel(project)

	if self.__syncingOnce then
		error("This window is running a test copy's one-time sync; connect after it ends", 0)
	end

	if app.serveSession ~= nil then
		-- Asking for the project that is already syncing (or still connecting)
		-- just waits for it, so callers can safely retry Connect.
		if app.managedProjectId ~= project.id then
			local current = app:getExternalStatus()
			error(
				`Already syncing {current.projectName or current.address or "another project"}; call Disconnect before connecting to '{label}'`,
				0
			)
		end
		-- A session already waiting on the prompt for this project is accepted
		-- when the caller asks, instead of timing out behind it.
		if accept and app:getExternalStatus().status == "Confirming" then
			app.confirmationBindable:Fire("Accept")
		end
	else
		-- Rojo refuses a project with servePlaceIds in a local file (PlaceId 0): say so before it does. A gateway test
		-- copy of one of the project's places may sync once (copyOf).
		local copyOf = tonumber(options.copyOf)
		if copyOf ~= nil then
			if game.PlaceId ~= 0 then
				error(`copyOf is only for a test copy (a local file); this window is place {game.PlaceId}`, 0)
			end
			if type(project.placeIds) ~= "table" or not table.find(project.placeIds, copyOf) then
				error(`{project.name or label} does not serve place {copyOf}`, 0)
			end
		elseif game.PlaceId == 0 and type(project.placeIds) == "table" and #project.placeIds > 0 then
			error(`{project.name or label} only syncs into its own place`, 0)
		end
		if project.state ~= "running" then
			if not options.start then
				error(
					`Project '{label}' is {project.state or "not running"}; start it in the gateway or pass \{ start = true }`,
					0
				)
			end
			project = self:__startProject(project, label, deadline)
		end

		-- The gateway picked the address for this window (the app's tunnel, Tailscale, LAN or this PC).
		if type(options.host) == "string" and options.host ~= "" and tonumber(options.port) then
			project = table.clone(project)
			project.host = options.host
			project.port = tonumber(options.port)
		end
		app:connectManagedProject(project, accept, copyOf)
		if app.serveSession == nil then
			error(app.state.errorMessage or `Could not start a sync session for '{label}'`, 0)
		end
	end

	local session = app.serveSession
	while true do
		local status = session:getStatus()
		if status == ServeSession.Status.Connected then
			return app:getExternalStatus()
		elseif status == ServeSession.Status.Disconnected then
			-- Rojo's own words (GetStatus has them reworded without the project).
			error(sessionError(app.state.errorMessage, label, project), 0)
		elseif now() >= deadline then
			-- The session is left running: it is usually waiting on the user to
			-- accept the initial sync, which may still happen.
			error(`Timed out connecting to '{label}' (status: {app:getExternalStatus().status})`, 0)
		end

		task.wait(SESSION_POLL_INTERVAL)
	end
end

-- A test copy's sync with no live connection (SyncOnce in the header). Errors as Connect's do.
function AutomationApi:syncOnce(query, options)
	if type(query) ~= "string" then
		error("SyncOnce expects a project id, name, or folder/name label", 0)
	end
	options = if type(options) == "table" then options else {}

	local app = self.__app
	local deadline = now() + (tonumber(options.timeout) or DEFAULT_TIMEOUT)
	local copyOf = tonumber(options.copyOf)
	if copyOf == nil then
		error("SyncOnce is only for a gateway test copy: copyOf (the place it was made from) is required", 0)
	end
	if game.PlaceId ~= 0 then
		error(`SyncOnce is only for a test copy (a local file); this window is place {game.PlaceId}`, 0)
	end
	if self.__syncingOnce then
		error("A test copy's sync is already running in this window", 0)
	end
	if app.serveSession ~= nil then
		error("This window has a Rojo session; a test copy's sync runs only without one", 0)
	end

	local project, findError = AutomationApi.findProject(awaitManager(app:fetchManagedProjects()), query)
	if project == nil then
		error(findError, 0)
	end
	local label = AutomationApi.projectLabel(project)
	if type(project.placeIds) ~= "table" or not table.find(project.placeIds, copyOf) then
		error(`{project.name or label} does not serve place {copyOf}`, 0)
	end
	if project.state ~= "running" then
		if not options.start then
			error(`Project '{label}' is {project.state or "not running"}; start it in the gateway or pass \{ start = true }`, 0)
		end
		project = self:__startProject(project, label, deadline)
	end

	local host = project.host or "localhost"
	local port = project.port
	if type(options.host) == "string" and options.host ~= "" and tonumber(options.port) then
		host = options.host
		port = tonumber(options.port)
	end
	local baseUrl = if string.find(host, "^https?://")
		then string.format("%s:%s", host, tostring(port))
		else string.format("http://%s:%s", host, tostring(port))

	-- Rojo checks the source place (the copy keeps PlaceId 0); two-way sync is off.
	local session = ServeSession.new({
		apiContext = ApiContext.new(baseUrl, { placeId = copyOf }),
		twoWaySync = false,
		copySync = true,
	})
	self.__syncingOnce = true
	local seconds = math.max(deadline - now(), 0)
	local ok, result = session:syncOnce():timeout(seconds, `Timed out syncing '{label}' into this test copy`):await()
	self.__syncingOnce = false
	if not ok then
		error(sessionError(tostring(result), label, project), 0)
	end
	return result
end

function AutomationApi:__startProject(project, label: string, deadline: number)
	local app = self.__app
	local started, status = Gateway.startProject(project.id)
	if started == nil and status == nil then
		error(`Could not reach the gateway at {Config.managerUrl}. Make sure it is running.`, 0)
	elseif started == nil or started.error then
		error(`Could not start '{label}': {if started then started.error else `HTTP {status}`}`, 0)
	end

	-- "stopped" is not treated as a failure: a project that was still shutting
	-- down when start was requested passes through it before the manager
	-- restarts it.
	while true do
		task.wait(MANAGER_POLL_INTERVAL)

		local current = AutomationApi.findProject(awaitManager(app:fetchManagedProjects()), project.id)
		if current == nil then
			error(`Project '{label}' was removed from the gateway while starting`, 0)
		elseif current.state == "running" then
			return current
		elseif current.state == "error" then
			error(`Project '{label}' failed to start: {current.detail or current.state}`, 0)
		elseif now() >= deadline then
			error(`Timed out waiting for project '{label}' to start`, 0)
		end
	end
end

function AutomationApi:disconnect(): boolean
	local app = self.__app
	if app.serveSession == nil then
		return false
	end

	if app:getExternalStatus().status == "Confirming" then
		-- The session is blocked waiting for the confirmation dialog, so stopping
		-- it directly would strand that thread. Answering the dialog unblocks it.
		app.confirmationBindable:Fire("Abort")
	else
		app:endSession()
	end
	return true
end

return AutomationApi
