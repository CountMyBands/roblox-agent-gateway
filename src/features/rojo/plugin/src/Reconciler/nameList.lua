-- A log line stays readable, whatever an update touches.
local MAX_NAMES = 100

-- Names for one log message: sorted, one a line, the rest counted.
local function nameList(names: { string }): string
	table.sort(names)
	local lines = table.move(names, 1, math.min(#names, MAX_NAMES), 1, {})
	if #names > MAX_NAMES then
		table.insert(lines, string.format("and %d more", #names - MAX_NAMES))
	end
	return "\n\t" .. table.concat(lines, "\n\t")
end

return nameList
