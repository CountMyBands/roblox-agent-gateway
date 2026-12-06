-- run_playtest's wire meter: one client's rows as JSON once its sampler (wire-sample) closed its last row (or after
-- WAIT_SECONDS with what it has), or NONE when no sampler ran here.
local meter = _G[__KEY__]
if type(meter) ~= "table" then return "NONE" end
local started = os.clock()
while (not meter.Closed) and os.clock() - started < __WAIT_SECONDS__ do task.wait(__POLL_SECONDS__) end
_G[__KEY__] = nil
return game:GetService("HttpService"):JSONEncode({ Client = meter.Client, Closed = meter.Closed, Rows = meter.Rows })
