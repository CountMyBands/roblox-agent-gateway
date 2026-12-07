-- run_playtest's wire meter, in one client of a metered multi-client test (the gateway's own call, so with the plugin
-- capability Stats.Network's byte and packet counters need). Reads the client's totals every SAMPLE seconds and cuts them into
-- one row per phase (the Workspace attribute PHASE), with the BURST seconds after each bump of MOVED (and after the
-- start) counted apart from the steady rate. Stops when the test's server sets STATE to "done"; wire-read collects.
-- PHASE and MOVED also answer to their first names (OLD_PHASE, OLD_MOVED), so suites written before the rename still count.
local KEY = __KEY__
local okStats, stats = pcall(function() return game:GetService("Stats").Network.ServerStatsItem.Stats end)
if not okStats then return "ERROR Stats.Network is not readable here: " .. tostring(stats) end
local function read(name)
	local ok, value = pcall(function() return tonumber((stats[name]:GetValueString():match("[%d%.]+"))) end)
	return if ok and value then value else 0
end
local Players = game:GetService("Players")
local meter = { Rows = {}, Closed = false, Client = 0 }
_G[KEY] = meter
task.spawn(function()
	local player = Players.LocalPlayer
	meter.Client = (player and player:GetAttribute(__CLIENT_NUMBER_ATTRIBUTE__)) or 0
	local function attr(name, old) local v = workspace:GetAttribute(name) if v == nil then v = workspace:GetAttribute(old) end return v end
	local function phaseNow() return tostring(attr(__PHASE_ATTRIBUTE__, __OLD_PHASE_ATTRIBUTE__) or "Start") end
	local function fresh(phase, t) return { Phase = phase, T = t, Steady = { Rx = 0, Tx = 0, RxP = 0, TxP = 0, S = 0 }, Burst = { Rx = 0, Tx = 0, RxP = 0, TxP = 0, S = 0 }, Peak = 0, PeakAt = 0 } end
	local rx, tx, t = read("totalBytesReceived"), read("totalBytesSent"), os.clock()
	local rxp, txp = read("totalPacketsReceived"), read("totalPacketsSent")
	local markedAt, mark = t, attr(__MOVED_ATTRIBUTE__, __OLD_MOVED_ATTRIBUTE__)
	local row = fresh(phaseNow(), t)
	local function close(now)
		local st, bu = row.Steady, row.Burst
		table.insert(meter.Rows, {
			Phase = row.Phase, Seconds = now - row.T,
			SteadyRx = if st.S > 0 then st.Rx / 1024 / st.S else 0, SteadyTx = if st.S > 0 then st.Tx / 1024 / st.S else 0, SteadySeconds = st.S,
			BurstRx = bu.Rx / 1024, BurstTx = bu.Tx / 1024, BurstSeconds = bu.S,
			SteadyRxPackets = if st.S > 0 then st.RxP / st.S else 0, SteadyTxPackets = if st.S > 0 then st.TxP / st.S else 0,
			BurstRxPackets = if bu.S > 0 then bu.RxP / bu.S else 0, BurstTxPackets = if bu.S > 0 then bu.TxP / bu.S else 0,
			Peak = row.Peak, PeakAt = row.PeakAt,
		})
	end
	while (_G[KEY] == meter) and (workspace:GetAttribute(__STATE_ATTRIBUTE__) ~= "done") do
		task.wait(__SAMPLE_SECONDS__)
		local rx2, tx2, t2 = read("totalBytesReceived"), read("totalBytesSent"), os.clock()
		local rxp2, txp2 = read("totalPacketsReceived"), read("totalPacketsSent")
		local moved = attr(__MOVED_ATTRIBUTE__, __OLD_MOVED_ATTRIBUTE__)
		if moved ~= mark then mark, markedAt = moved, t2 end
		local into = if t2 - markedAt < __BURST_SECONDS__ then row.Burst else row.Steady
		into.Rx += rx2 - rx
		into.Tx += tx2 - tx
		into.RxP += rxp2 - rxp
		into.TxP += txp2 - txp
		into.S += t2 - t
		local rate = (rx2 - rx) / 1024 / math.max(t2 - t, 0.01)
		if rate > row.Peak then row.Peak, row.PeakAt = rate, t2 - row.T end
		rx, tx, t = rx2, tx2, t2
		rxp, txp = rxp2, txp2
		local phase = phaseNow()
		if phase ~= row.Phase then
			close(t2)
			row = fresh(phase, t2)
		end
	end
	close(os.clock())
	meter.Closed = true
end)
return "SAMPLING"
