--[[
	A small flat button for the gateway panel: grey border, text in Studio's
	button colour; `color` makes it the one amber "decide" button. No motion.
	props: text, onClick, layoutOrder, position, anchorPoint, color?, enabled?, transparency
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Theme = require(Plugin.App.Theme)
local getTextBoundsAsync = require(Plugin.App.getTextBoundsAsync)
local style = require(script.Parent.style)

local e = Roact.createElement

return function(props)
	return Theme.with(function(theme)
		local enabled = props.enabled ~= false
		local size = getTextBoundsAsync(props.text, theme.Font.Main, theme.TextSize.Small, math.huge)
		local accent = props.color
		local textColor = if accent then accent else theme.Button.Bordered.Enabled.TextColor
		if not enabled then
			textColor = theme.Button.Bordered.Disabled.TextColor
		end

		return e("TextButton", {
			Text = props.text,
			FontFace = theme.Font.Main,
			TextSize = theme.TextSize.Small,
			TextColor3 = textColor,
			TextTransparency = props.transparency,
			AutoButtonColor = enabled,
			Active = enabled,
			BackgroundColor3 = theme.BackgroundColor,
			BackgroundTransparency = props.transparency,
			Size = UDim2.new(0, size.X + 22, 0, style.ButtonHeight),
			Position = props.position,
			AnchorPoint = props.anchorPoint,
			LayoutOrder = props.layoutOrder,
			[Roact.Event.Activated] = function()
				if enabled and props.onClick then
					props.onClick()
				end
			end,
		}, {
			Corner = e("UICorner", { CornerRadius = UDim.new(0, style.Corner) }),
			Stroke = e("UIStroke", {
				ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
				Color = if accent and enabled then accent else theme.BorderedContainer.BorderColor,
				Transparency = props.transparency,
			}),
		})
	end)
end
