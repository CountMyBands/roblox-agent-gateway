--[[gateway:inline-copy-begin]]
local KEY = __KEY__
local PATHS = __PATHS__
local CHUNK = __CHUNK__
local REQUIRE_CLASS = __REQUIRE_CLASS__
local SOURCE = __SOURCE__
local FIRST = __FIRST__
local MAX_FILES = __MAX_FILES__
local MAX_BYTES = __MAX_BYTES__
local MAX_SECONDS = __MAX_SECONDS__
--@include helpers
--@include base64
--@include collect
local encoded = b64encode(buffer.tostring(bytes))
local folder = stash(KEY, true)
folder:ClearAllChildren()
local chunks = 0
for i = 1, #encoded, CHUNK do
	chunks += 1
	local value = Instance.new("StringValue")
	value.Name = tostring(chunks)
	value.Value = encoded:sub(i, i + CHUNK - 1)
	value.Parent = folder
end
return HttpService:JSONEncode({ status = "staged", key = KEY, bytes = buffer.len(bytes), encodedLength = #encoded, chunks = chunks, count = #instances, instances = names, shortNames = shortNames, each = each })
