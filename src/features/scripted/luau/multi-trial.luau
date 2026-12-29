-- The trial of a machine that did not get multi-client tests up, in the test server of an empty place (a Script the
-- gateway writes into the trial's copy, multi-start). Waits until every player has joined, or the join limit has passed,
-- and ends the test with how many had, which ExecuteMultiplayerTestAsync answers in the copy's Edit.
local StudioTestService = game:FindService("StudioTestService")
if not StudioTestService then return end
local gotArgs, testArgs = pcall(StudioTestService.GetTestArgs, StudioTestService)
if (not gotArgs) or (type(testArgs) ~= "table") or (type(testArgs[__ARGS_KEY__]) ~= "table") then return end
local request = testArgs[__ARGS_KEY__]
local Players = game:GetService("Players")

local deadline = os.clock() + request.JoinSeconds
while #Players:GetPlayers() < request.Clients and os.clock() < deadline do task.wait(__POLL_SECONDS__) end
StudioTestService:EndTest(game:GetService("HttpService"):JSONEncode({ Joined = #Players:GetPlayers(), Clients = request.Clients }))
