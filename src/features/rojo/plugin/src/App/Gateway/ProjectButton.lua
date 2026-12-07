--[[
	One project in the gateway panel, in stock Rojo's look (the owner, 2026-12-07: "i like
	the default rojo layout and look"): Rojo's own connected card (ConnectionDetails
	in StatusPages/Connected: a BorderedContainer 70 high, the name in bold Large,
	the address in Code under it), made a button with Rojo's hover fill.

	  the one this window syncs   its address ("localhost:34928") and Rojo's
	                              check on the right: the current one
	  connecting                  "Connecting…" (no spinner: nothing moves in the panel)
	  failed                      one plain line in Rojo's danger colour
	  free                        the machine that hosts it; a tap syncs it
	  held by another window      "In MacBook › Hollow copy"; a tap asks to move it
	  can't sync here             dim; a tap says why in one line

	props: project, line (the second line), lineIsCode, lineColor, current, dim,
	onClick, layoutOrder, transparency
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)
local Flipper = require(Packages.Flipper)

local Theme = require(Plugin.App.Theme)
local Assets = require(Plugin.Assets)
local bindingUtil = require(Plugin.App.bindingUtil)
local BorderedContainer = require(Plugin.App.Components.BorderedContainer)
local SlicedImage = require(Plugin.App.Components.SlicedImage)

local e = Roact.createElement

-- Rojo's ConnectionDetails card height and its text insets.
local CARD_HEIGHT = 70
local ICON = 24
local CHECK = 16

local SPRING_PROPS = {
	frequency = 5,
	dampingRatio = 1,
}

local ProjectButton = Roact.Component:extend("GatewayProjectButton")

function ProjectButton:init()
	self.motor = Flipper.SingleMotor.new(0)
	self.hover = bindingUtil.fromMotor(self.motor)
end

function ProjectButton:render()
	local props = self.props
	local project = props.project
	return Theme.with(function(theme)
		local fill = theme.Button.Bordered
		local right = nil
		if props.current then
			-- Rojo's check: this is the one syncing here (the header keeps Rojo's sync tick).
			right = e("ImageLabel", {
				Image = Assets.Images.Icons.Checkmark,
				ImageColor3 = theme.Header.VersionColor,
				ImageTransparency = props.transparency,
				Size = UDim2.new(0, CHECK, 0, CHECK),
				Position = UDim2.new(1, 0, 0.5, 0),
				AnchorPoint = Vector2.new(1, 0.5),
				BackgroundTransparency = 1,
			})
		end
		local room = if right then ICON + 12 else 0
		local nameColor = if props.dim then theme.SubTextColor else theme.ConnectionDetails.ProjectNameColor

		return e("ImageButton", {
			Size = UDim2.new(1, 0, 0, CARD_HEIGHT),
			LayoutOrder = props.layoutOrder,
			BackgroundTransparency = 1,
			AutoButtonColor = false,
			[Roact.Event.Activated] = function()
				if props.onClick then
					props.onClick(project)
				end
			end,
			[Roact.Event.MouseEnter] = function()
				self.motor:setGoal(Flipper.Spring.new(1, SPRING_PROPS))
			end,
			[Roact.Event.MouseLeave] = function()
				self.motor:setGoal(Flipper.Spring.new(0, SPRING_PROPS))
			end,
		}, {
			Card = e(BorderedContainer, {
				transparency = props.transparency,
				size = UDim2.new(1, 0, 1, 0),
			}, {
				TextContainer = e("Frame", {
					Size = UDim2.new(1, -room, 1, 0),
					BackgroundTransparency = 1,
				}, {
					ProjectName = e("TextLabel", {
						Text = project.name or project.id,
						FontFace = theme.Font.Bold,
						TextSize = theme.TextSize.Large,
						TextColor3 = nameColor,
						TextTransparency = props.transparency,
						TextXAlignment = Enum.TextXAlignment.Left,
						TextTruncate = Enum.TextTruncate.AtEnd,
						Size = UDim2.new(1, 0, 0, theme.TextSize.Large),
						LayoutOrder = 1,
						BackgroundTransparency = 1,
					}),
					Address = e("TextLabel", {
						Text = props.line or "",
						FontFace = if props.lineIsCode then theme.Font.Code else theme.Font.Main,
						TextSize = theme.TextSize.Medium,
						TextColor3 = props.lineColor
							or (if props.current then theme.ConnectionDetails.AddressColor else theme.SubTextColor),
						TextTransparency = props.transparency,
						TextXAlignment = Enum.TextXAlignment.Left,
						TextTruncate = Enum.TextTruncate.AtEnd,
						Size = UDim2.new(1, 0, 0, theme.TextSize.Medium),
						LayoutOrder = 2,
						BackgroundTransparency = 1,
					}),
					Layout = e("UIListLayout", {
						VerticalAlignment = Enum.VerticalAlignment.Center,
						FillDirection = Enum.FillDirection.Vertical,
						SortOrder = Enum.SortOrder.LayoutOrder,
						Padding = UDim.new(0, 6),
					}),
				}),
				Right = right,
				Padding = e("UIPadding", {
					PaddingLeft = UDim.new(0, 17),
					PaddingRight = UDim.new(0, 15),
				}),
			}),
			-- Rojo's hover: its buttons' action fill over the card.
			HoverOverlay = e(SlicedImage, {
				slice = Assets.Slices.RoundedBackground,
				color = fill.ActionFillColor,
				transparency = Roact.joinBindings({ hover = self.hover, transparency = props.transparency }):map(function(v)
					return bindingUtil.blendAlpha({ fill.ActionFillTransparency, 1 - v.hover, v.transparency })
				end),
				size = UDim2.new(1, 0, 1, 0),
				zIndex = 3,
			}),
		})
	end)
end

return ProjectButton
