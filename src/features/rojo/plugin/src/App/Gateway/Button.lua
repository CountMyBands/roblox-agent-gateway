--[[
	A flat button for the gateway panel, shaped like Rojo's own (rounded,
	bordered) but smaller, with no motion. Kinds:
	  nil        grey border, Studio's button text (Details, Settings, Cancel)
	  "solid"    filled with the gateway's green: the one thing to do (Sync,
	             Try again)
	  "danger"   tinted like the dashboard's .btn.danger (Disconnect)
	`color` makes it the one amber "decide" button (Move here).
	props: text, onClick, kind?, color?, enabled?, tip?, height?, large?, pad? (the
	room beside the text, 28 by default), layoutOrder,
	position, anchorPoint, transparency
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Theme = require(Plugin.App.Theme)
local Tooltip = require(Plugin.App.Components.Tooltip)
local getTextBoundsAsync = require(Plugin.App.getTextBoundsAsync)
local style = require(script.Parent.style)

local e = Roact.createElement

return function(props)
	return Theme.with(function(theme)
		local enabled = props.enabled ~= false

		local textColor = theme.Button.Bordered.Enabled.TextColor
		local fill = theme.BackgroundColor
		local border = theme.BorderedContainer.BorderColor
		local font = theme.Font.Main
		if props.kind == "solid" then
			textColor = theme.Button.Solid.Enabled.TextColor
			fill = theme.BrandColor
			border = theme.BrandColor
			font = theme.Font.Bold
		elseif props.kind == "danger" then
			textColor = style.Critical
			fill = theme.BackgroundColor:Lerp(style.Critical, 0.14)
			border = theme.BorderedContainer.BorderColor:Lerp(style.Critical, 0.55)
		elseif props.color then
			textColor = props.color
			border = props.color
		end
		local transparency = props.transparency
		-- The card's buttons use Rojo's body size ("large"); a row's are smaller.
		local textSize = if props.large then theme.TextSize.Body else theme.TextSize.Small
		local size = getTextBoundsAsync(props.text, font, textSize, math.huge)
		if not enabled then
			textColor = theme.Button.Bordered.Disabled.TextColor
			fill = theme.BackgroundColor
			border = theme.BorderedContainer.BorderColor
		end

		return e("TextButton", {
			Text = props.text,
			FontFace = font,
			TextSize = textSize,
			TextColor3 = textColor,
			TextTransparency = transparency,
			AutoButtonColor = enabled,
			Active = enabled,
			BackgroundColor3 = fill,
			BackgroundTransparency = transparency,
			Size = UDim2.new(0, size.X + (props.pad or 28), 0, props.height or style.ButtonHeight),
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
				Color = border,
				Transparency = transparency,
			}),
			Tip = if props.tip then e(Tooltip.Trigger, { text = props.tip }) else nil,
		})
	end)
end
