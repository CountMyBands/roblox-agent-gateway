--@include find-folders
-- run_playtest's multi-client session, in the test server (a Script the gateway writes into the copy). Idle unless the
-- test's arguments carry the gateway's request. Waits for every client's harness, runs the suites' server halves here
-- and their client halves on every client at once, and ends the test with one JSON report, which
-- ExecuteMultiplayerTestAsync answers in the copy's Edit (multi-start).
local StudioTestService = game:FindService("StudioTestService")
if not StudioTestService then return end
local gotArgs, testArgs = pcall(StudioTestService.GetTestArgs, StudioTestService)
if (not gotArgs) or (type(testArgs) ~= "table") or (type(testArgs[__ARGS_KEY__]) ~= "table") then return end
local request = testArgs[__ARGS_KEY__]

local HttpService = game:GetService("HttpService")
local LogService = game:GetService("LogService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local started = os.clock()
local errors = {}
LogService.MessageOut:Connect(function(message, kind)
	if kind == Enum.MessageType.MessageError and #errors < __LIMIT__ then table.insert(errors, "Server: " .. string.sub(message, 1, __MAX_CHARS__)) end
end)

-- Each client's console errors, asked for at the end (the LocalScript of the same name answers).
local logs = Instance.new("RemoteFunction")
logs.Name = __SCRIPT__
logs.Parent = ReplicatedStorage

local function fail(case, message)
	return { Suite = "(harness)", Case = case, Side = "Server", Status = "fail", Message = message }
end

local function waitUntil(deadline, done)
	while (not done()) and os.clock() < deadline do task.wait(__POLL_SECONDS__) end
	return done()
end

local function run()
	local clients = request.Clients
	local ready = {}
	local booted = waitUntil(started + request.BootSeconds, function()
		ready = {}
		for _, player in Players:GetPlayers() do
			if player:GetAttribute(__READY_ATTRIBUTE__) and player.Character and player.Character.PrimaryPart then table.insert(ready, player) end
		end
		return #ready >= clients
	end)
	if not booted then
		return { Ok = false, Cases = { fail("(boot)", `{#ready} of {clients} clients had the PlayTest harness ready {request.BootSeconds}s after the test started`) } }
	end
	table.sort(ready, function(a, b) return a.Name < b.Name end)
	while #ready > clients do table.remove(ready) end
	local bootSeconds = os.clock() - started
	for i, player in ready do player:SetAttribute(__CLIENT_NUMBER_ATTRIBUTE__, i) end

	-- The gateway checks that this server and every client run the run's code (check-sources.luau in each); only its
	-- "go" starts the suites.
	if request.Check then
		workspace:SetAttribute(__CODE_STATE_ATTRIBUTE__, "ready")
		local function state() return workspace:GetAttribute(__CODE_STATE_ATTRIBUTE__) end
		if not waitUntil(os.clock() + request.CheckSeconds, function() return state() ~= "ready" end) then
			return { Ok = false, Cases = { { Suite = "(harness)", Case = "(code)", Side = "Server", Status = "not run", Fault = "gateway", Message = `the gateway did not check the test's code within {request.CheckSeconds}s` } } }
		end
		if state() ~= "go" then return { Ok = false, Cases = {} } end
	end

	-- A metered test: the gateway starts its wire sampler in every client (they need plugin capability), then says go.
	local metered = false
	if request.Wire then
		workspace:SetAttribute(__WIRE_STATE_ATTRIBUTE__, "ready")
		metered = waitUntil(os.clock() + request.WireSeconds, function() return workspace:GetAttribute(__WIRE_STATE_ATTRIBUTE__) == "go" end)
	end

	local roots = findFolders()
	local protocol = game:GetService(__PROTOCOL_SERVICE__):FindFirstChild(__PROTOCOL_FOLDER__)
	local clientAPI = protocol and protocol:FindFirstChild(__CLIENT_API__)
	if (not roots.Server) or (not roots.Client) or (not clientAPI) then
		return { Ok = false, Cases = { fail("(run)", "the PlayTest harness (its folders or " .. __CLIENT_API__ .. ") is missing in the test server") } }
	end
	local names = request.Names
	local start = os.clock()
	local deadline = start + request.SuiteSeconds
	local timedOut = function(suite, side) return { Suite = suite, Case = "(run)", Side = side, Status = "timeout", Message = `still running after {request.SuiteSeconds}s` } end

	-- The suites, all halves at once; their cases.
	local note = nil
	local function runSuites()
		-- A harness whose server module runs suites for a list of players, client 1 first
		-- (Service:RunSuites(names, players, clientAPI)), pairs the halves itself (its t.syncHalf); it runs them, and its
		-- sides "Client1", "Client2" read as the gateway's "Client 1", "Client 2".
		-- Only a pairing harness (its Runner has Meet: Framework v2) takes a list: v1's RunSuites takes one
		-- Player and its client half fails on a list, so a v1 harness runs below without pairing, and the report says so.
		local gotService, Service = pcall(require, roots.Server[__SERVER_MODULE__])
		local gotRunner, PairingRunner = pcall(require, roots.Client[__RUNNER_MODULE__])
		local pairing = gotRunner and (type(PairingRunner) == "table") and (type(PairingRunner.Meet) == "function")
		if gotService and (type(Service) == "table") and (type(Service.RunSuites) == "function") and not pairing then
			note = "this game's PlayTest harness has no client pairing (its Runner has no Meet; Framework v1): its RunSuites takes one player, so the suites ran with the gateway's own context and t.syncHalf is not there"
		end
		if pairing and gotService and (type(Service) == "table") and (type(Service.RunSuites) == "function") then
			local job = { Done = false }
			task.spawn(function()
				local ok, report = pcall(Service.RunSuites, Service, names, table.clone(ready), clientAPI)
				job.Report = if ok and type(report) == "table" then report else { Error = tostring(report) }
				job.Done = true
			end)
			waitUntil(deadline, function() return job.Done end)
			local results = {}
			if not job.Done then
				table.insert(results, timedOut("(server)", "Server"))
			elseif job.Report.Error then
				table.insert(results, fail("(server)", tostring(job.Report.Error)))
			end
			for _, result in (job.Report and job.Report.Cases) or {} do
				local n = string.match(tostring(result.Side or ""), "^Client%s*(%d+)$")
				if n then result.Side = `Client {n}` end
				table.insert(results, result)
			end
			return results
		end

		local Runner = require(roots.Client[__RUNNER_MODULE__])

		-- Every client's halves at once.
		local jobs = {}
		for i, player in ready do
			local job = { Side = `Client {i}`, Done = false }
			table.insert(jobs, job)
			task.spawn(function()
				local ok, report = pcall(clientAPI.InvokeClient, clientAPI, player, { Kind = "Suite", Names = names })
				job.Report = if ok and type(report) == "table" then report else { Error = tostring(report) }
				job.Done = true
			end)
		end

		-- The server's halves, with every client named.
		local function clientOf(i, message) return clientAPI:InvokeClient(ready[i], message) end
		local server = { Done = false }
		local suites = roots.Server:FindFirstChild(__SUITES_FOLDER__)
		task.spawn(function()
			local ok, results = pcall(Runner.RunSuites, Runner, suites, names, { Side = "Server", Context = {
				clients = #ready,
				player = function() return ready[1] end,
				players = function() return table.clone(ready) end,
				client = function(message) return clientOf(1, message) end,
				clientOf = clientOf,
				observer = function() return ready[2] end,
				observerClient = function(message) return clientOf(2, message) end,
			} })
			server.Results = if ok then results else { fail("(server)", tostring(results)) }
			server.Done = true
		end)

		waitUntil(deadline, function()
			if not server.Done then return false end
			for _, job in jobs do
				if not job.Done then return false end
			end
			return true
		end)

		local results = {}
		local found = {}
		for _, module in if suites then suites:GetChildren() else {} do
			if module:IsA("ModuleScript") then found[module.Name] = true end
		end
		if server.Done then
			for _, result in server.Results do table.insert(results, result) end
		else
			table.insert(results, timedOut("(server)", "Server"))
		end
		for _, job in jobs do
			if not job.Done then
				table.insert(results, timedOut("(client)", job.Side))
				continue
			end
			if job.Report.Error then table.insert(results, { Suite = "(client)", Case = "(run)", Side = job.Side, Status = "fail", Message = tostring(job.Report.Error) }) end
			for _, result in job.Report.Cases or {} do
				result.Side = job.Side
				table.insert(results, result)
			end
			for _, name in job.Report.Found or {} do found[name] = true end
		end
		for _, name in names or {} do
			if not found[name] then
				table.insert(results, { Suite = name, Case = "(missing)", Side = "Server", Status = "fail", Message = `No suite named "{name}" in PlayTest/Suites on the server or the client` })
			end
		end
		return results
	end
	local results = runSuites()
	for _, result in results do result.Clients = #ready end

	-- The samplers close their last row; the test stays up until the gateway has read them.
	if metered then
		workspace:SetAttribute(__WIRE_STATE_ATTRIBUTE__, "done")
		waitUntil(os.clock() + request.WireSeconds, function() return workspace:GetAttribute(__WIRE_STATE_ATTRIBUTE__) == "collected" end)
	end

	-- Each client's console errors.
	for i, player in ready do
		local answer = nil
		task.spawn(function()
			local ok, list = pcall(logs.InvokeClient, logs, player)
			answer = if ok and type(list) == "table" then list else {}
		end)
		waitUntil(os.clock() + __LOG_WAIT_SECONDS__, function() return answer ~= nil end)
		for _, message in answer or {} do
			if #errors < __LIMIT__ then table.insert(errors, `Client {i}: {message}`) end
		end
	end

	-- As the gateway counts them (caseKind): a known red (an older harness's pass with KnownRed set) and a skip are no
	-- passes, and a case with 0 checks is setup only.
	local passed, failed, skipped, knownRed = 0, 0, 0, 0
	for _, result in results do
		if result.Status == "known red" or (result.Status == "pass" and result.KnownRed) then
			knownRed += 1
		elseif result.Status == "skip" then
			skipped += 1
		elseif result.Status ~= "pass" then
			failed += 1
		elseif result.Checks ~= 0 then
			passed += 1
		end
	end
	return {
		Ok = failed == 0 and passed > 0, Passed = passed, Failed = failed, Skipped = skipped, KnownRed = knownRed, Clients = #ready, Cases = results, Metered = if request.Wire then metered else nil, Note = note,
		Seconds = math.floor((os.clock() - start) * 1000) / 1000, BootSeconds = math.floor(bootSeconds * 10) / 10,
	}
end

task.spawn(function()
	local ok, report = pcall(run)
	if not ok then report = { Ok = false, Cases = { fail("(run)", tostring(report)) } } end
	report.Errors = errors
	local encoded, json = pcall(HttpService.JSONEncode, HttpService, report)
	if not encoded then json = HttpService:JSONEncode({ Ok = false, Cases = { fail("(report)", "could not encode the report: " .. tostring(json)) }, Errors = errors }) end
	StudioTestService:EndTest(json)
end)
