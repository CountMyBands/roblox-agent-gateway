--[[
	The toolbar's and notifications' icon: RAG's hub logo
	(Assets.Images.GatewayButton, and GatewayButtonWarning while a sync has
	problems). Both images are open use, so they load in any place. Each is
	still loaded once, off screen, at start: one that fails (Studio refuses
	an image the experience may not use) is swapped for Rojo's own public R
	(PluginButton, PluginButtonWarning), so the button is never blank.
]]

local ContentProvider = game:GetService("ContentProvider")

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin

local Assets = require(Plugin.Assets)

local Icons = {
	-- RAG's image loads here (until check finds it does not).
	normalLoads = true,
	warningLoads = true,
}

function Icons.normal(): string
	return if Icons.normalLoads then Assets.Images.GatewayButton else Assets.Images.PluginButton
end

function Icons.warning(): string
	return if Icons.warningLoads then Assets.Images.GatewayButtonWarning else Assets.Images.PluginButtonWarning
end

-- Whether an icon is a warning one, RAG's or Rojo's.
function Icons.isWarning(content: string?): boolean
	return content == Assets.Images.GatewayButtonWarning or content == Assets.Images.PluginButtonWarning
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

-- Loads both images once; calls onChange() if either has to fall back to Rojo's R.
function Icons.check(onChange)
	task.spawn(function()
		local normal = loads(Assets.Images.GatewayButton)
		local warning = loads(Assets.Images.GatewayButtonWarning)
		if normal ~= Icons.normalLoads or warning ~= Icons.warningLoads then
			Icons.normalLoads = normal
			Icons.warningLoads = warning
			onChange()
		end
	end)
end

return Icons
