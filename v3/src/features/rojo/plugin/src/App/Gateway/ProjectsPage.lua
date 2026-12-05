--[[
	The gateway panel's one page: every Rojo project the gateway knows, on
	any machine. The place's own projects come first ("This place"), the rest
	under "Other places"; each is a ProjectRow with one button. While a Move
	here is being confirmed the other rows fade and do nothing. The bottom
	line is the gateway's status (StatusLine).

	props (from App): projects, online, window, holds, note, confirmMove,
	syncingId, patchData, transparency, and the callbacks onSync, onAskMove,
	onCancelMove, onMove, onDisconnect, onDetails, onRetry, onNavigateSettings.
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local PatchSet = require(Plugin.PatchSet)
local Theme = require(Plugin.App.Theme)
local ProjectRow = require(script.Parent.ProjectRow)
local StatusLine = require(script.Parent.StatusLine)
local style = require(script.Parent.style)

local e = Roact.createElement

-- The last changes Rojo applied here, for the syncing row's quiet line.
local function changesOf(patchData)
	if patchData == nil or patchData.patch == nil then
		return nil
	end
	return {
		count = PatchSet.countInstances(patchData.patch),
		at = os.date("%H:%M", patchData.timestamp),
		warning = patchData.unapplied ~= nil and not PatchSet.isEmpty(patchData.unapplied),
	}
end

return function(props)
	local projects = props.projects or {}
	local holds = props.holds
	local confirming = props.confirmMove
	local note = props.note

	return Theme.with(function(theme)
		local function section(text, order)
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

		local function row(project, order)
			local here = project.action == "here" or (holds ~= nil and holds.id == project.id)
			return e(ProjectRow, {
				project = project,
				here = here,
				agent = here and holds ~= nil and holds.by == "agent",
				confirming = confirming == project.id,
				faded = confirming ~= nil and confirming ~= project.id,
				enabled = props.online ~= false,
				note = if note and note.project == project.id then note.text else nil,
				changes = if here and props.syncingId == project.id then changesOf(props.patchData) else nil,
				layoutOrder = order,
				transparency = props.transparency,
				onSync = props.onSync,
				onAskMove = props.onAskMove,
				onCancelMove = props.onCancelMove,
				onMove = props.onMove,
				onDisconnect = props.onDisconnect,
				onDetails = props.onDetails,
			})
		end

		local mine, others = {}, {}
		for _, project in projects do
			table.insert(if project.placeMatches then mine else others, project)
		end

		local list = {}
		local order = 0
		local function put(key, element)
			order += 1
			list[key] = element
		end
		if #mine > 0 then
			put("ThisPlace", section("This place", order + 1))
			for _, project in mine do
				put("P_" .. project.id, row(project, order + 1))
			end
		end
		if #others > 0 then
			put("OtherPlaces", section(if #mine > 0 then "Other places" else "Projects", order + 1))
			for _, project in others do
				put("P_" .. project.id, row(project, order + 1))
			end
		end
		if #projects == 0 and props.online then
			put("Empty", section("No Rojo projects in the gateway yet", order + 1))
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
			PaddingRight = UDim.new(0, 2),
			PaddingBottom = UDim.new(0, style.RowGap),
		})

		return e("Frame", {
			Size = UDim2.new(1, 0, 1, 0),
			BackgroundTransparency = 1,
		}, {
			Padding = e("UIPadding", {
				PaddingTop = UDim.new(0, style.Padding),
				PaddingBottom = UDim.new(0, 4),
				PaddingLeft = UDim.new(0, style.Padding),
				PaddingRight = UDim.new(0, style.Padding),
			}),

			Header = e("Frame", {
				Size = UDim2.new(1, 0, 0, style.HeaderHeight),
				BackgroundTransparency = 1,
			}, {
				Mark = e("ImageLabel", {
					Image = style.RojoMark,
					ImageColor3 = theme.BrandColor,
					ImageTransparency = props.transparency,
					Size = UDim2.new(0, 18, 0, 18),
					Position = UDim2.new(0, 0, 0.5, 0),
					AnchorPoint = Vector2.new(0, 0.5),
					BackgroundTransparency = 1,
				}),
				Title = e("TextLabel", {
					Text = "Projects",
					FontFace = theme.Font.Bold,
					TextSize = theme.TextSize.Medium,
					TextColor3 = theme.TextColor,
					TextTransparency = props.transparency,
					TextXAlignment = Enum.TextXAlignment.Left,
					Size = UDim2.new(1, -26, 1, 0),
					Position = UDim2.new(0, 26, 0, 0),
					BackgroundTransparency = 1,
				}),
			}),

			List = e("ScrollingFrame", {
				Size = UDim2.new(1, 0, 1, -(style.HeaderHeight + style.FooterHeight + 4)),
				Position = UDim2.new(0, 0, 0, style.HeaderHeight + 2),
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
				transparency = props.transparency,
				onRetry = props.onRetry,
				onSettings = props.onNavigateSettings,
			}),
		})
	end)
end
