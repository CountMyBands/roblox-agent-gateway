-- Writes the gateway's multi-client scripts into the copy (Edit) and starts a Studio multiplayer test, a server and
-- __CLIENTS__ clients. Answers STARTED at once; the test's JSON report lands in _G[__SCRIPT__][__ID__] when the
-- test ends (multi-poll). A test Studio refused, or ended with no report, answered nothing: "not run", never a failure.
local HttpService = game:GetService("HttpService")
local StudioTestService = game:GetService("StudioTestService")
local ServerScriptService = game:GetService("ServerScriptService")
local StarterPlayerScripts = game:GetService("StarterPlayer"):FindFirstChildOfClass("StarterPlayerScripts")
if not StarterPlayerScripts then return "ERROR no StarterPlayerScripts in this place" end
for _, parent in { ServerScriptService, StarterPlayerScripts } do
	local old = parent:FindFirstChild(__SCRIPT__)
	if old then old:Destroy() end
end
local server = Instance.new("Script")
server.Name = __SCRIPT__
server.Source = __SERVER_SOURCE__
server.Parent = ServerScriptService
local client = Instance.new("LocalScript")
client.Name = __SCRIPT__
client.Source = __CLIENT_SOURCE__
client.Parent = StarterPlayerScripts

_G[__SCRIPT__] = _G[__SCRIPT__] or {}
local answers = _G[__SCRIPT__]
answers[__ID__] = nil
local request = HttpService:JSONDecode(__REQUEST__)
task.spawn(function()
	local ok, answer = pcall(StudioTestService.ExecuteMultiplayerTestAsync, StudioTestService, __CLIENTS__, { [__ARGS_KEY__] = request })
	if ok and type(answer) == "string" then
		answers[__ID__] = answer
	else
		local message = if ok then "the multiplayer test ended without a report" else "the multiplayer test failed: " .. tostring(answer)
		answers[__ID__] = HttpService:JSONEncode({ Ok = false, Cases = { { Suite = "(harness)", Case = "(run)", Side = "Server", Status = "not run", Fault = "roblox", Message = message } } })
	end
end)
return "STARTED"
