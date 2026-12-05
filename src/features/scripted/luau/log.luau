-- One datamodel's LogService errors since a Unix time, newest kept.
local HttpService = game:GetService("HttpService")
local KINDS = { [Enum.MessageType.MessageError] = "E", [Enum.MessageType.MessageWarning] = "W", [Enum.MessageType.MessageInfo] = "I", [Enum.MessageType.MessageOutput] = "O" }
local WANTED = { E = true }
local out = {}
for _, entry in game:GetService("LogService"):GetLogHistory() do
	local kind = KINDS[entry.messageType] or "O"
	if entry.timestamp >= __SINCE__ and WANTED[kind] then
		table.insert(out, { t = entry.timestamp, k = kind, m = string.sub(entry.message, 1, __MAX_CHARS__) })
	end
end
while #out > __LIMIT__ do table.remove(out, 1) end
return HttpService:JSONEncode(out)
