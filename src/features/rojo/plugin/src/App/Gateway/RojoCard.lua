--[[
	One card in the gateway panel, in stock Rojo's look (the owner, 2026-12-07: "i like
	the default rojo layout and look"): Rojo's own connected card (ConnectionDetails
	in StatusPages/Connected: a BorderedContainer 70 high, the name in bold Large,
	the address in Code under it), with its buttons inside it (the owner: "make this
	clearer that its a button that you can connect to, maybe a connect button
	inside?"). The card itself is not a button: only its buttons are.

	  buttons    Rojo's TextButtons on the card's right; on a narrow dock (or when
	             the text needs the room) they go in a row under the text, still
	             inside the card, never cut off
	  line       the second line: the address in Code, or plain words; wrap = true
	             lets it take more lines (a banner's instructions)

	  icons      titleIcon and lineIcon (Assets.Images.Facts): the dashboard's icon for
	             what the title or line names (a game, window, machine, address),
	             in the line's grey on the left, as the dashboard's panel facts

	props: title, titleIcon, line, lineIcon, lineIsCode, lineColor, wrap, dim, tip,
	buttons ({ key, text, style, onClick, tip }), width (the card's width in px, 0
	while unknown), layoutOrder, transparency
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Theme = require(Plugin.App.Theme)
local getTextBoundsAsync = require(Plugin.App.getTextBoundsAsync)
local Tooltip = require(Plugin.App.Components.Tooltip)
local TextButton = require(Plugin.App.Components.TextButton)
local BorderedContainer = require(Plugin.App.Components.BorderedContainer)

local e = Roact.createElement

-- Rojo's ConnectionDetails card: 70 high, text inset 17 on the left and 15 on the right.
local CARD_HEIGHT = 70
local INSET_LEFT = 17
local INSET_RIGHT = 15
local GAP = 10
local BUTTON_HEIGHT = 34
-- The name keeps at least this much room beside the buttons, or they go under it.
local MIN_TEXT = 140
-- A fact's icon: the title's and the line's, a little under their text size, then a gap.
local TITLE_ICON = 16
local LINE_ICON = 14
local ICON_GAP = 6

-- A text label with its icon on the left (none: the label alone). The icon sits on the text's first line.
local function withIcon(icon, size, lineSize, height, order, color, transparency, label)
	if not icon then
		return label
	end
	return e("Frame", {
		Size = UDim2.new(1, 0, 0, height),
		LayoutOrder = order,
		BackgroundTransparency = 1,
	}, {
		Icon = e("ImageLabel", {
			Image = icon,
			ImageColor3 = color,
			ImageTransparency = transparency,
			Size = UDim2.fromOffset(size, size),
			Position = UDim2.fromOffset(0, math.floor((lineSize - size) / 2)),
			BackgroundTransparency = 1,
		}),
		Label = label,
	})
end

local function RojoCard(props)
	return Theme.with(function(theme)
		local buttons = props.buttons or {}

		-- Rojo's TextButton is as wide as its text (Large) plus a Body of padding each side.
		local buttonsWidth = 0
		for i, button in buttons do
			local bounds = getTextBoundsAsync(button.text, theme.Font.Main, theme.TextSize.Large, math.huge)
			buttonsWidth += theme.TextSize.Body * 2 + bounds.X + (if i > 1 then GAP else 0)
		end

		local width = props.width or 0
		local inner = width - 2 - INSET_LEFT - INSET_RIGHT
		local below = #buttons > 0 and (props.wrap or (width > 0 and inner - buttonsWidth - GAP < MIN_TEXT))
		local textWidth = if below or #buttons == 0 then inner else inner - buttonsWidth - GAP

		local lineIconWidth = if props.lineIcon then LINE_ICON + ICON_GAP else 0
		local titleIconWidth = if props.titleIcon then TITLE_ICON + ICON_GAP else 0
		local lineHeight = theme.TextSize.Medium
		if props.wrap and props.line and width > 0 then
			lineHeight = math.max(
				lineHeight,
				getTextBoundsAsync(props.line, theme.Font.Main, theme.TextSize.Medium, math.max(1, textWidth - lineIconWidth)).Y
			)
		end
		local hasLine = props.line ~= nil and props.line ~= ""
		local textHeight = theme.TextSize.Large + (if hasLine then 6 + lineHeight else 0)
		local top = math.max(math.floor((CARD_HEIGHT - theme.TextSize.Large - 6 - theme.TextSize.Medium) / 2), 12)
		local height = math.max(CARD_HEIGHT, top * 2 + textHeight)
		if below then
			height = top + textHeight + GAP + BUTTON_HEIGHT + 12
		end

		local row = {
			Layout = e("UIListLayout", {
				FillDirection = Enum.FillDirection.Horizontal,
				HorizontalAlignment = Enum.HorizontalAlignment.Right,
				VerticalAlignment = Enum.VerticalAlignment.Center,
				SortOrder = Enum.SortOrder.LayoutOrder,
				Padding = UDim.new(0, GAP),
			}),
		}
		for i, button in buttons do
			-- No enabled prop: Rojo's TextButton reads it the other way round (true draws it greyed), and its own pages leave it out.
			row[button.key] = e(TextButton, {
				text = button.text,
				style = button.style,
				transparency = props.transparency,
				layoutOrder = i,
				onClick = button.onClick,
			}, {
				Tip = if button.tip then e(Tooltip.Trigger, { text = button.tip }) else nil,
			})
		end

		local nameColor = if props.dim then theme.SubTextColor else theme.ConnectionDetails.ProjectNameColor
		local textSize = if below
			then UDim2.new(1, 0, 0, textHeight)
			else UDim2.new(1, -(if #buttons > 0 then buttonsWidth + GAP else 0), 1, 0)
		local textPosition = if below then UDim2.new(0, 0, 0, top - 1) else UDim2.new(0, 0, 0, 0)
		return e(BorderedContainer, {
			transparency = props.transparency,
			size = UDim2.new(1, 0, 0, height),
			layoutOrder = props.layoutOrder,
		}, {
			-- The whole text in a tooltip, over the text but outside its list layout (a Trigger fills its parent).
			TipArea = if props.tip
				then e("Frame", { Size = textSize, Position = textPosition, BackgroundTransparency = 1 }, {
					Tip = e(Tooltip.Trigger, { text = props.tip }),
				})
				else nil,
			TextContainer = e("Frame", {
				Size = textSize,
				Position = textPosition,
				BackgroundTransparency = 1,
			}, {
				ProjectName = withIcon(
					props.titleIcon,
					TITLE_ICON,
					theme.TextSize.Large,
					theme.TextSize.Large,
					1,
					theme.SubTextColor,
					props.transparency,
					e("TextLabel", {
						Text = props.title or "",
						FontFace = theme.Font.Bold,
						TextSize = theme.TextSize.Large,
						TextColor3 = nameColor,
						TextTransparency = props.transparency,
						TextXAlignment = Enum.TextXAlignment.Left,
						TextTruncate = Enum.TextTruncate.AtEnd,
						Size = UDim2.new(1, -titleIconWidth, 0, theme.TextSize.Large),
						Position = UDim2.fromOffset(titleIconWidth, 0),
						LayoutOrder = 1,
						BackgroundTransparency = 1,
					})
				),
				Address = if hasLine
					then withIcon(
						props.lineIcon,
						LINE_ICON,
						theme.TextSize.Medium,
						lineHeight,
						2,
						theme.SubTextColor,
						props.transparency,
						e("TextLabel", {
							Text = props.line,
							FontFace = if props.lineIsCode then theme.Font.Code else theme.Font.Main,
							TextSize = theme.TextSize.Medium,
							TextColor3 = props.lineColor
								or (if props.lineIsCode then theme.ConnectionDetails.AddressColor else theme.SubTextColor),
							TextTransparency = props.transparency,
							TextXAlignment = Enum.TextXAlignment.Left,
							TextYAlignment = Enum.TextYAlignment.Top,
							TextWrapped = props.wrap == true,
							TextTruncate = if props.wrap then Enum.TextTruncate.None else Enum.TextTruncate.AtEnd,
							Size = UDim2.new(1, -lineIconWidth, 0, lineHeight),
							Position = UDim2.fromOffset(lineIconWidth, 0),
							LayoutOrder = 2,
							BackgroundTransparency = 1,
						})
					)
					else nil,
				Layout = e("UIListLayout", {
					VerticalAlignment = if below then Enum.VerticalAlignment.Top else Enum.VerticalAlignment.Center,
					FillDirection = Enum.FillDirection.Vertical,
					SortOrder = Enum.SortOrder.LayoutOrder,
					Padding = UDim.new(0, 6),
				}),
			}),
			Buttons = if #buttons > 0
				then e("Frame", {
					Size = if below
						then UDim2.new(1, 0, 0, BUTTON_HEIGHT)
						else UDim2.new(0, buttonsWidth, 0, BUTTON_HEIGHT),
					Position = if below then UDim2.new(0, 0, 1, -12 - BUTTON_HEIGHT + 1) else UDim2.new(1, 0, 0.5, 0),
					AnchorPoint = if below then Vector2.new(0, 0) else Vector2.new(1, 0.5),
					BackgroundTransparency = 1,
					ZIndex = 3,
				}, row)
				else nil,
			Padding = e("UIPadding", {
				PaddingLeft = UDim.new(0, INSET_LEFT),
				PaddingRight = UDim.new(0, INSET_RIGHT),
			}),
		})
	end)
end

return RojoCard
