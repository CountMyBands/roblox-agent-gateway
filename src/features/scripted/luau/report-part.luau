-- One answer's worth of a report, from the byte __FROM__ on. A report that fits goes whole, as it is; a longer one as
-- "PART <the next part's first byte, 0 after the last> <the report's bytes>" and that part on the lines below, never
-- cut inside a character.
local function part(raw)
	local from = __FROM__
	if from == 1 and #raw <= __PART_BYTES__ then return raw end
	local to = math.min(from + __PART_BYTES__ - 1, #raw)
	while to < #raw and to > from and bit32.band(string.byte(raw, to + 1), 0xC0) == 0x80 do to -= 1 end
	return "PART " .. (if to < #raw then to + 1 else 0) .. " " .. #raw .. "\n" .. string.sub(raw, from, to)
end
