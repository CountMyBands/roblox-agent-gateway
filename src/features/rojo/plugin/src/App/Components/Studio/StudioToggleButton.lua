local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local Dictionary = require(Plugin.Dictionary)

local StudioToolbarContext = require(script.Parent.StudioToolbarContext)
local PluginHost = require(Plugin.PluginHost)

local e = Roact.createElement

local StudioToggleButton = Roact.Component:extend("StudioToggleButton")

StudioToggleButton.defaultProps = {
	enabled = true,
	active = false,
}

function StudioToggleButton:init()
	-- Studio never makes a button with the same id twice in one session, even after Destroy: a loader keeps it
	-- across swaps, and the new code takes it over (its state set again here).
	local button, kept = PluginHost.keep("button:" .. self.props.name, function()
		return self.props.toolbar:CreateButton(self.props.name, self.props.tooltip, self.props.icon, self.props.text)
	end)

	self.clicked = button.Click:Connect(function()
		if self.props.onClick then
			self.props.onClick()
		end
	end)

	button.ClickableWhenViewportHidden = true
	if kept then
		button.Icon = self.props.icon
		button.Enabled = self.props.enabled
		button:SetActive(self.props.active)
	end

	self.button = button
	self.kept = kept
end

function StudioToggleButton:render()
	return nil
end

function StudioToggleButton:didUpdate(lastProps)
	if self.props.enabled ~= lastProps.enabled then
		self.button.Enabled = self.props.enabled
	end

	if self.props.icon ~= lastProps.icon then
		self.button.Icon = self.props.icon
	end

	if self.props.active ~= lastProps.active then
		self.button:SetActive(self.props.active)
	end
end

function StudioToggleButton:willUnmount()
	self.clicked:Disconnect()
	if not self.kept then
		self.button:Destroy()
	end
end

local function StudioToggleButtonWrapper(props)
	return e(StudioToolbarContext.Consumer, {
		render = function(toolbar)
			return e(
				StudioToggleButton,
				Dictionary.merge(props, {
					toolbar = toolbar,
				})
			)
		end,
	})
end

return StudioToggleButtonWrapper
