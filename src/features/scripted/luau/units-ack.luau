-- The gateway has read the unit run's answer under this id (units-poll.luau): its box goes. Answers ACKED, or GONE
-- when it had gone already (an ack sent twice).
local box = game:GetService(__BOX_SERVICE__):FindFirstChild(__BOX_PREFIX__ .. __ID__)
if not box then return "GONE" end
box:Destroy()
return "ACKED"
