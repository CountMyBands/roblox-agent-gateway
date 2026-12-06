--[[
	The toolbar's and notifications' icon. RAG's hub logo is an uploaded image
	(Assets.Images.GatewayButton), and Studio refuses an uploaded image in a
	place whose owner may not use it: in a group's game, Output fills with
	"Unable to load plugin icon ... User is not authorized to access Asset" and
	the button is blank. So RAG's logo is used only where it can load: a local
	file (PlaceId 0), or a place owned by whoever owns the image. Everywhere
	else Rojo's own public R mark, which loads in any place. The check asks
	the image's owner (MarketplaceService), never loads the image itself, and
	starts on Rojo's mark until it answers.
]]

local MarketplaceService = game:GetService("MarketplaceService")

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin

local Assets = require(Plugin.Assets)

local Icons = {
	-- RAG's logo can load in this place (set by check).
	rag = false,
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
		if usable and not Icons.rag then
			Icons.rag = true
			onChange(true)
		end
	end)
end

return Icons
