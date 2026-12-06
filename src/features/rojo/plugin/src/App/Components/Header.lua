local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Theme = require(Plugin.App.Theme)
local Assets = require(Plugin.Assets)
local Config = require(Plugin.Config)
local Version = require(Plugin.Version)

local Tooltip = require(Plugin.App.Components.Tooltip)
local SlicedImage = require(script.Parent.SlicedImage)
local RagMark = require(script.Parent.RagMark)

local e = Roact.createElement

local function VersionIndicator(props)
	local updateMessage = Version.getUpdateMessage()

	return Theme.with(function(theme)
		return e("Frame", {
			LayoutOrder = props.layoutOrder,
			Size = UDim2.new(0, 0, 0, 25),
			BackgroundTransparency = 1,
			AutomaticSize = Enum.AutomaticSize.X,
		}, {
			Border = if updateMessage
				then e(SlicedImage, {
					slice = Assets.Slices.RoundedBorder,
					color = theme.Button.Bordered.Enabled.BorderColor,
					transparency = props.transparency,
					size = UDim2.fromScale(1, 1),
					zIndex = 0,
				}, {
					Indicator = e("ImageLabel", {
						Size = UDim2.new(0, 10, 0, 10),
						ScaleType = Enum.ScaleType.Fit,
						Image = Assets.Images.Circles[16],
						ImageColor3 = theme.Header.LogoColor,
						ImageTransparency = props.transparency,
						BackgroundTransparency = 1,
						Position = UDim2.new(1, 0, 0, 0),
						AnchorPoint = Vector2.new(0.5, 0.5),
					}),
				})
				else nil,

			Tip = if updateMessage
				then e(Tooltip.Trigger, {
					text = updateMessage,
					delay = 0.1,
				})
				else nil,

			VersionText = e("TextLabel", {
				Text = Version.display(Config.version),
				FontFace = theme.Font.Thin,
				TextSize = theme.TextSize.Body,
				TextColor3 = theme.SubTextColor,
				TextXAlignment = Enum.TextXAlignment.Left,
				TextTransparency = props.transparency,
				BackgroundTransparency = 1,

				Size = UDim2.new(0, 0, 1, 0),
				AutomaticSize = Enum.AutomaticSize.X,
			}, {
				Padding = e("UIPadding", {
					PaddingLeft = UDim.new(0, 2),
					PaddingRight = UDim.new(0, 6),
				}),
			}),
		})
	end)
end

-- The gateway's brand in Rojo's place (2026-12-06): RAG's hub mark,
-- "RAG + Rojo", then Rojo's version (props.compact: none), as Rojo's own header
-- lays out its logo.
local function Header(props)
	return Theme.with(function(theme)
		return e("Frame", {
			Size = UDim2.new(1, 0, 0, 32),
			LayoutOrder = props.layoutOrder,
			BackgroundTransparency = 1,
		}, {
			-- Drawn, not an image: an uploaded image fails in places whose owner may not use it.
			Logo = e(RagMark, {
				size = 24,
				transparency = props.transparency,
				layoutOrder = 1,
			}),

			Name = e("TextLabel", {
				Text = "RAG + Rojo",
				FontFace = theme.Font.Bold,
				TextSize = theme.TextSize.Large,
				TextColor3 = theme.TextColor,
				TextTransparency = props.transparency,
				TextXAlignment = Enum.TextXAlignment.Left,
				BackgroundTransparency = 1,

				Size = UDim2.new(0, 0, 1, 0),
				AutomaticSize = Enum.AutomaticSize.X,
				LayoutOrder = 2,
			}),

			-- Left out on a narrow panel, where it would run into the header's right side.
			VersionIndicator = if props.compact
				then nil
				else e(VersionIndicator, {
					transparency = props.transparency,
					layoutOrder = 3,
				}),

			Layout = e("UIListLayout", {
				VerticalAlignment = Enum.VerticalAlignment.Center,
				FillDirection = Enum.FillDirection.Horizontal,
				SortOrder = Enum.SortOrder.LayoutOrder,
				Padding = UDim.new(0, 8),
			}),
		})
	end)
end

return Header
