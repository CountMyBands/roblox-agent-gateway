--[[
	One project in the gateway panel: its name, the machine that hosts it,
	and one button. The project's row grows in place for what is going on:

	  free              "Sync"
	  another window    a grey line naming it, and "Move here" (when this
	                    window may take it)
	  this window       the red Syncing pill ("Agent syncing" when an agent
	                    connected it), "from <machine>", a quiet line with the
	                    last changes that opens Rojo's own details, Disconnect
	  confirming        "Move the sync here? It stops in <window>." with
	                    Cancel and the one amber Move here
	  can't             no button; the reason is the row's tooltip

	props: project (from the gateway's list), here, agent, confirming, faded,
	enabled, note, changes ({count, at, warning}), transparency, and the
	callbacks onSync, onAskMove, onCancelMove, onMove, onDisconnect, onDetails.
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Theme = require(Plugin.App.Theme)
local Tooltip = require(Plugin.App.Components.Tooltip)
local Button = require(script.Parent.Button)
local SyncPill = require(script.Parent.SyncPill)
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
	return `{holder.machineLabel or holder.machine} › {holder.name or holder.studioId}`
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

	return Theme.with(function(theme)
		local children = {}
		local order = 0
		local function add(name, element)
			order += 1
			children[name] = element
			return order
		end

		-- Top: name, host, and the one button (or the pill).
		local action = nil
		if props.here then
			action = e(SyncPill, {
				text = if props.agent then "Agent syncing" else "Syncing",
				position = UDim2.new(1, 0, 0, 0),
				anchorPoint = Vector2.new(1, 0),
				transparency = transparency,
			})
		elseif props.confirming then
			action = nil
		elseif project.action == "sync" then
			action = e(Button, {
				text = "Sync",
				enabled = enabled,
				position = UDim2.new(1, 0, 0, 0),
				anchorPoint = Vector2.new(1, 0),
				transparency = transparency,
				onClick = function()
					props.onSync(project)
				end,
			})
		elseif project.action == "move" then
			action = e(Button, {
				text = "Move here",
				enabled = enabled,
				position = UDim2.new(1, 0, 0, 0),
				anchorPoint = Vector2.new(1, 0),
				transparency = transparency,
				onClick = function()
					props.onAskMove(project)
				end,
			})
		end

		local host = project.hostLabel or project.machine or ""
		local sub = if props.here then `from {host}` else host
		if project.state and project.state ~= "running" then
			sub ..= ` · {project.state}`
		end

		add("Top", e("Frame", {
			Size = UDim2.new(1, 0, 0, style.LineHeight * 2 + 2),
			LayoutOrder = order + 1,
			BackgroundTransparency = 1,
		}, {
			Name = label(theme, {
				text = project.name or project.id,
				bold = true,
				size = theme.TextSize.Body,
				color = theme.TextColor,
				transparency = transparency,
				sizeUDim = UDim2.new(1, -100, 0, style.LineHeight),
			}),
			Sub = label(theme, {
				text = sub,
				transparency = transparency,
				sizeUDim = UDim2.new(1, -100, 0, style.LineHeight),
				position = UDim2.new(0, 0, 0, style.LineHeight + 2),
			}),
			Action = action,
		}))

		-- Held by another window: name it (grey: a sync elsewhere is not news).
		if holder and not props.here and not props.confirming then
			add("Holder", label(theme, {
				text = "In " .. windowName(holder),
				transparency = transparency,
				layoutOrder = order + 1,
			}))
		end

		-- Syncing here: the last changes (Rojo's own details) and Disconnect.
		if props.here then
			local changes = props.changes or {}
			local text = if changes.count and changes.count > 0
				then `{changes.count} change{if changes.count == 1 then "" else "s"}, {changes.at} ›`
				else "Details ›"
			add("Syncing", e("Frame", {
				Size = UDim2.new(1, 0, 0, style.ButtonHeight + 8),
				LayoutOrder = order + 1,
				BackgroundTransparency = 1,
			}, {
				Line = e("Frame", {
					Size = UDim2.new(1, 0, 0, 1),
					BackgroundColor3 = theme.BorderedContainer.BorderColor,
					BackgroundTransparency = transparency,
					BorderSizePixel = 0,
				}),
				Changes = e("TextButton", {
					Text = text,
					FontFace = theme.Font.Main,
					TextSize = theme.TextSize.Small,
					-- Amber only when Rojo could not apply something: someone should look.
					TextColor3 = if changes.warning then style.Amber else theme.SubTextColor,
					TextTransparency = transparency,
					TextXAlignment = Enum.TextXAlignment.Left,
					AutoButtonColor = false,
					BackgroundTransparency = 1,
					Size = UDim2.new(0.6, 0, 0, style.ButtonHeight),
					Position = UDim2.new(0, 0, 1, 0),
					AnchorPoint = Vector2.new(0, 1),
					[Roact.Event.Activated] = function()
						props.onDetails()
					end,
				}, {
					Tip = e(Tooltip.Trigger, { text = "Rojo's sync details" }),
				}),
				Disconnect = e(Button, {
					text = "Disconnect",
					position = UDim2.new(1, 0, 1, 0),
					anchorPoint = Vector2.new(1, 1),
					transparency = transparency,
					onClick = props.onDisconnect,
				}),
			}))
		end

		-- Move here, asked: say what happens, then Cancel or the amber Move here.
		if props.confirming then
			local own = if holder and holder.userStudio then " (your own window)" else ""
			add("Ask", label(theme, {
				text = "Move the sync here?",
				bold = true,
				color = theme.TextColor,
				transparency = transparency,
				layoutOrder = order + 1,
			}))
			add("Stops", label(theme, {
				text = `It stops in {windowName(holder)}{own}.`,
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
			Padding = UDim.new(0, 6),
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
			Color = if props.confirming then style.Amber else theme.BorderedContainer.BorderColor,
			Transparency = transparency,
		})
		-- Why this window can't sync it (or what the gateway knows of it), as the row's tooltip.
		if project.why then
			children.Tip = e(Tooltip.Trigger, { text = project.why })
		end

		return e("Frame", {
			Size = UDim2.new(1, 0, 0, 0),
			AutomaticSize = Enum.AutomaticSize.Y,
			BackgroundColor3 = theme.BorderedContainer.BackgroundColor,
			BackgroundTransparency = transparency,
			LayoutOrder = props.layoutOrder,
		}, children)
	end)
end
