-- Removes the gateway's multi-client scripts and the reports they left from the copy (Edit), so the place is as it was.
local removed = 0
for _, parent in { game:GetService("ServerScriptService"), game:GetService("StarterPlayer"):FindFirstChildOfClass("StarterPlayerScripts") } do
	local old = parent and parent:FindFirstChild(__SCRIPT__)
	if old then
		old:Destroy()
		removed += 1
	end
end
_G[__SCRIPT__] = nil
return "CLEAN " .. removed
