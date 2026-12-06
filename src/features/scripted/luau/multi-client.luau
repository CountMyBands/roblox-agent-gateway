-- run_playtest's multi-client session, on each client (a LocalScript the gateway writes into the copy): keeps this
-- client's console errors and hands them to the gateway's script in the test server when it asks. Idle in any other
-- Play: with no such script there, it stops listening.
local LogService = game:GetService("LogService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local errors = {}
local connection = LogService.MessageOut:Connect(function(message, kind)
	if kind == Enum.MessageType.MessageError and #errors < __LIMIT__ then table.insert(errors, string.sub(message, 1, __MAX_CHARS__)) end
end)

local logs = ReplicatedStorage:WaitForChild(__SCRIPT__, __BOOT_SECONDS__)
if not logs then
	connection:Disconnect()
	return
end
logs.OnClientInvoke = function()
	return errors
end
