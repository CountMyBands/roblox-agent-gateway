--[[
	The project this window syncs, pinned in one card at the top of the panel
	(Gemini's layout). A person's sync: the project's name, a quiet "This
	window" on the right, "Served from <machine>". An agent's: the title reads
	"Agent syncing <project>" (words only, no icon). Under a thin line:
	Disconnect, and a quiet "Details · 2m ›" that opens Rojo's own
	patch/diff/error pages (amber only when Rojo could not apply something).
	The red Syncing pill is in the panel's header, not here.

	props: project (from the gateway's list), agent, note, changes ({ago,
	warning}), faded, transparency, and the callbacks onDisconnect, onDetails.
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Theme = require(Plugin.App.Theme)
local Tooltip = require(Plugin.App.Components.Tooltip)
local Button = require(script.Parent.Button)
local style = require(script.Parent.style)

local e = Roact.createElement

local THIS_WINDOW = 90

return function(props)
	local project = props.project
	local transparency = if props.faded
		then props.transparency:map(function(t)
			return t + (1 - t) * style.FadeWhileConfirming
		end)
		else props.transparency

	return Theme.with(function(theme)
		local name = project.name or project.id
		local host = project.hostLabel or project.machine or ""
		local served = `Served from {host}`
		if project.state and project.state ~= "running" then
			served ..= ` · {project.state}`
		end
		local changes = props.changes or {}
		local details = if changes.ago then `Details · {changes.ago} ›` else "Details ›"

		local children = {
			Layout = e("UIListLayout", {
				FillDirection = Enum.FillDirection.Vertical,
				SortOrder = Enum.SortOrder.LayoutOrder,
				Padding = UDim.new(0, 8),
			}),
			Padding = e("UIPadding", {
				PaddingTop = UDim.new(0, style.RowPadding),
				PaddingBottom = UDim.new(0, style.RowPadding),
				PaddingLeft = UDim.new(0, style.RowPadding),
				PaddingRight = UDim.new(0, style.RowPadding),
			}),
			Corner = e("UICorner", { CornerRadius = UDim.new(0, style.Corner + 2) }),
			Stroke = e("UIStroke", {
				ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
				Color = theme.BorderedContainer.BorderColor,
				Transparency = transparency,
			}),

			Top = e("Frame", {
				Size = UDim2.new(1, 0, 0, style.TitleHeight + style.LineHeight + 2),
				LayoutOrder = 1,
				BackgroundTransparency = 1,
			}, {
				Title = e("TextLabel", {
					Text = if props.agent then `Agent syncing {name}` else name,
					FontFace = theme.Font.Bold,
					TextSize = theme.TextSize.Medium,
					TextColor3 = theme.TextColor,
					TextTransparency = transparency,
					TextXAlignment = Enum.TextXAlignment.Left,
					TextTruncate = Enum.TextTruncate.AtEnd,
					Size = UDim2.new(1, if props.agent then 0 else -THIS_WINDOW, 0, style.TitleHeight),
					BackgroundTransparency = 1,
				}),
				-- A person's sync names where it is; an agent's title already says it.
				Here = if props.agent
					then nil
					else e("TextLabel", {
						Text = "This window",
						FontFace = theme.Font.Main,
						TextSize = theme.TextSize.Small,
						TextColor3 = theme.SubTextColor,
						TextTransparency = transparency,
						TextXAlignment = Enum.TextXAlignment.Right,
						Size = UDim2.new(0, THIS_WINDOW, 0, style.TitleHeight),
						Position = UDim2.new(1, 0, 0, 0),
						AnchorPoint = Vector2.new(1, 0),
						BackgroundTransparency = 1,
					}),
				Served = e("TextLabel", {
					Text = served,
					FontFace = theme.Font.Main,
					TextSize = theme.TextSize.Small,
					TextColor3 = theme.SubTextColor,
					TextTransparency = transparency,
					TextXAlignment = Enum.TextXAlignment.Left,
					TextTruncate = Enum.TextTruncate.AtEnd,
					Size = UDim2.new(1, 0, 0, style.LineHeight),
					Position = UDim2.new(0, 0, 0, style.TitleHeight + 2),
					BackgroundTransparency = 1,
				}),
			}),

			Line = e("Frame", {
				Size = UDim2.new(1, 0, 0, 1),
				LayoutOrder = 2,
				BackgroundColor3 = theme.BorderedContainer.BorderColor,
				BackgroundTransparency = transparency,
				BorderSizePixel = 0,
			}),

			Actions = e("Frame", {
				Size = UDim2.new(1, 0, 0, style.ButtonHeight),
				LayoutOrder = 3,
				BackgroundTransparency = 1,
			}, {
				Disconnect = e(Button, {
					text = "Disconnect",
					enabled = not props.faded,
					position = UDim2.new(0, 0, 0, 0),
					transparency = transparency,
					onClick = props.onDisconnect,
				}),
				Details = e("TextButton", {
					Text = details,
					FontFace = theme.Font.Main,
					TextSize = theme.TextSize.Small,
					-- Amber only when Rojo could not apply something: someone should look.
					TextColor3 = if changes.warning then style.Amber else theme.SubTextColor,
					TextTransparency = transparency,
					TextXAlignment = Enum.TextXAlignment.Right,
					AutoButtonColor = false,
					BackgroundTransparency = 1,
					Size = UDim2.new(0.5, 0, 1, 0),
					Position = UDim2.new(1, 0, 0, 0),
					AnchorPoint = Vector2.new(1, 0),
					[Roact.Event.Activated] = function()
						if not props.faded then
							props.onDetails()
						end
					end,
				}, {
					Tip = e(Tooltip.Trigger, { text = "Rojo's sync details" }),
				}),
			}),

			-- What the gateway said about this sync (a refusal, a failed sync).
			Note = if props.note
				then e("TextLabel", {
					Text = props.note,
					FontFace = theme.Font.Main,
					TextSize = theme.TextSize.Small,
					TextColor3 = theme.SubTextColor,
					TextTransparency = transparency,
					TextWrapped = true,
					TextXAlignment = Enum.TextXAlignment.Left,
					AutomaticSize = Enum.AutomaticSize.Y,
					Size = UDim2.new(1, 0, 0, 0),
					LayoutOrder = 4,
					BackgroundTransparency = 1,
				})
				else nil,
		}

		return e("Frame", {
			Size = UDim2.new(1, 0, 0, 0),
			AutomaticSize = Enum.AutomaticSize.Y,
			BackgroundColor3 = theme.BorderedContainer.BackgroundColor,
			BackgroundTransparency = transparency,
			LayoutOrder = props.layoutOrder,
		}, children)
	end)
end
