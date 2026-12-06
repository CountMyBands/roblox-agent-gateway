--[[
	The one card under the panel's header, shaped like Rojo's own connected
	card (2026-12-06): the project's name in bold, and under it where it
	is served from in plain words, "Windows PC · port 34928". A quiet "Agent"
	tag on the right when an agent started the sync. The buttons are under the
	card, right-aligned (ProjectsPage), as in Rojo.

	The same card holds the project while it syncs here, while it connects,
	when its sync failed (one plain line in the dashboard's --critical, the
	whole error in its tooltip), and the place's own project ready to sync.

	props: project (from the gateway's list), agent, note, error, errorTip,
	faded, layoutOrder, transparency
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

local NAME_HEIGHT = 22
local LINE_HEIGHT = 20

-- "Windows PC · port 34928", "MacBook · port 34931 · stopped"
local function whereText(project): string
	local parts = {}
	local machine = style.machine(project.hostLabel or project.machine)
	if machine ~= "" then
		table.insert(parts, machine)
	end
	if project.port then
		table.insert(parts, `port {project.port}`)
	end
	if project.state and project.state ~= "running" then
		table.insert(parts, project.state)
	end
	return table.concat(parts, " · ")
end

return function(props)
	local project = props.project
	local transparency = if props.faded
		then props.transparency:map(function(t)
			return t + (1 - t) * style.FadeWhileConfirming
		end)
		else props.transparency

	return Theme.with(function(theme)
		local name = project.name or project.id
		local tag = if props.agent then "Agent" else nil
		local tagWidth = if tag
			then getTextBoundsAsync(tag, theme.Font.Main, theme.TextSize.Small, math.huge).X + 16
			else 0

		local function line(text, order, color, tip)
			return e("TextLabel", {
				Text = text,
				FontFace = theme.Font.Main,
				TextSize = theme.TextSize.Body,
				TextColor3 = color,
				TextTransparency = transparency,
				TextXAlignment = Enum.TextXAlignment.Left,
				TextTruncate = Enum.TextTruncate.AtEnd,
				Size = UDim2.new(1, 0, 0, LINE_HEIGHT),
				LayoutOrder = order,
				BackgroundTransparency = 1,
			}, {
				Tip = if tip then e(Tooltip.Trigger, { text = tip }) else nil,
			})
		end

		return e("Frame", {
			Size = UDim2.new(1, 0, 0, 0),
			AutomaticSize = Enum.AutomaticSize.Y,
			BackgroundColor3 = theme.BorderedContainer.BackgroundColor,
			BackgroundTransparency = transparency,
			LayoutOrder = props.layoutOrder,
		}, {
			Corner = e("UICorner", { CornerRadius = UDim.new(0, style.Corner) }),
			Stroke = e("UIStroke", {
				ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
				Color = theme.BorderedContainer.BorderColor,
				Transparency = transparency,
			}),
			Padding = e("UIPadding", {
				PaddingTop = UDim.new(0, 12),
				PaddingBottom = UDim.new(0, 12),
				PaddingLeft = UDim.new(0, 18),
				PaddingRight = UDim.new(0, 14),
			}),
			Layout = e("UIListLayout", {
				FillDirection = Enum.FillDirection.Vertical,
				SortOrder = Enum.SortOrder.LayoutOrder,
				Padding = UDim.new(0, 2),
			}),

			Top = e("Frame", {
				Size = UDim2.new(1, 0, 0, NAME_HEIGHT),
				LayoutOrder = 1,
				BackgroundTransparency = 1,
			}, {
				Name = e("TextLabel", {
					Text = name,
					FontFace = theme.Font.Bold,
					TextSize = theme.TextSize.Medium,
					TextColor3 = theme.TextColor,
					TextTransparency = transparency,
					TextXAlignment = Enum.TextXAlignment.Left,
					TextTruncate = Enum.TextTruncate.AtEnd,
					Size = UDim2.new(1, -(tagWidth + 8), 1, 0),
					BackgroundTransparency = 1,
				}),
				-- Quiet: who started it matters only now and then.
				Tag = if tag
					then e("TextLabel", {
						Text = tag,
						FontFace = theme.Font.Main,
						TextSize = theme.TextSize.Small,
						TextColor3 = theme.SubTextColor,
						TextTransparency = transparency,
						Size = UDim2.new(0, tagWidth, 0, 20),
						Position = UDim2.new(1, 0, 0.5, 0),
						AnchorPoint = Vector2.new(1, 0.5),
						BackgroundTransparency = 1,
					}, {
						Corner = e("UICorner", { CornerRadius = UDim.new(1, 0) }),
						Stroke = e("UIStroke", {
							ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
							Color = theme.BorderedContainer.BorderColor,
							Transparency = transparency,
						}),
						Tip = e(Tooltip.Trigger, { text = "An agent started this sync" }),
					})
					else nil,
			}),

			Where = line(whereText(project), 2, theme.SubTextColor, project.why),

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
					LayoutOrder = 3,
					BackgroundTransparency = 1,
				})
				else nil,

			-- A failed sync: one plain line; the whole error is its tooltip.
			Error = if props.error then line(props.error, 4, style.Critical, props.errorTip) else nil,
		})
	end)
end
