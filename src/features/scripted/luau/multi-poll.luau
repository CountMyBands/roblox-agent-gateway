-- The multi-client test's JSON report for this id once the test ended (multi-start), or WAITING.
local deadline = os.clock() + __WAIT_SECONDS__
while os.clock() < deadline do
	local answers = _G[__SCRIPT__]
	local raw = answers and answers[__ID__]
	if raw then
		answers[__ID__] = nil
		return raw
	end
	task.wait(__POLL_SECONDS__)
end
return "WAITING"
