--[[
	What the plugin runs (Loader.lua runs it from the installed tree, or from a
	build it swapped in): mounts the panel and answers its stop function.

	host: the loader's (PluginHost: the toolbar, button and sound widget kept
	across swaps; the swap itself). handoff: what the code before it handed
	over when it stopped for a swap (App:handoff: the sync to reconnect, the
	window's stamp), or nil at Studio start.

	Modules load inside the function, after PluginHost knows the host: Settings
	and soundPlayer do their work when they load.
]]

return function(plugin: Plugin, host, handoff)
	local Rojo = script:FindFirstAncestor("Rojo")
	local PluginHost = require(script.Parent.PluginHost)
	PluginHost.set(host)

	local Log = require(Rojo.Packages.Log)
	local Roact = require(Rojo.Packages.Roact)
	local Settings = require(script.Parent.Settings)
	local App = require(script.Parent.App)

	Log.setLogLevelThunk(function()
		return Log.Level[Settings:get("logLevel")] or Log.Level.Info
	end)

	local app = nil
	local tree = Roact.mount(
		Roact.createElement(App, {
			plugin = plugin,
			handoff = handoff,
			register = function(component)
				app = component
			end,
		}),
		game:GetService("CoreGui"),
		"Gateway Rojo UI"
	)

	-- reason: "swap" (a new build takes over: answers the handoff) or "unload".
	return function(reason: string?)
		local given = nil
		if reason == "swap" and app ~= nil then
			local ok, result = pcall(function()
				return app:handoff()
			end)
			given = if ok then result else nil
		end
		Roact.unmount(tree)
		return given
	end
end
