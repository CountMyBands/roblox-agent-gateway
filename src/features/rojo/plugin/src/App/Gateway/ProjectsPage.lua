--[[
	The gateway panel's one page, in stock Rojo 7.7.1's look and layout (the owner,
	2026-12-07: "i like the default rojo layout and look ... copy the default
	rojo look but adapt it for projects"). It is Rojo's connected page with
	Rojo cards where Rojo has its one card, the same on every window:

	  header      Rojo's Header (RAG's mark, "RAG + Rojo", Rojo's version); on
	              the right, as Rojo: "20 seconds ago" and the sync tick (opens
	              Rojo's View changes window) while this window syncs, else
	              "Connecting…" or "Not syncing"
	  banner      only when this window's plugin needs something (out of date,
	              refused, a window the gateway can't name): a Rojo card with
	              the one button that fixes it inside
	  cards       the owner, 2026-12-07: "you shouldnt be able to get to projects if
	              your connected, you should only see the connected thing until
	              you disconnect then it goes to projects and then you can click
	              a project to connect to it":
	                syncing      only that project's card    [Disconnect]
	                connecting   only that project's card    [Cancel]
	                failed       only that project's card    [Dismiss] [Try again]
	                otherwise    this place's projects, each [Connect]; one
	                             another window has is [Move here] and asks first: "Move here? It
	                             stops in …" [Cancel] [Move here]; one that can't
	                             sync here is dim and says why, with no button
	  one line    a short grey line only when there is something to say
	  bottom      Settings, alone, in every state (the owner: "the only button on
	              the bottom should be the settings button")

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
local RojoCard = require(script.Parent.RojoCard)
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

-- "Plugin out of date. Restart Studio to update" -> the card's name and its line.
local function splitBanner(text: string?): (string, string?)
	local s = tostring(text or "")
	local title, rest = string.match(s, "^(.-)%.%s+(.+)$")
	if title then
		return title, rest
	end
	return s, nil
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

-- Under this width (Studio's default dock is 281) the header leaves out Rojo's version
-- and says the last sync short ("42s ago"), so it never runs into "RAG + Rojo".
local NARROW = 360
-- How often "20 seconds ago" is redrawn, in seconds.
local TICK = 5
-- The page's padding on each side: a card is the page's width less twice this.
local SIDE = 20

function ProjectsPage:init()
	self:setState({ width = 0, tick = 0 })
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
		if status == "Connected" then
			mode = "syncing"
			active = active or findById(projects, props.sessionId)
		end
	end
	local syncingFine = mode == "syncing"
		and not (props.patchData and props.patchData.unapplied and not PatchSet.isEmpty(props.patchData.unapplied))

	-- Not syncing: this place's own projects first, then the rest, as the gateway sent them.
	local list = {}
	if mode == nil then
		for _, project in projects do
			if project.placeMatches then
				table.insert(list, project)
			end
		end
		for _, project in projects do
			if not project.placeMatches then
				table.insert(list, project)
			end
		end
	end

	local cardWidth = if self.state.width > 0 then self.state.width - SIDE * 2 else 0

	return Theme.with(function(theme)
		local children = {}
		local order = 0
		local function put(key, element)
			order += 1
			children[key] = element
		end
		local function card(key, cardProps)
			cardProps.width = cardWidth
			cardProps.transparency = props.transparency
			cardProps.layoutOrder = order + 1
			put(key, e(RojoCard, cardProps))
		end

		-- Header, as Rojo's connected page: brand on the left, the last sync on the right.
		local narrow = self.state.width > 0 and self.state.width < NARROW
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
					Text = (if narrow then timeUtil.elapsedToShortText else timeUtil.elapsedToText)(
						math.max(0, DateTime.now().UnixTimestamp - props.patchData.timestamp)
					),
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
			Header = e(Header, { transparency = props.transparency, compact = narrow }),
			Status = right,
		}))

		-- The banner: this window's plugin needs something; a Rojo card with the one button inside.
		local banner = props.banner
		if banner then
			local title, line = splitBanner(banner.text)
			card("Banner", {
				title = title,
				line = line,
				wrap = true,
				tip = banner.tip,
				buttons = if banner.button
					then { { key = "Fix", text = banner.button, style = "Solid", onClick = banner.onClick, tip = banner.tip } }
					else nil,
			})
		end

		if offline then
			card("Offline", {
				title = "Can't reach the gateway",
				line = "Is the RAG app running?",
				buttons = { { key = "Retry", text = "Try again", style = "Solid", onClick = props.onRetry, tip = "Ask the gateway again" } },
			})
		elseif mode == "syncing" then
			-- Syncing: only this project's card, Disconnect inside it. The rest come back after Disconnect.
			card("Active", {
				title = if active then active.name or active.id else "Rojo",
				titleIcon = if active then Assets.Images.Facts.Game else nil,
				line = if active then addressOf(active, props.address) else props.address,
				lineIcon = Assets.Images.Facts.Address,
				lineIsCode = true,
				buttons = { { key = "Disconnect", text = "Disconnect", style = "Danger", onClick = props.onDisconnect, tip = "Stop syncing in this window" } },
			})
		elseif mode == "connecting" then
			card("Active", {
				title = if active then active.name or active.id else "Rojo",
				titleIcon = if active then Assets.Images.Facts.Game else nil,
				line = "Connecting…",
				buttons = { { key = "Cancel", text = "Cancel", style = "Bordered", onClick = props.onDisconnect } },
			})
		elseif mode == "failed" then
			local buttons = { { key = "Dismiss", text = "Dismiss", style = "Bordered", onClick = props.onDismissError } }
			if active and not cantAct and not placeRefused(props.errorMessage) then
				table.insert(buttons, {
					key = "TryAgain",
					text = "Try again",
					style = "Solid",
					onClick = function()
						props.onTryAgain(active)
					end,
				})
			end
			card("Active", {
				title = if active then active.name or active.id else "Rojo",
				titleIcon = if active then Assets.Images.Facts.Game else nil,
				line = plainError(props.errorMessage, active),
				lineColor = theme.Button.Danger.Enabled.TextColor,
				-- What failed is read whole: it wraps, and the buttons go under it.
				wrap = true,
				tip = props.errorMessage,
				buttons = buttons,
			})
		else
			-- Not syncing: this place's projects, each with a Connect button inside.
			for _, project in list do
				local line, tip, buttons, dim = style.machine(project.hostLabel or project.machine), nil, nil, false
				-- The line's icon: the machine Rojo runs on, or a window when it names one; none for a reason.
				local lineIcon = Assets.Images.Facts.Machine
				-- The Move here question is read whole: it wraps, and its buttons go under it.
				local wrap = confirming == project
				if confirming == project then
					line = `Move here? It stops in {windowName(project.holder)}`
					lineIcon = Assets.Images.Facts.Window
					buttons = {
						{ key = "Cancel", text = "Cancel", style = "Bordered", onClick = props.onCancelMove },
						{
							key = "Move",
							text = "Move here",
							style = "Solid",
							onClick = function()
								props.onMove(confirming)
							end,
						},
					}
				elseif confirming or cantAct then
					dim = confirming ~= nil
				elseif props.pickOnly then
					dim = true
				elseif project.action == "sync" or project.action == "here" then
					buttons = {
						{
							key = "Connect",
							text = "Connect",
							style = "Solid",
							onClick = function()
								props.onSync(project)
							end,
						},
					}
				elseif project.action == "move" then
					if project.holder then
						line = `In {windowName(project.holder)}`
						lineIcon = Assets.Images.Facts.Window
					end
					buttons = {
						{
							-- Another window has it: a grey Move here (the owner 2026-12-07), still asked first.
							key = "AskMove",
							text = "Move here",
							style = "Bordered",
							onClick = function()
								props.onAskMove(project)
							end,
							tip = "Another window has it: asks before moving it here",
						},
					}
				else
					-- Can't sync here: dim, why in one line, no button.
					line, tip, dim = short(project.why), project.why, true
					lineIcon = nil
					if line == "" then
						line = "Can't sync here"
					end
				end
				card("P_" .. project.id, {
					title = project.name or project.id,
					titleIcon = Assets.Images.Facts.Game,
					line = line,
					lineIcon = lineIcon,
					wrap = wrap,
					tip = tip,
					dim = dim,
					buttons = buttons,
				})
			end
		end

		-- One short grey line, only when there is something to say.
		local noteText = nil
		if offline then
			noteText = nil
		elseif props.pickOnly and mode ~= "syncing" then
			-- A machine whose syncs are picked on the dashboard (a pick-only machine): say so up front, in one line.
			noteText = "Syncs here are picked on the RAG dashboard"
		elseif props.note and props.note.text and not syncingFine and not refused then
			noteText = short(props.note.text)
		elseif mode == nil and #list == 0 and props.online then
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

		-- The bottom row: Settings, alone, in every state.
		put("Buttons", e("Frame", {
			Size = UDim2.new(1, 0, 0, 34),
			LayoutOrder = order + 1,
			BackgroundTransparency = 1,
			ZIndex = 2,
		}, {
			Layout = e("UIListLayout", {
				HorizontalAlignment = Enum.HorizontalAlignment.Right,
				FillDirection = Enum.FillDirection.Horizontal,
				SortOrder = Enum.SortOrder.LayoutOrder,
			}),
			-- No enabled prop: Rojo's TextButton reads it the other way round (true draws it greyed), and its own pages leave it out.
			Settings = e(TextButton, {
				text = "Settings",
				style = "Bordered",
				transparency = props.transparency,
				layoutOrder = 1,
				onClick = props.onNavigateSettings,
			}, {
				Tip = e(Tooltip.Trigger, { text = "View and modify plugin settings" }),
			}),
		}))

		children.Layout = e("UIListLayout", {
			FillDirection = Enum.FillDirection.Vertical,
			SortOrder = Enum.SortOrder.LayoutOrder,
			Padding = UDim.new(0, 10),
		})
		children.Padding = e("UIPadding", {
			PaddingTop = UDim.new(0, 12),
			PaddingBottom = UDim.new(0, 12),
			PaddingLeft = UDim.new(0, SIDE),
			PaddingRight = UDim.new(0, SIDE),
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
