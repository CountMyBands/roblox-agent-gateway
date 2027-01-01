-- save_instances: one serialization per instance, laid end to end in `bytes`; `each` says what each one is and how long.
-- A round stops after MAX_FILES, MAX_BYTES or MAX_SECONDS, and each.next is where the next one starts.
local instances, names, shortNames = {}, {}, {}
local targets = {}
if SOURCE == "selected" then
	targets = game:GetService("Selection"):Get()
elseif SOURCE == "children" then
	local parent, problem = resolvePath(PATHS[1])
	if not parent then return "TRANSFER_ERROR: " .. problem end
	targets = parent:GetChildren()
else
	for i, rawPath in ipairs(PATHS) do
		local instance, problem = resolvePath(rawPath)
		targets[i] = instance or problem
	end
end
-- How many siblings share each name, and which of them each one is.
local twinsOf = {}
local function twins(instance)
	local parent = instance.Parent
	if not parent then return 1, 1 end
	local known = twinsOf[parent]
	if not known then
		known = { count = {}, place = {} }
		for _, child in ipairs(parent:GetChildren()) do
			known.count[child.Name] = (known.count[child.Name] or 0) + 1
			known.place[child] = known.count[child.Name]
		end
		twinsOf[parent] = known
	end
	return known.count[instance.Name] or 1, known.place[instance] or 1
end
local files, parts, size = {}, {}, 0
local started = os.clock()
local index = FIRST
while index <= #targets and #files < MAX_FILES and size < MAX_BYTES and (index == FIRST or os.clock() - started < MAX_SECONDS) do
	local instance = targets[index]
	local file = { index = index }
	if type(instance) == "string" then
		file.error = instance
	elseif instance == game or instance.Parent == game then
		file.path = instance:GetFullName()
		file.error = "a service or the DataModel cannot be saved; save its children (children_of)"
	else
		local count, place = twins(instance)
		file.path = instance:GetFullName() .. (count > 1 and ("[" .. place .. "]") or "")
		file.name = instance.Name
		file.class = instance.ClassName
		if count > 1 then file.sameName = count end
		file.instances = #instance:GetDescendants() + 1
		local okSer, data = pcall(function() return SerializationService:SerializeInstancesAsync({ instance }) end)
		if okSer then
			file.bytes = buffer.len(data)
			size += file.bytes
			table.insert(parts, data)
		else
			file.error = "SerializeInstancesAsync failed: " .. tostring(data)
		end
	end
	table.insert(files, file)
	index += 1
end
local each = { files = files, total = #targets, next = if index <= #targets then index else nil }
if size == 0 then return HttpService:JSONEncode({ status = "nothing", bytes = 0, each = each }) end
local bytes = buffer.create(size)
local at = 0
for _, data in ipairs(parts) do
	buffer.copy(bytes, at, data)
	at += buffer.len(data)
end
