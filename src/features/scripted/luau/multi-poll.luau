-- The multi-client test's JSON report for this id once the test ended (multi-start; in parts when it is long:
-- report-part), or WAITING. Reading changes nothing: a part whose answer was lost can be read again (multi-clean drops it).
--@include report-part
local deadline = os.clock() + __WAIT_SECONDS__
while os.clock() < deadline do
	local answers = _G[__SCRIPT__]
	local raw = answers and answers[__ID__]
	if raw then return part(raw) end
	task.wait(__POLL_SECONDS__)
end
return "WAITING"
