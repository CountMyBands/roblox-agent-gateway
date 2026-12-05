-- The harness's Response for this request id, or PENDING.
local HttpService = game:GetService("HttpService")
local folder = game:GetService(__PROTOCOL_SERVICE__):FindFirstChild(__PROTOCOL_FOLDER__)
local deadline = os.clock() + __WAIT_SECONDS__
while os.clock() < deadline do
	local raw = folder and folder:GetAttribute("Response")
	if raw then
		local ok, response = pcall(HttpService.JSONDecode, HttpService, raw)
		if ok and response.Id == __ID__ then return raw end
	end
	task.wait(__POLL_SECONDS__)
end
return "PENDING"
