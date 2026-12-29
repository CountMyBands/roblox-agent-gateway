-- A script's source hash, as the gateway computes it from the project's files (layers.js sourceHash): SHA-256 with \n
-- line endings, its first 8 bytes in hex.
local EncodingService = game:GetService("EncodingService")
local function sourceHash(source)
	if string.find(source, "\r\n", 1, true) then source = string.gsub(source, "\r\n", "\n") end
	return string.format("%02x%02x%02x%02x%02x%02x%02x%02x", string.byte(EncodingService:ComputeStringHash(source, Enum.HashAlgorithm.Sha256), 1, 8))
end
