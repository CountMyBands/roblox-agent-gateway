-- The unit run started under this id (units.luau): its report once done, "UNITS_ERROR <message>" when the run threw,
-- "UNITS_NOT_STARTED" when no run has this id (its start never arrived: safe to send it again), or "UNITS_PENDING"
-- after waiting __WAIT_SECONDS__ s. Reading changes nothing: the box stays until the gateway says it has the answer
-- (units-ack.luau) or the copy closes, so a poll whose answer was lost reads the same report again.
local box = game:GetService(__BOX_SERVICE__):FindFirstChild(__BOX_PREFIX__ .. __ID__)
if not box then return "UNITS_NOT_STARTED" end
local deadline = os.clock() + __WAIT_SECONDS__
while box:GetAttribute("State") == "RUNNING" and os.clock() < deadline do
	task.wait(__POLL_SECONDS__)
end
local state = box:GetAttribute("State")
if state == "RUNNING" then return "UNITS_PENDING" end
local value = box.Value
if state == "ERROR" then return "UNITS_ERROR " .. value end
return value
