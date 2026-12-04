-- READY once the harness folder exists, the test player is marked ready and
-- its character has spawned; otherwise WAITING with what is missing.
local Folder = game:GetService(__PROTOCOL_SERVICE__)
local Players = game:GetService("Players")
local deadline = os.clock() + __WAIT_SECONDS__
while os.clock() < deadline do
	local folder = Folder:FindFirstChild(__PROTOCOL_FOLDER__)
	local player = Players:GetPlayers()[1]
	local character = player and player.Character
	if folder and player and player:GetAttribute(__READY_ATTRIBUTE__) and character and character.PrimaryPart then return "READY" end
	task.wait(__POLL_SECONDS__)
end
local player = Players:GetPlayers()[1]
return "WAITING folder=" .. tostring(Folder:FindFirstChild(__PROTOCOL_FOLDER__) ~= nil) .. " player=" .. tostring(player ~= nil) .. " ready=" .. tostring(player and player:GetAttribute(__READY_ATTRIBUTE__)) .. " character=" .. tostring(player and player.Character ~= nil)
