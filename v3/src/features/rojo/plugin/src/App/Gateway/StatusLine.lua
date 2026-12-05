--[[
	The panel's bottom line: the gateway's status. Grey dot and this window's
	name as the gateway sees it ("Windows PC › Hollow Game"); when the gateway
	can't be reached, an orange dot, one line and Retry. A gear opens Rojo's
	settings. When the gateway installed a newer plugin on this machine and
	this window still runs the old one, the line says "Restart Studio to
	finish the update" instead of the name (grey: nothing breaks meanwhile).
	props: online, window, restart, transparency, onRetry, onSettings
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Assets = require(Plugin.Assets)
local Theme = require(Plugin.App.Theme)
local Tooltip = require(Plugin.App.Components.Tooltip)
local style = require(script.Parent.style)

local e = Roact.createElement

local DOT = 6

return function(props)
	return Theme.with(function(theme)
		local offline = props.online == false
		local window = props.window
		local text
		if offline then
			text = "Can't reach the gateway"
		elseif props.restart then
			text = props.restart
		elseif window then
			text = `{window.machineLabel or window.machine} › {window.name or window.studioId}`
		elseif props.online == nil then
			text = ""
		else
			text = "The gateway can't tell which window this is"
		end

		return e("Frame", {
			Size = UDim2.new(1, 0, 0, style.FooterHeight),
			Position = UDim2.new(0, 0, 1, 0),
			AnchorPoint = Vector2.new(0, 1),
			BackgroundTransparency = 1,
		}, {
			Line = e("Frame", {
				Size = UDim2.new(1, 0, 0, 1),
				BackgroundColor3 = theme.BorderedContainer.BorderColor,
				BackgroundTransparency = props.transparency,
				BorderSizePixel = 0,
			}),
			Dot = e("Frame", {
				Size = UDim2.new(0, DOT, 0, DOT),
				Position = UDim2.new(0, 0, 0.5, 0),
				AnchorPoint = Vector2.new(0, 0.5),
				BackgroundColor3 = if offline then style.Offline else theme.SubTextColor,
				BackgroundTransparency = props.transparency,
				BorderSizePixel = 0,
			}, {
				Corner = e("UICorner", { CornerRadius = UDim.new(1, 0) }),
			}),
			Text = e("TextLabel", {
				Text = text,
				FontFace = theme.Font.Main,
				TextSize = theme.TextSize.Small,
				TextColor3 = theme.SubTextColor,
				TextTransparency = props.transparency,
				TextXAlignment = Enum.TextXAlignment.Left,
				TextTruncate = Enum.TextTruncate.AtEnd,
				Size = UDim2.new(1, -(DOT + 80), 1, 0),
				Position = UDim2.new(0, DOT + 8, 0, 0),
				BackgroundTransparency = 1,
			}),
			Retry = if offline
				then e("TextButton", {
					Text = "Retry",
					FontFace = theme.Font.Bold,
					TextSize = theme.TextSize.Small,
					TextColor3 = theme.TextColor,
					TextTransparency = props.transparency,
					BackgroundTransparency = 1,
					Size = UDim2.new(0, 40, 1, 0),
					Position = UDim2.new(1, -28, 0, 0),
					AnchorPoint = Vector2.new(1, 0),
					[Roact.Event.Activated] = props.onRetry,
				})
				else nil,
			Settings = e("ImageButton", {
				Image = Assets.Images.Icons.Debug,
				ImageColor3 = theme.SubTextColor,
				ImageTransparency = props.transparency,
				BackgroundTransparency = 1,
				Size = UDim2.new(0, 16, 0, 16),
				Position = UDim2.new(1, 0, 0.5, 0),
				AnchorPoint = Vector2.new(1, 0.5),
				[Roact.Event.Activated] = props.onSettings,
			}, {
				Tip = e(Tooltip.Trigger, { text = "Rojo settings" }),
			}),
		})
	end)
end
