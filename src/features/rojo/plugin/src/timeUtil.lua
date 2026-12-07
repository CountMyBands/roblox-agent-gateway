local timeUtil = {}

timeUtil.AGE_UNITS = table.freeze({
	{ 31556909, "year" },
	{ 2629743, "month" },
	{ 604800, "week" },
	{ 86400, "day" },
	{ 3600, "hour" },
	{ 60, "minute" },
})

function timeUtil.elapsedToText(elapsed: number): string
	if elapsed < 3 then
		return "just now"
	end

	local ageText = string.format("%d seconds ago", elapsed)

	for _, UnitData in timeUtil.AGE_UNITS do
		local UnitSeconds, UnitName = UnitData[1], UnitData[2]
		if elapsed > UnitSeconds then
			local c = math.floor(elapsed / UnitSeconds)
			ageText = string.format("%d %s%s ago", c, UnitName, c > 1 and "s" or "")
			break
		end
	end

	return ageText
end

-- The short form for a narrow panel (the header at Studio's 281 px default
-- dock): "42s ago", "3m ago", "2h ago", "5d ago", "3w ago", "2mo ago", "1y ago".
timeUtil.SHORT_UNITS = table.freeze({
	year = "y",
	month = "mo",
	week = "w",
	day = "d",
	hour = "h",
	minute = "m",
})

function timeUtil.elapsedToShortText(elapsed: number): string
	if elapsed < 3 then
		return "just now"
	end
	for _, UnitData in timeUtil.AGE_UNITS do
		local UnitSeconds, UnitName = UnitData[1], UnitData[2]
		if elapsed > UnitSeconds then
			return string.format("%d%s ago", math.floor(elapsed / UnitSeconds), timeUtil.SHORT_UNITS[UnitName])
		end
	end
	return string.format("%ds ago", elapsed)
end

return timeUtil
