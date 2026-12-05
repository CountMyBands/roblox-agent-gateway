--[[
	The one red thing in the panel: a Rojo-red outlined pill with the R mark,
	on the row this window syncs ("Syncing", or "Agent syncing" when an agent
	connected it). Never shown for a sync in another window.
	props: text, position, anchorPoint, transparency
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Theme = require(Plugin.App.Theme)
local getTextBoundsAsync = require(Plugin.App.getTextBoundsAsync)
local style = require(script.Parent.style)

local e = Roact.createElement

local MARK = 14
local HEIGHT = 22

return function(props)
	return Theme.with(function(theme)
		local text = getTextBoundsAsync(props.text, theme.Font.Main, theme.TextSize.Small, math.huge)
		return e("Frame", {
			Size = UDim2.new(0, text.X + MARK + 22, 0, HEIGHT),
			Position = props.position,
			AnchorPoint = props.anchorPoint,
			BackgroundTransparency = 1,
		}, {
			Corner = e("UICorner", { CornerRadius = UDim.new(1, 0) }),
			Stroke = e("UIStroke", {
				ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
				Color = theme.BrandColor,
				Transparency = props.transparency,
			}),
			Mark = e("ImageLabel", {
				Image = style.RojoMark,
				ImageColor3 = theme.BrandColor,
				ImageTransparency = props.transparency,
				Size = UDim2.new(0, MARK, 0, MARK),
				Position = UDim2.new(0, 7, 0.5, 0),
				AnchorPoint = Vector2.new(0, 0.5),
				BackgroundTransparency = 1,
			}),
			Text = e("TextLabel", {
				Text = props.text,
				FontFace = theme.Font.Main,
				TextSize = theme.TextSize.Small,
				TextColor3 = theme.TextColor,
				TextTransparency = props.transparency,
				Size = UDim2.new(1, -(MARK + 12), 1, 0),
				Position = UDim2.new(0, MARK + 10, 0, 0),
				TextXAlignment = Enum.TextXAlignment.Left,
				BackgroundTransparency = 1,
			}),
		})
	end)
end
