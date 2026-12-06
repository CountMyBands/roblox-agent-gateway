--[[
	One project under "Other projects" in the gateway panel (Gemini's layout):
	its name, the machine that hosts it, and one button. A project this
	window syncs is not a row: it is the ProjectCard on top.

	  free              "Sync"
	  a closed window   "Sync here" (takes it over), and under a thin line
	                    "Was in <machine> › <window> (closed)"; also for
	                    this place's own earlier window
	  another window    "Move here", and under a thin line the window that
	                    has it: "In <machine> › <window>" (grey: a sync
	                    elsewhere is not news)
	  confirming        the row grows in place: "Move <project> here?", the
	                    holder's window, "Stops it there and syncs here.",
	                    Cancel and the one amber Move here. Grey
	                    border, no dot: amber is only that button.
	  can't             no button; the gateway's reason is a visible line
	                    under the name (never a silent row)

	A row at rest is only name + host: a free project needs no label.

	props: project (from the gateway's list), confirming, faded, enabled,
	note, transparency, and the callbacks onSync, onAskMove, onCancelMove,
	onMove.
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Theme = require(Plugin.App.Theme)
local Tooltip = require(Plugin.App.Components.Tooltip)
local getTextBoundsAsync = require(Plugin.App.getTextBoundsAsync)
local Button = require(script.Parent.Button)
local style = require(script.Parent.style)

local e = Roact.createElement

local function label(theme, props)
	return e("TextLabel", {
		Text = props.text,
		FontFace = if props.bold then theme.Font.Bold else theme.Font.Main,
		TextSize = props.size or theme.TextSize.Small,
		TextColor3 = props.color or theme.SubTextColor,
		TextTransparency = props.transparency,
		TextXAlignment = Enum.TextXAlignment.Left,
		TextYAlignment = props.yAlign or Enum.TextYAlignment.Center,
		TextTruncate = if props.wrap then Enum.TextTruncate.None else Enum.TextTruncate.AtEnd,
		TextWrapped = props.wrap == true,
		AutomaticSize = if props.wrap then Enum.AutomaticSize.Y else Enum.AutomaticSize.None,
		Size = props.sizeUDim or UDim2.new(1, 0, 0, style.LineHeight),
		Position = props.position,
		LayoutOrder = props.layoutOrder,
		BackgroundTransparency = 1,
	})
end

-- "MacBook › Hollow Game copy"
local function windowName(holder)
	if holder == nil then
		return ""
	end
	return `{style.machine(holder.machineLabel or holder.machine)} › {holder.name or holder.studioId}`
end

local function divider(theme, transparency, order)
	return e("Frame", {
		Size = UDim2.new(1, 0, 0, 1),
		LayoutOrder = order,
		BackgroundColor3 = theme.BorderedContainer.BorderColor,
		BackgroundTransparency = transparency,
		BorderSizePixel = 0,
	})
end

return function(props)
	local project = props.project
	local holder = project.holder
	local transparency = if props.faded
		then props.transparency:map(function(t)
			return t + (1 - t) * style.FadeWhileConfirming
		end)
		else props.transparency
	local enabled = props.enabled and not props.faded
	local name = project.name or project.id

	return Theme.with(function(theme)
		local children = {}
		local order = 0
		local function add(key, element)
			order += 1
			children[key] = element
		end

		if props.confirming then
			-- Move here, asked: which window has it, what happens, Cancel or Move here.
			add("Ask", label(theme, {
				text = `Move {name} here?`,
				bold = true,
				size = theme.TextSize.Body,
				color = theme.TextColor,
				transparency = transparency,
				layoutOrder = order + 1,
				sizeUDim = UDim2.new(1, 0, 0, style.TitleHeight),
			}))
			add("Holder", e("Frame", {
				Size = UDim2.new(1, 0, 0, style.InsetHeight),
				LayoutOrder = order + 1,
				BackgroundColor3 = theme.BackgroundColor,
				BackgroundTransparency = transparency,
			}, {
				Corner = e("UICorner", { CornerRadius = UDim.new(0, style.Corner) }),
				Stroke = e("UIStroke", {
					ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
					Color = theme.BorderedContainer.BorderColor,
					Transparency = transparency,
				}),
				Padding = e("UIPadding", {
					PaddingLeft = UDim.new(0, 10),
					PaddingRight = UDim.new(0, 10),
				}),
				Window = label(theme, {
					text = windowName(holder),
					color = theme.TextColor,
					transparency = transparency,
					sizeUDim = UDim2.new(1, 0, 1, 0),
				}),
			}))
			add("Stops", label(theme, {
				text = if holder and holder.userStudio
					then "Stops your own window there, syncs here."
					else "Stops it there and syncs here.",
				wrap = true,
				transparency = transparency,
				layoutOrder = order + 1,
				sizeUDim = UDim2.new(1, 0, 0, 0),
			}))
			add("Decide", e("Frame", {
				Size = UDim2.new(1, 0, 0, style.ButtonHeight),
				LayoutOrder = order + 1,
				BackgroundTransparency = 1,
			}, {
				Layout = e("UIListLayout", {
					FillDirection = Enum.FillDirection.Horizontal,
					HorizontalAlignment = Enum.HorizontalAlignment.Right,
					SortOrder = Enum.SortOrder.LayoutOrder,
					Padding = UDim.new(0, 8),
				}),
				Cancel = e(Button, {
					text = "Cancel",
					layoutOrder = 1,
					transparency = transparency,
					onClick = props.onCancelMove,
				}),
				Move = e(Button, {
					text = "Move here",
					color = style.Amber,
					layoutOrder = 2,
					enabled = props.enabled,
					transparency = transparency,
					onClick = function()
						props.onMove(project)
					end,
				}),
			}))
		else
			-- At rest: name and host on the left (wrapping in a narrow dock), the one button on the right.
			local action = nil
			local room = 0
			if project.action == "sync" or project.action == "move" then
				local move = project.action == "move"
				-- Sync here: a stale lease (its window is gone, or is this place again) is taken over in one click.
				local text = if move then "Move here" elseif project.takeover then "Sync here" else "Sync"
				-- The button's own width (as Button sizes it) and a gap: the text gets the rest.
				room = getTextBoundsAsync(text, theme.Font.Main, theme.TextSize.Small, math.huge).X + 28 + 10
				action = e(Button, {
					text = text,
					enabled = enabled,
					position = UDim2.new(1, 0, 0.5, 0),
					anchorPoint = Vector2.new(1, 0.5),
					transparency = transparency,
					onClick = function()
						if move then
							props.onAskMove(project)
						else
							props.onSync(project)
						end
					end,
				})
			end

			local sub = style.machine(project.hostLabel or project.machine)
			if project.state and project.state ~= "running" then
				sub ..= ` · {project.state}`
			end

			add("Top", e("Frame", {
				Size = UDim2.new(1, 0, 0, style.LineHeight * 2 + 2),
				AutomaticSize = Enum.AutomaticSize.Y,
				LayoutOrder = order + 1,
				BackgroundTransparency = 1,
			}, {
				Text = e("Frame", {
					Size = UDim2.new(1, -room, 0, 0),
					AutomaticSize = Enum.AutomaticSize.Y,
					BackgroundTransparency = 1,
				}, {
					Layout = e("UIListLayout", {
						FillDirection = Enum.FillDirection.Vertical,
						SortOrder = Enum.SortOrder.LayoutOrder,
						Padding = UDim.new(0, 2),
					}),
					Name = label(theme, {
						text = name,
						bold = true,
						wrap = true,
						size = theme.TextSize.Body,
						color = theme.TextColor,
						transparency = transparency,
						sizeUDim = UDim2.new(1, 0, 0, style.LineHeight),
						layoutOrder = 1,
					}),
					Host = label(theme, {
						text = sub,
						wrap = true,
						transparency = transparency,
						sizeUDim = UDim2.new(1, 0, 0, style.LineHeight),
						layoutOrder = 2,
					}),
				}),
				Action = action,
				-- Why this window can't sync it, as the tooltip of the name and host. Here and not on the
				-- row: a Trigger fills its parent, and in the row's list layout it took a slot and grew the row.
				Tip = if project.why then e(Tooltip.Trigger, { text = project.why }) else nil,
			}))

			-- Held by another window: name it, quietly, under a thin line ("closed" when it is gone).
			if holder then
				add("HeldLine", divider(theme, transparency, order + 1))
				add("Held", label(theme, {
					text = if project.holderGone
						then `Was in {windowName(holder)} (closed)`
						else "In " .. windowName(holder),
					wrap = true,
					transparency = transparency,
					layoutOrder = order + 1,
					sizeUDim = UDim2.new(1, 0, 0, style.LineHeight),
				}))
			end
			-- No button: why not, in one plain line (never a row that can't be used and doesn't say why).
			if project.action == "none" and project.why then
				add("Why", label(theme, {
					text = project.why,
					wrap = true,
					transparency = transparency,
					layoutOrder = order + 1,
					sizeUDim = UDim2.new(1, 0, 0, style.LineHeight),
				}))
			end
		end

		-- What the gateway said about this row (a refusal, a failed sync).
		if props.note then
			add("Note", label(theme, {
				text = props.note,
				wrap = true,
				transparency = transparency,
				layoutOrder = order + 1,
				sizeUDim = UDim2.new(1, 0, 0, 0),
			}))
		end

		children.Layout = e("UIListLayout", {
			FillDirection = Enum.FillDirection.Vertical,
			SortOrder = Enum.SortOrder.LayoutOrder,
			Padding = UDim.new(0, 8),
		})
		children.Padding = e("UIPadding", {
			PaddingTop = UDim.new(0, style.RowPadding),
			PaddingBottom = UDim.new(0, style.RowPadding),
			PaddingLeft = UDim.new(0, style.RowPadding),
			PaddingRight = UDim.new(0, style.RowPadding),
		})
		children.Corner = e("UICorner", { CornerRadius = UDim.new(0, style.Corner + 2) })
		children.Stroke = e("UIStroke", {
			ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
			Color = theme.BorderedContainer.BorderColor,
			Transparency = transparency,
		})

		return e("Frame", {
			Size = UDim2.new(1, 0, 0, 0),
			AutomaticSize = Enum.AutomaticSize.Y,
			BackgroundColor3 = theme.BorderedContainer.BackgroundColor,
			BackgroundTransparency = transparency,
			LayoutOrder = props.layoutOrder,
		}, children)
	end)
end
