--[[
	The toolbar's and notifications' icon. RAG's hub logo is an uploaded image
	(Assets.Images.GatewayButton, and GatewayButtonWarning), and Studio refuses
	an uploaded image in an experience that has no permission to use it: Output
	fills with "The experience doesn't have access permission to use asset id
	..." and "Unable to load plugin icon", and the button is blank. So the
	toolbar starts on Rojo's own public R, which loads anywhere, and switches
	to RAG's logo once it is known to load here:

	  check   a local file (PlaceId 0), or a place owned by whoever owns the
	          image: asked through MarketplaceService, nothing is loaded
	  probe   a place the gateway serves (one of its Rojo projects' places):
	          the images' owner shares them with those experiences in Creator
	          Hub (Permissions, Add experiences), so the logo is loaded once,
	          off screen, and used only if both images load

	Loading an image the experience may not use writes one error to Output,
	so nothing is loaded in any other place: someone else's game always gets
	Rojo's R, quietly.
]]

local ContentProvider = game:GetService("ContentProvider")
local MarketplaceService = game:GetService("MarketplaceService")

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin

local Assets = require(Plugin.Assets)

local Icons = {
	-- RAG's logo loads in this place (set by check or probe).
	rag = false,
	-- probe ran (it loads at most once per session).
	probed = false,
}

function Icons.normal(): string
	return if Icons.rag then Assets.Images.GatewayButton else Assets.Images.PluginButton
end

function Icons.warning(): string
	return if Icons.rag then Assets.Images.GatewayButtonWarning else Assets.Images.PluginButtonWarning
end

-- The id inside an "rbxassetid://123" string.
local function idOf(content: string): number?
	return tonumber(string.match(content, "%d+$"))
end

local function use(onChange)
	if not Icons.rag then
		Icons.rag = true
		onChange(true)
	end
end

--[[
	Whether this place may use the image: a local file, or the same owner (a
	user's place and the user's image, or a group's place and the group's).
]]
function Icons.placeMayUse(info, placeId: number, creatorType, creatorId: number): boolean
	if placeId == 0 then
		return true
	end
	local creator = if type(info) == "table" then info.Creator else nil
	if type(creator) ~= "table" then
		return false
	end
	local kind = if creatorType == Enum.CreatorType.Group then "Group" else "User"
	return creator.CreatorType == kind and creator.CreatorTargetId == creatorId
end

-- Decides once, then calls onChange(true) if RAG's logo can be used here.
function Icons.check(onChange)
	task.spawn(function()
		local usable = game.PlaceId == 0
		if not usable then
			local ok, info = pcall(function()
				return MarketplaceService:GetProductInfo(idOf(Assets.Images.GatewayButton), Enum.InfoType.Asset)
			end)
			usable = ok and Icons.placeMayUse(info, game.PlaceId, game.CreatorType, game.CreatorId)
		end
		if usable then
			use(onChange)
		end
	end)
end

--[[
	Whether this place is one the gateway serves: a project in its list names
	it (placeMatches, or the place id among placeIds). Only such a place is
	probed.
]]
function Icons.served(projects, placeId: number): boolean
	if placeId == 0 or type(projects) ~= "table" then
		return false
	end
	for _, project in projects do
		if type(project) == "table" then
			if project.placeMatches == true then
				return true
			end
			if type(project.placeIds) == "table" and table.find(project.placeIds, placeId) then
				return true
			end
		end
	end
	return false
end

-- Whether one image loads here, from an off-screen ImageLabel (a bare id string can fail uncached).
local function loads(content: string): boolean
	local image = Instance.new("ImageLabel")
	image.Image = content
	local status = nil
	local ok = pcall(function()
		ContentProvider:PreloadAsync({ image }, function(_, fetched)
			status = fetched
		end)
	end)
	image:Destroy()
	return ok and status == Enum.AssetFetchStatus.Success
end

--[[
	In a place the gateway serves, loads RAG's two images once, off screen,
	and calls onChange(true) if both load. The warning image is tried only
	after the normal one loads, so a place without permission logs one error,
	not two.
]]
function Icons.probe(projects, onChange)
	if Icons.rag or Icons.probed or not Icons.served(projects, game.PlaceId) then
		return
	end
	Icons.probed = true
	task.spawn(function()
		if loads(Assets.Images.GatewayButton) and loads(Assets.Images.GatewayButtonWarning) then
			use(onChange)
		end
	end)
end

return Icons
