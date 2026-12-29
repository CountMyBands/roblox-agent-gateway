--@include find-folders
-- Starts the unit modules in Edit mode in a thread of their own and answers STARTED at once; units-poll.luau reads
-- the runner's JSON report from the box this leaves (PLAYTESTS_SCRIPTED_UNITS_BOX_PREFIX). One long call that ran
-- every unit lost its answer on slower Windows machines ("Target is not reachable"). Sent again with the
-- same id (an answer lost on the way), it starts nothing new, so the units never run twice.
-- execute_luau cuts long answers, so a report longer than __MAX_CHARS__ keeps every case that did not pass (each
-- message cut to __MESSAGE_CHARS__) and only counts the passing ones (PassedOmitted). A known red an older harness
-- reports as a pass, and a setup case (0 checks), are no passes and stay.
-- The runner lists the unit modules itself (the folder's children), so with helpers among them (`-- helper`) it is
-- handed a view of the folder whose GetChildren leaves them out; they stay in the real one for the units to require.
local HttpService = game:GetService("HttpService")
local HELPERS = __HELPERS__
local home = game:GetService(__BOX_SERVICE__)
local name = __BOX_PREFIX__ .. __ID__
if home:FindFirstChild(name) then return "STARTED" end
local box = Instance.new("StringValue")
box.Name = name
box:SetAttribute("State", "RUNNING")
box.Parent = home

local function withoutHelpers(folder)
	if not folder or next(HELPERS) == nil then return folder end
	local view = {}
	function view.GetChildren()
		local kept = {}
		for _, child in folder:GetChildren() do
			if not HELPERS[child.Name] then table.insert(kept, child) end
		end
		return kept
	end
	return setmetatable(view, {
		__index = function(_, key)
			local value = folder[key]
			if type(value) ~= "function" then return value end
			return function(_, ...) return value(folder, ...) end
		end,
	})
end

local function run()
	local roots = findFolders()
	local Runner = require(roots.Client[__RUNNER_MODULE__])
	local report = Runner:RunUnits(withoutHelpers(roots.Server:FindFirstChild(__UNITS_FOLDER__)), __FILTER__)
	local text = Runner:Encode(report)
	if #text <= __MAX_CHARS__ or type(report) ~= "table" or type(report.Cases) ~= "table" then
		return text
	end
	local kept, omitted = {}, 0
	for _, case in report.Cases do
		if type(case) == "table" and case.Status == "pass" and not case.KnownRed and case.Checks ~= 0 then
			omitted += 1
		else
			if type(case) == "table" and type(case.Message) == "string" and #case.Message > __MESSAGE_CHARS__ then
				case.Message = string.sub(case.Message, 1, __MESSAGE_CHARS__) .. "…"
			end
			table.insert(kept, case)
		end
	end
	report.Cases = kept
	report.PassedOmitted = omitted
	report.FullChars = #text
	return HttpService:JSONEncode(report)
end

task.spawn(function()
	local ok, result = xpcall(run, debug.traceback)
	box.Value = tostring(result)
	box:SetAttribute("State", if ok then "DONE" else "ERROR")
end)
return "STARTED"
