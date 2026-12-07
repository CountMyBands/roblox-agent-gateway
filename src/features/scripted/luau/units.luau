--@include find-folders
-- Runs the unit modules in Edit mode and answers the runner's JSON report.
-- execute_luau cuts long answers, so a report longer than
-- __MAX_CHARS__ keeps every case that did not pass (each message cut to
-- __MESSAGE_CHARS__) and only counts the passing ones (PassedOmitted).
local HttpService = game:GetService("HttpService")
local roots = findFolders()
local Runner = require(roots.Client[__RUNNER_MODULE__])
local report = Runner:RunUnits(roots.Server:FindFirstChild(__UNITS_FOLDER__), __FILTER__)
local text = Runner:Encode(report)
if #text <= __MAX_CHARS__ or type(report) ~= "table" or type(report.Cases) ~= "table" then
	return text
end
local kept, omitted = {}, 0
for _, case in report.Cases do
	if type(case) == "table" and case.Status == "pass" then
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
