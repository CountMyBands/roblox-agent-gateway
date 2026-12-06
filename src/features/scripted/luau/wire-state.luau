-- run_playtest's wire meter, in a metered test's server: sets the gateway's state attribute (SET), or waits up to
-- WAIT_SECONDS for it to read WANT; answers the attribute's value either way ("" when unset).
local SET = __SET__
if SET ~= nil then workspace:SetAttribute(__STATE_ATTRIBUTE__, SET) end
local WANT = __WANT__
local started = os.clock()
while (WANT ~= nil) and (workspace:GetAttribute(__STATE_ATTRIBUTE__) ~= WANT) and os.clock() - started < __WAIT_SECONDS__ do task.wait(__POLL_SECONDS__) end
return tostring(workspace:GetAttribute(__STATE_ATTRIBUTE__) or "")
