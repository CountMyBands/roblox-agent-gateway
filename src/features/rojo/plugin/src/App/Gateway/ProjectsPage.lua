--[[
	The gateway panel's one page, laid out like Rojo's own connected page
	(2026-12-06: "more like the default but with RAG + Rojo branding and our
	green as a theme"):

	  header        RAG's mark, "RAG + Rojo", Rojo's version; on the right
	                "2 minutes ago" and the sync tick (opens Details) while
	                this window syncs, else "Connecting…" or "Not syncing"
	  banner        (only when something is wrong with this window's plugin) a
	                red-stroke box above the card: one line and the one button
	                that fixes it ("Plugin out of date. Restart Studio to
	                update" + Restart; "RAG can't use this plugin..." + Try
	                again); App:gatewayBanner picks it
	  ProjectCard   the project: its name in bold, "Windows PC · port 34928"
	  buttons       under the card, right-aligned, as in Rojo:
	                  syncing      Details  Settings  Disconnect
	                  connecting   Settings  Cancel
	                  failed       Dismiss  Try again   (one plain line in the card)
	                  ready        Settings  Sync       (the place's own project;
	                                                    "Sync here" takes it over from
	                                                    a closed window or this place's
	                                                    own earlier window)
	                  nothing      Settings
	                  offline      "Can't reach the gateway", Settings  Try again
	  ProjectRow    every other project under "Other projects" (or
	                "Projects" with no card), the place's own first; Move
	                here is confirmed in its row and the rest fades

	Never a dead end: every project has a button, or says on its row why not.
	No footer, pill, refresh button or spinner: the card names the project
	and the machine, and the panel polls (App's report loop).

	props (from App): status, projects, online, refused, banner, window, holds, pickOnly, note,
	confirmMove, syncingId, sessionId, errorMessage, patchData, transparency,
	and the callbacks onSync, onAskMove, onCancelMove, onMove, onDisconnect,
	onDetails, onRetry, onTryAgain, onDismissError, onNavigateSettings.
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Assets = require(Plugin.Assets)
local PatchSet = require(Plugin.PatchSet)
local timeUtil = require(Plugin.timeUtil)
local Theme = require(Plugin.App.Theme)
local Header = require(Plugin.App.Components.Header)
local Tooltip = require(Plugin.App.Components.Tooltip)
local Button = require(script.Parent.Button)
local ProjectCard = require(script.Parent.ProjectCard)
local ProjectRow = require(script.Parent.ProjectRow)
local style = require(script.Parent.style)

local e = Roact.createElement

local ICON = 20

-- Rojo's errors in plain words, one line: the whole text stays in the tooltip.
-- Rojo refused this place (the project's servePlaceIds, or blockedPlaceIds, leave it out):
-- trying again can never work.
local function placeRefused(message: string?): boolean
	return string.find(tostring(message or ""), "used with a specific list of places", 1, true) ~= nil
end

local function plainError(message: string?, project): string
	local text = tostring(message or "")
	local lower = string.lower(text)
	if placeRefused(text) then
		return `{if project then project.name or project.id else "This project"} only syncs into its own place`
	elseif string.find(lower, "couldn't connect", 1, true) or string.find(lower, "connectfailed", 1, true) then
		local machine = if project then style.machine(project.hostLabel or project.machine) else ""
		return if machine ~= "" then `Rojo isn't answering on {machine}` else "Rojo isn't answering"
	elseif string.find(lower, "timed out", 1, true) then
		return "Rojo took too long to answer"
	elseif string.find(lower, "protocol version", 1, true) then
		return "This Rojo server is a different version"
	end
	local first = string.match(text, "^[^\n]+") or text
	return if #first > 90 then string.sub(first, 1, 88) .. "…" else first
end

-- The last changes Rojo applied here: "2 minutes ago", and whether Rojo
-- could not apply something (then the line and the tick go amber).
-- On a narrow panel the short form, "38s ago", "2m ago", so the header fits.
local SHORT_UNIT = { year = "y", month = "mo", week = "w", day = "d", hour = "h", minute = "m" }

local function shortAgo(seconds: number): string
	if seconds < 3 then
		return "just now"
	end
	for _, unit in timeUtil.AGE_UNITS do
		if seconds >= unit[1] then
			return `{math.floor(seconds / unit[1])}{SHORT_UNIT[unit[2]]} ago`
		end
	end
	return `{math.floor(seconds)}s ago`
end

local function changesOf(patchData, narrow)
	if patchData == nil or patchData.timestamp == nil then
		return nil
	end
	local seconds = math.max(0, os.time() - patchData.timestamp)
	return {
		ago = if narrow then shortAgo(seconds) else timeUtil.elapsedToText(seconds),
		warning = patchData.unapplied ~= nil and not PatchSet.isEmpty(patchData.unapplied),
	}
end

local function findById(projects, id)
	if id == nil then
		return nil
	end
	for _, project in projects do
		if project.id == id then
			return project
		end
	end
	return nil
end

-- Under this width (Studio's default dock is 281) the header leaves out Rojo's
-- version and shortens the time, and the buttons use the small text.
local NARROW = 360

-- width: the panel's own width (0 until it is known).
local function render(props, width, onSize)
	local narrow = width > 0 and width < NARROW
	local projects = props.projects or {}
	local holds = props.holds
	local confirming = props.confirmMove
	local note = props.note
	local status = props.status or "NotConnected"
	-- Refused (the gateway answered, but not this plugin): its banner says so, never "Can't reach the gateway".
	local refused = props.refused == true
	local offline = props.online == false and not refused
	local cantAct = props.online == false
	local faded = confirming ~= nil

	-- Which project the card shows, and in what state.
	local card, mode = nil, nil
	if status == "Connecting" or status == "Error" then
		card = findById(projects, props.sessionId)
		mode = if status == "Connecting" then "connecting" else "failed"
	end
	-- Rojo's own state wins: a window that is not connected does not sync, though the
	-- gateway's list may still say so until its next answer (just after Disconnect).
	local stopped = status == "NotConnected"
	if card == nil and mode ~= "failed" and not stopped then
		for _, project in projects do
			if project.action == "here" or (holds ~= nil and holds.id == project.id) then
				card = project
				mode = if mode == "connecting" then mode else "syncing"
				break
			end
		end
	end
	if card == nil and mode == nil then
		-- Nothing syncs here: the place's own project, when it is the one to sync.
		local ready = {}
		for _, project in projects do
			if project.placeMatches and (project.action == "sync" or (stopped and project.action == "here")) then
				table.insert(ready, project)
			end
		end
		if #ready == 1 then
			card, mode = ready[1], "ready"
		end
	end

	local mine, others = {}, {}
	for _, project in projects do
		if project ~= card then
			table.insert(if project.placeMatches then mine else others, project)
		end
	end
	local rest = table.move(others, 1, #others, #mine + 1, mine)

	local changes = if mode == "syncing" and card and props.syncingId == card.id
		then changesOf(props.patchData, narrow)
		else nil

	return Theme.with(function(theme)
		local function caption(text, order, color)
			return e("TextLabel", {
				Text = text,
				FontFace = theme.Font.Main,
				TextSize = theme.TextSize.Small,
				TextColor3 = color or theme.SubTextColor,
				TextTransparency = props.transparency,
				TextWrapped = true,
				TextXAlignment = Enum.TextXAlignment.Left,
				TextYAlignment = Enum.TextYAlignment.Bottom,
				AutomaticSize = Enum.AutomaticSize.Y,
				Size = UDim2.new(1, 0, 0, style.SectionHeight),
				LayoutOrder = order,
				BackgroundTransparency = 1,
			})
		end

		local function noteFor(project)
			return if note and note.project == project.id then note.text else nil
		end

		local list = {}
		local order = 0
		local function put(key, element)
			order += 1
			list[key] = element
		end

		-- The banner: what is wrong with this window's plugin, in one line, and the one button that fixes it.
		local banner = props.banner
		if banner then
			put("Banner", e("Frame", {
				Size = UDim2.new(1, 0, 0, 0),
				AutomaticSize = Enum.AutomaticSize.Y,
				BackgroundColor3 = theme.BorderedContainer.BackgroundColor:Lerp(style.Critical, 0.1),
				BackgroundTransparency = props.transparency,
				LayoutOrder = order + 1,
			}, {
				Corner = e("UICorner", { CornerRadius = UDim.new(0, style.Corner + 2) }),
				Stroke = e("UIStroke", {
					ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
					Color = style.Critical,
					Transparency = props.transparency,
				}),
				Padding = e("UIPadding", {
					PaddingTop = UDim.new(0, style.RowPadding),
					PaddingBottom = UDim.new(0, style.RowPadding),
					PaddingLeft = UDim.new(0, style.RowPadding),
					PaddingRight = UDim.new(0, style.RowPadding),
				}),
				Layout = e("UIListLayout", {
					FillDirection = Enum.FillDirection.Vertical,
					HorizontalAlignment = Enum.HorizontalAlignment.Right,
					SortOrder = Enum.SortOrder.LayoutOrder,
					Padding = UDim.new(0, 8),
				}),
				Text = e("TextLabel", {
					Text = banner.text,
					FontFace = theme.Font.Main,
					TextSize = theme.TextSize.Body,
					TextColor3 = theme.TextColor,
					TextTransparency = props.transparency,
					TextWrapped = true,
					TextXAlignment = Enum.TextXAlignment.Left,
					AutomaticSize = Enum.AutomaticSize.Y,
					Size = UDim2.new(1, 0, 0, style.LineHeight),
					LayoutOrder = 1,
					BackgroundTransparency = 1,
				}, {
					Tip = if banner.tip then e(Tooltip.Trigger, { text = banner.tip }) else nil,
				}),
				Fix = if banner.button
					then e(Button, {
						text = banner.button,
						kind = "solid",
						large = not narrow,
						height = style.ActionHeight,
						onClick = banner.onClick,
						layoutOrder = 2,
						transparency = props.transparency,
					})
					else nil,
			}))
		end

		-- The card.
		local errorLine, errorTip = nil, nil
		if mode == "failed" then
			errorLine, errorTip = plainError(props.errorMessage, card), props.errorMessage
		elseif offline and card then
			errorLine = "Can't reach the gateway"
		end
		if card then
			put("Card", e(ProjectCard, {
				project = card,
				note = noteFor(card),
				error = errorLine,
				errorTip = errorTip,
				faded = faded,
				layoutOrder = order + 1,
				transparency = props.transparency,
			}))
		elseif mode == "failed" then
			put("Failed", caption(plainError(props.errorMessage, nil), order + 1, style.Critical))
		elseif offline then
			put("Offline", caption("Can't reach the gateway", order + 1, style.Critical))
		elseif props.pickOnly then
			-- This machine syncs only a window the user picks on the dashboard: say so, plainly.
			local machine = if props.window then style.machine(props.window.machineLabel or props.window.machine) else ""
			put("PickOnly", caption(`Syncs on {if machine ~= "" then machine else "this machine"} are picked on the RAG dashboard`, order + 1))
		end

		-- The buttons, under the card and right-aligned, as in Rojo.
		local buttons = {}
		local function button(key, text, onClick, extra)
			local p = {
				text = text,
				onClick = onClick,
				height = style.ActionHeight,
				large = not narrow,
				pad = if narrow then 18 else nil,
				enabled = not faded,
				layoutOrder = #buttons + 1,
				transparency = props.transparency,
			}
			for k, v in extra or {} do
				p[k] = v
			end
			table.insert(buttons, { key = key, props = p })
		end
		local settings = { tip = "Rojo settings" }
		if mode == "syncing" then
			if props.syncingId == card.id then
				button("Details", "Details", props.onDetails, { tip = "What Rojo synced, and anything it could not" })
			end
			button("Settings", "Settings", props.onNavigateSettings, settings)
			button("Disconnect", "Disconnect", props.onDisconnect, { kind = "danger", tip = "Stop syncing in this window" })
		elseif mode == "connecting" then
			button("Settings", "Settings", props.onNavigateSettings, settings)
			button("Cancel", "Cancel", props.onDisconnect)
		elseif mode == "failed" then
			button("Dismiss", "Dismiss", props.onDismissError)
			if card and not cantAct and not placeRefused(props.errorMessage) then
				button("TryAgain", "Try again", function()
					props.onTryAgain(card)
				end, { kind = "solid" })
			end
		elseif mode == "ready" then
			button("Settings", "Settings", props.onNavigateSettings, settings)
			if not cantAct then
				button("Sync", if card.takeover then "Sync here" else "Sync", function()
					props.onSync(card)
				end, {
					kind = "solid",
					tip = if card.takeover
						then "Sync it here: the window that had it is closed, or is this place again"
						else "Sync this place's project here",
				})
			end
		else
			button("Settings", "Settings", props.onNavigateSettings, settings)
		end
		if offline then
			button("Retry", "Try again", props.onRetry, { kind = "solid", enabled = true, tip = "Ask the gateway again" })
		end
		local row = {
			Layout = e("UIListLayout", {
				FillDirection = Enum.FillDirection.Horizontal,
				HorizontalAlignment = Enum.HorizontalAlignment.Right,
				SortOrder = Enum.SortOrder.LayoutOrder,
				Padding = UDim.new(0, 8),
				-- Never cut a button off: what doesn't fit goes on the next line.
				Wraps = true,
			}),
		}
		for _, b in buttons do
			row[b.key] = e(Button, b.props)
		end
		put("Buttons", e("Frame", {
			Size = UDim2.new(1, 0, 0, style.ActionHeight),
			AutomaticSize = Enum.AutomaticSize.Y,
			LayoutOrder = order + 1,
			BackgroundTransparency = 1,
		}, row))

		-- Every other project.
		if #rest > 0 then
			put("Others", caption(if card then "Other projects" else "Projects", order + 1))
		end
		for _, project in rest do
			put("P_" .. project.id, e(ProjectRow, {
				project = project,
				confirming = confirming == project.id,
				faded = confirming ~= nil and confirming ~= project.id,
				enabled = not cantAct,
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

		-- Quiet lines that are not about one project.
		-- (A plugin to restart, or a window the gateway can't name, is the banner on top.)
		if note and note.project == nil and not refused then
			put("Note", caption(note.text, order + 1))
		end

		list.Layout = e("UIListLayout", {
			FillDirection = Enum.FillDirection.Vertical,
			SortOrder = Enum.SortOrder.LayoutOrder,
			Padding = UDim.new(0, 10),
		})
		list.Padding = e("UIPadding", {
			PaddingTop = UDim.new(0, 1),
			PaddingLeft = UDim.new(0, 1),
			PaddingRight = UDim.new(0, 3),
			PaddingBottom = UDim.new(0, style.RowGap),
		})

		-- The header's right side: when Rojo last synced (opens Details), or the state.
		local right
		if changes then
			local color = if changes.warning then style.Amber else theme.SubTextColor
			right = e("TextButton", {
				Text = "",
				AutoButtonColor = false,
				BackgroundTransparency = 1,
				Size = UDim2.new(0, 0, 1, 0),
				AutomaticSize = Enum.AutomaticSize.X,
				Position = UDim2.new(1, 0, 0, 0),
				AnchorPoint = Vector2.new(1, 0),
				[Roact.Event.Activated] = function()
					if not faded then
						props.onDetails()
					end
				end,
			}, {
				Content = e("Frame", {
					Size = UDim2.new(0, 0, 1, 0),
					AutomaticSize = Enum.AutomaticSize.X,
					BackgroundTransparency = 1,
				}, {
					Layout = e("UIListLayout", {
						FillDirection = Enum.FillDirection.Horizontal,
						VerticalAlignment = Enum.VerticalAlignment.Center,
						SortOrder = Enum.SortOrder.LayoutOrder,
						Padding = UDim.new(0, 6),
					}),
					Ago = e("TextLabel", {
						Text = changes.ago,
						FontFace = theme.Font.Thin,
						TextSize = theme.TextSize.Body,
						TextColor3 = color,
						TextTransparency = props.transparency,
						Size = UDim2.new(0, 0, 1, 0),
						AutomaticSize = Enum.AutomaticSize.X,
						LayoutOrder = 1,
						BackgroundTransparency = 1,
					}),
					Icon = e("ImageLabel", {
						Image = if changes.warning then Assets.Images.Icons.SyncWarning else Assets.Images.Icons.SyncSuccess,
						-- The gateway's green on the tick: synced, nothing to do.
						ImageColor3 = if changes.warning then style.Amber else theme.BrandColor,
						ImageTransparency = props.transparency,
						Size = UDim2.new(0, ICON, 0, ICON),
						LayoutOrder = 2,
						BackgroundTransparency = 1,
					}),
				}),
				Tip = e(Tooltip.Trigger, {
					text = if changes.warning then "Rojo could not apply some changes" else "Sync details",
				}),
			})
		else
			local text = if offline
				then ""
				elseif mode == "connecting" or mode == "syncing" then "Connecting…"
				else "Not syncing"
			right = e("TextLabel", {
				Text = text,
				FontFace = theme.Font.Thin,
				TextSize = theme.TextSize.Body,
				TextColor3 = theme.SubTextColor,
				TextTransparency = props.transparency,
				TextXAlignment = Enum.TextXAlignment.Right,
				Size = UDim2.new(0, 120, 1, 0),
				Position = UDim2.new(1, 0, 0, 0),
				AnchorPoint = Vector2.new(1, 0),
				BackgroundTransparency = 1,
			})
		end

		return e("Frame", {
			Size = UDim2.new(1, 0, 1, 0),
			BackgroundTransparency = 1,
			[Roact.Change.AbsoluteSize] = onSize,
		}, {
			Padding = e("UIPadding", {
				PaddingTop = UDim.new(0, 10),
				PaddingBottom = UDim.new(0, 4),
				PaddingLeft = UDim.new(0, style.Padding),
				PaddingRight = UDim.new(0, style.Padding),
			}),

			Header = e("Frame", {
				Size = UDim2.new(1, 0, 0, style.HeaderHeight),
				BackgroundTransparency = 1,
			}, {
				Brand = e(Header, { transparency = props.transparency, compact = narrow }),
				Status = right,
			}),

			List = e("ScrollingFrame", {
				Size = UDim2.new(1, 0, 1, -(style.HeaderHeight + 8)),
				Position = UDim2.new(0, 0, 0, style.HeaderHeight + 8),
				CanvasSize = UDim2.new(0, 0, 0, 0),
				AutomaticCanvasSize = Enum.AutomaticSize.Y,
				ScrollingDirection = Enum.ScrollingDirection.Y,
				ScrollBarThickness = 4,
				ScrollBarImageColor3 = theme.SubTextColor,
				BackgroundTransparency = 1,
				BorderSizePixel = 0,
			}, list),
		})
	end)
end

-- The page keeps its own width, so it can lay out for a narrow dock.
local ProjectsPage = Roact.Component:extend("GatewayProjectsPage")

function ProjectsPage:init()
	self:setState({ width = 0 })
	self.onSize = function(rbx)
		local width = rbx.AbsoluteSize.X
		if width ~= self.state.width then
			self:setState({ width = width })
		end
	end
end

function ProjectsPage:render()
	return render(self.props, self.state.width, self.onSize)
end

return ProjectsPage
