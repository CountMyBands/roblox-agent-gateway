--[[
	The gateway panel's one page, in stock Rojo 7.7.1's look and layout (the owner,
	2026-12-07: "i like the default rojo layout and look ... copy the default
	rojo look but adapt it for projects"). It is Rojo's connected page with a
	list where Rojo has its one card, the same on every window and in every
	state (no second "Details" page in another style):

	  header      Rojo's Header (RAG's mark, "RAG + Rojo", Rojo's version); on
	              the right, as Rojo: "20 seconds ago" and the sync tick (opens
	              Rojo's View changes window) while this window syncs, else
	              "Connecting…" or "Not syncing"
	  banner      only when this window's plugin needs something (out of date,
	              refused, a window the gateway can't name): one line in a
	              Rojo card and the one Rojo button that fixes it
	  projects    this place's projects, each a Rojo connected card that is a
	              button (ProjectButton): the synced one shows its address and
	              the tick; a tap on another syncs it there (Move here is
	              asked first when another window has it)
	  one line    only when a tap can't do anything here, or something failed:
	              one short grey line (never a paragraph while it syncs fine)
	  buttons     Rojo's TextButtons, right-aligned under the list as in Rojo:
	                syncing      Settings  Disconnect
	                connecting   Settings  Cancel
	                failed       Dismiss  Try again
	                moving       Cancel  Move here
	                offline      Settings  Try again
	                otherwise    Settings

	props (from App): status, projects, online, refused, banner, window, holds, pickOnly, note,
	confirmMove, syncingId, sessionId, errorMessage, patchData, address, transparency,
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
local TextButton = require(Plugin.App.Components.TextButton)
local BorderedContainer = require(Plugin.App.Components.BorderedContainer)
local ProjectButton = require(script.Parent.ProjectButton)
local style = require(script.Parent.style)

local e = Roact.createElement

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
		return "Only syncs into its own place"
	elseif string.find(lower, "couldn't connect", 1, true) or string.find(lower, "connectfailed", 1, true) then
		local machine = if project then style.machine(project.hostLabel or project.machine) else ""
		return if machine ~= "" then `Rojo isn't answering on {machine}` else "Rojo isn't answering"
	elseif string.find(lower, "timed out", 1, true) then
		return "Rojo took too long to answer"
	elseif string.find(lower, "protocol version", 1, true) then
		return "This Rojo server is a different version"
	end
	return string.match(text, "^[^\n]+") or text
end

-- One short line: the first sentence, the rest in its tooltip.
local function short(text: string?): string
	local s = tostring(text or "")
	return string.match(s, "^(.-[%.!?])%s") or string.match(s, "^[^\n]+") or s
end

local function addressOf(project, address)
	if address and address ~= "" then
		return address
	end
	if project.port then
		return `{project.host or "localhost"}:{project.port}`
	end
	return ""
end

-- "MacBook › Hollow Game copy"
local function windowName(holder)
	if holder == nil then
		return ""
	end
	return `{style.machine(holder.machineLabel or holder.machine)} › {holder.name or holder.studioId}`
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

local ProjectsPage = Roact.Component:extend("GatewayProjectsPage")

-- Under this width (Studio's default dock is 281) the header leaves out Rojo's version.
local NARROW = 360
-- How often "20 seconds ago" is redrawn, in seconds.
local TICK = 5

function ProjectsPage:init()
	-- said: what a tap on a project that can't sync here said (one line), until the state changes.
	self:setState({ said = Roact.None, width = 0, tick = 0 })
	self.onSize = function(rbx)
		local width = rbx.AbsoluteSize.X
		-- Deferred: the size can change while Roact renders, where setState is not allowed.
		task.defer(function()
			if width ~= self.state.width then
				self:setState({ width = width })
			end
		end)
	end
	self.ticker = task.spawn(function()
		while true do
			task.wait(TICK)
			if self.props.status == "Connected" then
				self:setState({ tick = os.clock() })
			end
		end
	end)
end

function ProjectsPage:willUnmount()
	if self.ticker then
		task.cancel(self.ticker)
		self.ticker = nil
	end
end

function ProjectsPage:didUpdate(previousProps)
	if self.state.said and previousProps.status ~= self.props.status then
		self:setState({ said = Roact.None })
	end
end

function ProjectsPage:render()
	local props = self.props
	local projects = props.projects or {}
	local status = props.status or "NotConnected"
	local refused = props.refused == true
	local offline = props.online == false and not refused
	local cantAct = props.online == false
	local confirming = findById(projects, props.confirmMove)
	local stopped = status == "NotConnected"

	-- The project this window syncs, connects or failed on.
	local active, mode = nil, nil
	if status == "Connecting" or status == "Error" then
		active = findById(projects, props.sessionId)
		mode = if status == "Connecting" then "connecting" else "failed"
	elseif not stopped then
		for _, project in projects do
			if project.action == "here" or (props.holds ~= nil and props.holds.id == project.id) then
				active, mode = project, "syncing"
				break
			end
		end
		if active == nil and status == "Connected" then
			mode = "syncing"
		end
	end
	local syncingFine = mode == "syncing"
		and not (props.patchData and props.patchData.unapplied and not PatchSet.isEmpty(props.patchData.unapplied))

	-- The synced one first, then this place's own, then the rest, as the gateway sent them.
	local list = {}
	if active then
		table.insert(list, active)
	end
	for _, project in projects do
		if project ~= active and project.placeMatches then
			table.insert(list, project)
		end
	end
	for _, project in projects do
		if project ~= active and not project.placeMatches then
			table.insert(list, project)
		end
	end

	local function tap(project)
		if cantAct or confirming then
			return
		end
		if project == active then
			if mode == "syncing" then
				props.onDetails()
			elseif mode == "failed" and not placeRefused(props.errorMessage) then
				props.onTryAgain(project)
			end
			return
		end
		if props.pickOnly then
			self:setState({ said = "Syncs here are picked on the RAG dashboard" })
		elseif project.action == "sync" then
			self:setState({ said = Roact.None })
			props.onSync(project)
		elseif project.action == "move" then
			self:setState({ said = Roact.None })
			props.onAskMove(project)
		else
			self:setState({ said = short(project.why) or "It can't sync here" })
		end
	end

	return Theme.with(function(theme)
		local children = {}
		local order = 0
		local function put(key, element)
			order += 1
			children[key] = element
		end

		-- Header, as Rojo's connected page: brand on the left, the last sync on the right.
		local right
		if mode == "syncing" and props.patchData and props.patchData.timestamp then
			local warning = not syncingFine
			local color = if warning then theme.Diff.Warning else theme.Header.VersionColor
			right = e("TextButton", {
				Text = "",
				AutoButtonColor = false,
				BackgroundTransparency = 1,
				Size = UDim2.new(0, 0, 1, 0),
				AutomaticSize = Enum.AutomaticSize.X,
				Position = UDim2.new(1, -5, 0.5, 0),
				AnchorPoint = Vector2.new(1, 0.5),
				[Roact.Event.Activated] = props.onDetails,
			}, {
				Tooltip = e(Tooltip.Trigger, { text = "View changes" }),
				Layout = e("UIListLayout", {
					FillDirection = Enum.FillDirection.Horizontal,
					VerticalAlignment = Enum.VerticalAlignment.Center,
					SortOrder = Enum.SortOrder.LayoutOrder,
					Padding = UDim.new(0, 5),
				}),
				Ago = e("TextLabel", {
					Text = timeUtil.elapsedToText(math.max(0, DateTime.now().UnixTimestamp - props.patchData.timestamp)),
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
					Image = if warning then Assets.Images.Icons.SyncWarning else Assets.Images.Icons.SyncSuccess,
					ImageColor3 = color,
					ImageTransparency = props.transparency,
					Size = UDim2.new(0, 24, 0, 24),
					LayoutOrder = 2,
					BackgroundTransparency = 1,
				}),
			})
		else
			right = e("TextLabel", {
				Text = if offline then "" elseif mode == "connecting" then "Connecting…" else "Not syncing",
				FontFace = theme.Font.Thin,
				TextSize = theme.TextSize.Body,
				TextColor3 = theme.Header.VersionColor,
				TextTransparency = props.transparency,
				TextXAlignment = Enum.TextXAlignment.Right,
				Size = UDim2.new(0, 120, 1, 0),
				Position = UDim2.new(1, -5, 0, 0),
				AnchorPoint = Vector2.new(1, 0),
				BackgroundTransparency = 1,
			})
		end
		put("Heading", e("Frame", {
			BackgroundTransparency = 1,
			Size = UDim2.new(1, 0, 0, 32),
			LayoutOrder = order + 1,
		}, {
			Header = e(Header, { transparency = props.transparency, compact = self.state.width > 0 and self.state.width < NARROW }),
			Status = right,
		}))

		-- The banner: this window's plugin needs something; one line and the one button.
		local banner = props.banner
		if banner then
			put("Banner", e(BorderedContainer, {
				transparency = props.transparency,
				size = UDim2.new(1, 0, 0, 70),
				layoutOrder = order + 1,
			}, {
				Text = e("TextLabel", {
					Text = banner.text,
					FontFace = theme.Font.Main,
					TextSize = theme.TextSize.Medium,
					TextColor3 = theme.TextColor,
					TextTransparency = props.transparency,
					TextWrapped = true,
					TextXAlignment = Enum.TextXAlignment.Left,
					Size = UDim2.new(1, 0, 1, 0),
					BackgroundTransparency = 1,
				}, {
					Tip = if banner.tip then e(Tooltip.Trigger, { text = banner.tip }) else nil,
				}),
				Padding = e("UIPadding", {
					PaddingLeft = UDim.new(0, 17),
					PaddingRight = UDim.new(0, 15),
				}),
			}))
		end

		-- The projects, each a Rojo card that is a button.
		for _, project in list do
			local current = project == active
			-- The synced one: its address in code, as Rojo's card. The rest: the machine that hosts it, in plain words.
			local line, code, color, dim = style.machine(project.hostLabel or project.machine), false, nil, false
			if current and mode == "syncing" then
				line, code = addressOf(project, props.address), true
			elseif current and mode == "connecting" then
				line, code = "Connecting…", false
			elseif current and mode == "failed" then
				line, code, color = plainError(props.errorMessage, project), false, theme.Button.Danger.Enabled.TextColor
			elseif confirming == project then
				line, code = `Move here? It stops in {windowName(project.holder)}`, false
			elseif not current and project.action == "move" and project.holder then
				line, code = `In {windowName(project.holder)}`, false
			elseif not current and (project.action == "none" or props.pickOnly) then
				dim = true
			end
			put("P_" .. project.id, e(ProjectButton, {
				project = project,
				line = line,
				lineIsCode = code,
				lineColor = color,
				current = current and mode == "syncing",
				dim = dim or (confirming ~= nil and confirming ~= project),
				onClick = tap,
				layoutOrder = order + 1,
				transparency = props.transparency,
			}))
		end

		-- One short grey line, only when there is something to say.
		local said = self.state.said
		local noteText = nil
		if offline then
			noteText = "Can't reach the gateway"
		elseif said then
			noteText = said
		elseif props.pickOnly and mode ~= "syncing" then
			-- A machine whose syncs are picked on the dashboard (Second PC): say so up front, in one line.
			noteText = "Syncs here are picked on the RAG dashboard"
		elseif props.note and props.note.text and not syncingFine and not refused then
			noteText = short(props.note.text)
		elseif #list == 0 and props.online then
			noteText = "No project for this place"
		end
		if noteText then
			put("Line", e("TextLabel", {
				Text = noteText,
				FontFace = theme.Font.Main,
				TextSize = theme.TextSize.Body,
				TextColor3 = theme.SubTextColor,
				TextTransparency = props.transparency,
				TextXAlignment = Enum.TextXAlignment.Left,
				TextTruncate = Enum.TextTruncate.AtEnd,
				Size = UDim2.new(1, 0, 0, theme.TextSize.Body + 4),
				LayoutOrder = order + 1,
				BackgroundTransparency = 1,
			}, {
				Tip = if props.note and props.note.text and noteText ~= props.note.text
					then e(Tooltip.Trigger, { text = props.note.text })
					else nil,
			}))
		end

		-- Rojo's buttons, right-aligned under the list.
		local buttons = {
			Layout = e("UIListLayout", {
				HorizontalAlignment = Enum.HorizontalAlignment.Right,
				FillDirection = Enum.FillDirection.Horizontal,
				SortOrder = Enum.SortOrder.LayoutOrder,
				Padding = UDim.new(0, 10),
				-- A narrow dock: what doesn't fit goes on the next line, never cut off.
				Wraps = true,
			}),
		}
		local n = 0
		local function button(key, text, buttonStyle, onClick, tip)
			n += 1
			-- No enabled prop: Rojo's TextButton reads it the other way round (true draws it greyed), and its own pages leave it out.
			buttons[key] = e(TextButton, {
				text = text,
				style = buttonStyle,
				transparency = props.transparency,
				layoutOrder = n,
				onClick = onClick,
			}, {
				Tip = if tip then e(Tooltip.Trigger, { text = tip }) else nil,
			})
		end
		if confirming then
			button("Cancel", "Cancel", "Bordered", props.onCancelMove)
			button("Move", "Move here", "Solid", function()
				props.onMove(confirming)
			end, if confirming.holder and confirming.holder.userStudio then "Stops your own window there" else nil)
		elseif mode == "failed" then
			button("Dismiss", "Dismiss", "Bordered", props.onDismissError)
			if active and not cantAct and not placeRefused(props.errorMessage) then
				button("TryAgain", "Try again", "Solid", function()
					props.onTryAgain(active)
				end)
			end
		else
			button("Settings", "Settings", "Bordered", props.onNavigateSettings, "View and modify plugin settings")
			if mode == "syncing" then
				button("Disconnect", "Disconnect", "Danger", props.onDisconnect, "Stop syncing in this window")
			elseif mode == "connecting" then
				button("Cancel", "Cancel", "Bordered", props.onDisconnect)
			end
			if offline then
				button("Retry", "Try again", "Solid", props.onRetry, "Ask the gateway again")
			elseif banner and banner.button then
				button("Fix", banner.button, "Solid", banner.onClick, banner.tip)
			end
		end
		put("Buttons", e("Frame", {
			Size = UDim2.new(1, 0, 0, 34),
			AutomaticSize = Enum.AutomaticSize.Y,
			LayoutOrder = order + 1,
			BackgroundTransparency = 1,
			ZIndex = 2,
		}, buttons))

		children.Layout = e("UIListLayout", {
			FillDirection = Enum.FillDirection.Vertical,
			SortOrder = Enum.SortOrder.LayoutOrder,
			Padding = UDim.new(0, 10),
		})
		children.Padding = e("UIPadding", {
			PaddingTop = UDim.new(0, 12),
			PaddingBottom = UDim.new(0, 12),
			PaddingLeft = UDim.new(0, 20),
			PaddingRight = UDim.new(0, 20),
		})

		return e("ScrollingFrame", {
			Size = UDim2.new(1, 0, 1, 0),
			CanvasSize = UDim2.new(0, 0, 0, 0),
			AutomaticCanvasSize = Enum.AutomaticSize.Y,
			ScrollingDirection = Enum.ScrollingDirection.Y,
			ScrollBarThickness = 4,
			ScrollBarImageColor3 = theme.SubTextColor,
			BackgroundTransparency = 1,
			BorderSizePixel = 0,
			[Roact.Change.AbsoluteSize] = self.onSize,
		}, children)
	end)
end

return ProjectsPage
