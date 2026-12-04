local ENC, DEC = {}, {}
do
	local alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	for i = 1, 64 do
		local ch = alphabet:sub(i, i)
		ENC[i - 1] = ch
		DEC[ch:byte()] = i - 1
	end
end
local function b64encode(data)
	local n = #data
	local out = table.create(math.ceil(n / 3))
	for i = 1, n - 2, 3 do
		local a, b, c = string.byte(data, i, i + 2)
		local v = a * 65536 + b * 256 + c
		out[#out + 1] = ENC[bit32.rshift(v, 18)] .. ENC[bit32.band(bit32.rshift(v, 12), 63)] .. ENC[bit32.band(bit32.rshift(v, 6), 63)] .. ENC[bit32.band(v, 63)]
	end
	local rem = n % 3
	if rem == 1 then
		local v = string.byte(data, n) * 65536
		out[#out + 1] = ENC[bit32.rshift(v, 18)] .. ENC[bit32.band(bit32.rshift(v, 12), 63)] .. "=="
	elseif rem == 2 then
		local a, b = string.byte(data, n - 1, n)
		local v = a * 65536 + b * 256
		out[#out + 1] = ENC[bit32.rshift(v, 18)] .. ENC[bit32.band(bit32.rshift(v, 12), 63)] .. ENC[bit32.band(bit32.rshift(v, 6), 63)] .. "="
	end
	return table.concat(out)
end
local function b64decode(text)
	local out = table.create(math.ceil(#text / 4))
	for i = 1, #text, 4 do
		local a, b, c, d = string.byte(text, i, i + 3)
		local va, vb, vc, vd = DEC[a], DEC[b], DEC[c], DEC[d]
		if not va or not vb then error("invalid base64 at offset " .. i) end
		local v = va * 262144 + vb * 4096 + (vc or 0) * 64 + (vd or 0)
		if vd then
			out[#out + 1] = string.char(bit32.rshift(v, 16), bit32.band(bit32.rshift(v, 8), 255), bit32.band(v, 255))
		elseif vc then
			out[#out + 1] = string.char(bit32.rshift(v, 16), bit32.band(bit32.rshift(v, 8), 255))
		else
			out[#out + 1] = string.char(bit32.rshift(v, 16))
		end
	end
	return table.concat(out)
end
local function stash(key, create)
	local ServerStorage = game:GetService("ServerStorage")
	local name = "__StudioGatewayTransfer_" .. key
	local folder = ServerStorage:FindFirstChild(name)
	if not folder and create then
		folder = Instance.new("Folder")
		folder.Name = name
		folder.Archivable = false
		folder.Parent = ServerStorage
	end
	return folder
end
