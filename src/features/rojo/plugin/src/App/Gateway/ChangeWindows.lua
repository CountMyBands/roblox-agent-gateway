--[[
	Rojo's "View changes" window and its string and table diff windows, opened
	from the panel's sync tick. Before 2026-12-07 the tick (and a Details button)
	swapped the whole panel to Rojo's stock Connected page, a second view of the
	same sync in another style (the owner: "why is it like the same thing as this
	view"). Now the panel stays one view and the changes float in Rojo's own
	window, as stock Rojo opens them from its connected page.

	props: open, onClose, patchData, patchTree, serveSession, transparency
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local StudioPluginGui = require(Plugin.App.Components.Studio.StudioPluginGui)
local Tooltip = require(Plugin.App.Components.Tooltip)
local StringDiffVisualizer = require(Plugin.App.Components.StringDiffVisualizer)
local TableDiffVisualizer = require(Plugin.App.Components.TableDiffVisualizer)
local Connected = require(Plugin.App.StatusPages.Connected)

local e = Roact.createElement

local ChangeWindows = Roact.Component:extend("GatewayChangeWindows")

function ChangeWindows:init()
	self:setState({ showingStringDiff = false, showingTableDiff = false, currentString = "", incomingString = "" })
end

local function floating(id, title, active, size, onClose, child, override)
	return e(StudioPluginGui, {
		id = id,
		title = title,
		active = active,
		isEphemeral = true,
		initDockState = Enum.InitialDockState.Float,
		overridePreviousState = override == true,
		floatingSize = size,
		minimumSize = Vector2.new(300, 250),
		zIndexBehavior = Enum.ZIndexBehavior.Sibling,
		onClose = onClose,
	}, {
		TooltipsProvider = e(Tooltip.Provider, nil, {
			Tooltips = e(Tooltip.Container, nil),
			Content = e("Frame", { Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1 }, { child }),
		}),
	})
end

function ChangeWindows:render()
	local props = self.props
	return Roact.createFragment({
		Changes = floating("Rojo_ChangesViewer", "View changes", props.open == true, Vector2.new(400, 500), props.onClose,
			e(Connected.ChangesViewer, {
				transparency = props.transparency,
				rendered = props.open == true,
				patchData = props.patchData,
				patchTree = props.patchTree,
				serveSession = props.serveSession,
				showStringDiff = function(currentString: string, incomingString: string)
					self:setState({ showingStringDiff = true, currentString = currentString, incomingString = incomingString })
				end,
				showTableDiff = function(oldTable, newTable)
					self:setState({ showingTableDiff = true, oldTable = oldTable, newTable = newTable })
				end,
				onBack = props.onClose,
			}), true),
		StringDiff = floating("Rojo_ConnectedStringDiff", "String diff", self.state.showingStringDiff, Vector2.new(500, 350),
			function()
				self:setState({ showingStringDiff = false })
			end,
			e(StringDiffVisualizer, {
				size = UDim2.new(1, -10, 1, -10),
				position = UDim2.new(0, 5, 0, 5),
				anchorPoint = Vector2.new(0, 0),
				transparency = props.transparency,
				currentString = self.state.currentString,
				incomingString = self.state.incomingString,
			})),
		TableDiff = floating("Rojo_ConnectedTableDiff", "Table diff", self.state.showingTableDiff, Vector2.new(500, 350),
			function()
				self:setState({ showingTableDiff = false })
			end,
			e(TableDiffVisualizer, {
				size = UDim2.new(1, -10, 1, -10),
				position = UDim2.new(0, 5, 0, 5),
				anchorPoint = Vector2.new(0, 0),
				transparency = props.transparency,
				oldTable = self.state.oldTable,
				newTable = self.state.newTable,
			})),
	})
end

return ChangeWindows
