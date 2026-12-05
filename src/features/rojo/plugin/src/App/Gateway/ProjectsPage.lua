--[[
	The gateway panel's one page (Gemini's layout): every Rojo project the
	gateway knows, on any machine.

	  header        the red Syncing pill (R mark + "Syncing") while this
	                window syncs, else "Projects <count>"
	  ActiveCard    the project this window syncs (a person's or an
	                agent's), pinned on top
	  ProjectRow    every other project, the place's own first, under
	                "Other projects" when a card is above them; while a Move
	                here is being confirmed the other rows and the card fade
	                and do nothing
	  StatusLine    this window's name as the gateway sees it and the gear;
	                when the gateway is down, "Can't reach the gateway" and
	                Retry (the buttons go grey)

	No refresh button: the panel polls (App's report loop).

	props (from App): projects, online, window, holds, note, confirmMove,
	syncingId, patchData, transparency, and the callbacks onSync, onAskMove,
	onCancelMove, onMove, onDisconnect, onDetails, onRetry, onNavigateSettings.
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local PatchSet = require(Plugin.PatchSet)
local timeUtil = require(Plugin.timeUtil)
local Theme = require(Plugin.App.Theme)
local getTextBoundsAsync = require(Plugin.App.getTextBoundsAsync)
local ActiveCard = require(script.Parent.ActiveCard)
local ProjectRow = require(script.Parent.ProjectRow)
local StatusLine = require(script.Parent.StatusLine)
local SyncPill = require(script.Parent.SyncPill)
local style = require(script.Parent.style)

local e = Roact.createElement

-- Rojo's own age units, one letter each: "now", "2m", "3h", "5d".
local SHORT_UNIT = { year = "y", month = "mo", week = "w", day = "d", hour = "h", minute = "m" }

local function shortAge(seconds: number): string
	for _, unit in timeUtil.AGE_UNITS do
		if seconds >= unit[1] then
			return `{math.floor(seconds / unit[1])}{SHORT_UNIT[unit[2]]}`
		end
	end
	return "now"
end

-- The last changes Rojo applied here, for the card's quiet Details line.
local function changesOf(patchData)
	if patchData == nil or patchData.timestamp == nil then
		return nil
	end
	return {
		ago = shortAge(math.max(0, os.time() - patchData.timestamp)),
		warning = patchData.unapplied ~= nil and not PatchSet.isEmpty(patchData.unapplied),
	}
end

return function(props)
	local projects = props.projects or {}
	local holds = props.holds
	local confirming = props.confirmMove
	local note = props.note

	return Theme.with(function(theme)
		local function caption(text, order)
			return e("TextLabel", {
				Text = text,
				FontFace = theme.Font.Main,
				TextSize = theme.TextSize.Small,
				TextColor3 = theme.SubTextColor,
				TextTransparency = props.transparency,
				TextXAlignment = Enum.TextXAlignment.Left,
				TextYAlignment = Enum.TextYAlignment.Bottom,
				Size = UDim2.new(1, 0, 0, style.SectionHeight),
				LayoutOrder = order,
				BackgroundTransparency = 1,
			})
		end

		local function noteFor(project)
			return if note and note.project == project.id then note.text else nil
		end

		-- The project this window syncs (one per window), and the rest: the
		-- place's own first.
		local active = nil
		local mine, others = {}, {}
		for _, project in projects do
			if active == nil and (project.action == "here" or (holds ~= nil and holds.id == project.id)) then
				active = project
			else
				table.insert(if project.placeMatches then mine else others, project)
			end
		end
		local rest = table.move(others, 1, #others, #mine + 1, mine)

		local list = {}
		local order = 0
		local function put(key, element)
			order += 1
			list[key] = element
		end

		if active then
			put("Active", e(ActiveCard, {
				project = active,
				agent = holds ~= nil and holds.id == active.id and holds.by == "agent",
				note = noteFor(active),
				changes = if props.syncingId == active.id then changesOf(props.patchData) else nil,
				faded = confirming ~= nil,
				layoutOrder = order + 1,
				transparency = props.transparency,
				onDisconnect = props.onDisconnect,
				onDetails = props.onDetails,
			}))
			if #rest > 0 then
				put("Others", caption("Other projects", order + 1))
			end
		end
		for _, project in rest do
			put("P_" .. project.id, e(ProjectRow, {
				project = project,
				confirming = confirming == project.id,
				faded = confirming ~= nil and confirming ~= project.id,
				enabled = props.online ~= false,
				note = noteFor(project),
				layoutOrder = order + 1,
				transparency = props.transparency,
				onSync = props.onSync,
				onAskMove = props.onAskMove,
				onCancelMove = props.onCancelMove,
				onMove = props.onMove,
			}))
		end
		if #projects == 0 and props.online then
			put("Empty", caption("No Rojo projects in the gateway yet", order + 1))
		end
		-- A note that is not about one row (the gateway refused this plugin, say).
		if note and note.project == nil then
			put("Note", e("TextLabel", {
				Text = note.text,
				FontFace = theme.Font.Main,
				TextSize = theme.TextSize.Small,
				TextColor3 = theme.SubTextColor,
				TextTransparency = props.transparency,
				TextWrapped = true,
				TextXAlignment = Enum.TextXAlignment.Left,
				AutomaticSize = Enum.AutomaticSize.Y,
				Size = UDim2.new(1, 0, 0, 0),
				LayoutOrder = order + 1,
				BackgroundTransparency = 1,
			}))
		end
		list.Layout = e("UIListLayout", {
			FillDirection = Enum.FillDirection.Vertical,
			SortOrder = Enum.SortOrder.LayoutOrder,
			Padding = UDim.new(0, style.RowGap),
		})
		list.Padding = e("UIPadding", {
			PaddingTop = UDim.new(0, 1),
			PaddingLeft = UDim.new(0, 1),
			PaddingRight = UDim.new(0, 3),
			PaddingBottom = UDim.new(0, style.RowGap),
		})

		-- Header: the pill while this window syncs, else "Projects <count>".
		local header
		if active then
			header = {
				Pill = e(SyncPill, {
					text = "Syncing",
					position = UDim2.new(0, 0, 0.5, 0),
					anchorPoint = Vector2.new(0, 0.5),
					transparency = props.transparency,
				}),
			}
		else
			local title = getTextBoundsAsync("Projects", theme.Font.Bold, theme.TextSize.Medium, math.huge)
			header = {
				Title = e("TextLabel", {
					Text = "Projects",
					FontFace = theme.Font.Bold,
					TextSize = theme.TextSize.Medium,
					TextColor3 = theme.TextColor,
					TextTransparency = props.transparency,
					TextXAlignment = Enum.TextXAlignment.Left,
					Size = UDim2.new(0, title.X + 2, 1, 0),
					BackgroundTransparency = 1,
				}),
				Count = if #projects > 0
					then e("TextLabel", {
						Text = tostring(#projects),
						FontFace = theme.Font.Main,
						TextSize = theme.TextSize.Small,
						TextColor3 = theme.SubTextColor,
						TextTransparency = props.transparency,
						TextXAlignment = Enum.TextXAlignment.Left,
						Size = UDim2.new(0, 40, 1, 0),
						Position = UDim2.new(0, title.X + 8, 0, 0),
						BackgroundTransparency = 1,
					})
					else nil,
			}
		end

		return e("Frame", {
			Size = UDim2.new(1, 0, 1, 0),
			BackgroundTransparency = 1,
		}, {
			Padding = e("UIPadding", {
				PaddingTop = UDim.new(0, 8),
				PaddingBottom = UDim.new(0, 4),
				PaddingLeft = UDim.new(0, style.Padding),
				PaddingRight = UDim.new(0, style.Padding),
			}),

			Header = e("Frame", {
				Size = UDim2.new(1, 0, 0, style.HeaderHeight),
				BackgroundTransparency = 1,
			}, header),

			List = e("ScrollingFrame", {
				Size = UDim2.new(1, 0, 1, -(style.HeaderHeight + style.FooterHeight + 10)),
				Position = UDim2.new(0, 0, 0, style.HeaderHeight + 6),
				CanvasSize = UDim2.new(0, 0, 0, 0),
				AutomaticCanvasSize = Enum.AutomaticSize.Y,
				ScrollingDirection = Enum.ScrollingDirection.Y,
				ScrollBarThickness = 4,
				ScrollBarImageColor3 = theme.SubTextColor,
				BackgroundTransparency = 1,
				BorderSizePixel = 0,
			}, list),

			Status = e(StatusLine, {
				online = props.online,
				window = props.window,
				restart = props.restart,
				transparency = props.transparency,
				onRetry = props.onRetry,
				onSettings = props.onNavigateSettings,
			}),
		})
	end)
end
