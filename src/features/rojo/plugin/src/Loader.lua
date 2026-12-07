--[[
	The plugin's loader: it runs the rest of the plugin from a tree it can
	replace, so a gateway update reaches an open Studio with no restart and no
	click (ROJO_GATEWAY_PLUGIN_SWAP).

	Studio loads a plugin file only when it starts, and a plugin can't turn on
	Studio's "Reload plugins on file changed" (Lua can't read or write it). So
	the entry script (init.server.lua) only starts this loader, and the loader
	runs Plugin.Main from the installed tree. Told to swap (the gateway's report
	answer, App), it:

	  1. deserializes the gateway's build (POST /api/plugin/code: the same
	     model an install writes, with no secret) with SerializationService
	  2. gives it this install's secret, port and machine (MACHINE_KEYS: the
	     secret never travels)
	  3. stops the running code (Main's stop: the panel unmounts and hands
	     over what it needs: the sync to reconnect, the window's stamp)
	  4. starts the new tree's Plugin.Main with that handoff; if it fails, the
	     old code starts again and the swap is reported as failed

	The toolbar, its button and the sound widget are kept across swaps
	(host.keep): Studio never lets a plugin make a toolbar button with the same
	id twice in one session, even after Destroy. Never in Play.

	This file is the one part a swap never replaces: changing it needs a
	restart, so it stays small. Loader.VERSION is what the plugin reports
	(Gateway.identity's swap): the gateway only asks a plugin that has it.
]]

local RunService = game:GetService("RunService")
local SerializationService = game:GetService("SerializationService")

local Loader = {}

Loader.VERSION = 1

-- This install's own GatewayConfig values, carried into every swapped-in tree.
local MACHINE_KEYS = { "SECRET", "PORT", "MACHINE" }

-- Runs a tree's Plugin.Main: answers its stop function, or nil and why.
local function run(main: ModuleScript, plugin: Plugin, host, handoff)
	local ok, result = pcall(function()
		return require(main)(plugin, host, handoff)
	end)
	if ok and type(result) == "function" then
		return result
	end
	return nil, if ok then "Plugin.Main did not answer a stop function" else tostring(result)
end

-- A deserialized build, checked and made ready to run: its Rojo root, or an error.
local function prepare(plugin: Plugin, bytes: string, installed)
	local objects = SerializationService:DeserializeInstancesAsync(buffer.fromstring(bytes))
	local root = objects[1]
	if #objects ~= 1 or root.Name ~= "Rojo" or not root:IsA("Folder") then
		error("the gateway's answer is not the plugin's model", 0)
	end
	local entry = root:FindFirstChild("Plugin")
	local main = entry and entry:FindFirstChild("Main")
	local config = entry and entry:FindFirstChild("GatewayConfig")
	if not (main and main:IsA("ModuleScript") and config and config:IsA("ModuleScript")) then
		error("the gateway's build has no Plugin.Main or GatewayConfig", 0)
	end
	-- Its scripts never run by themselves (only Main is required).
	for _, item in root:GetDescendants() do
		if item:IsA("BaseScript") then
			item.Enabled = false
		end
	end
	if entry:IsA("BaseScript") then
		entry.Enabled = false
	end
	-- Under the plugin, so its modules find it (Settings, soundPlayer: FindFirstAncestorWhichIsA("Plugin")).
	root.Parent = plugin
	local values = require(config)
	for _, key in MACHINE_KEYS do
		values[key] = installed[key]
	end
	return root, main
end

--[[
	Starts the plugin: entry is the installed Plugin script (its Main and
	GatewayConfig are children). Answers the host (tests and the probe use it).
]]
function Loader.start(plugin: Plugin, entry: Instance)
	local installed = require(entry:FindFirstChild("GatewayConfig"))
	local kept = {}
	local failed = {}
	local swapping = false
	local current

	local host = { loader = Loader.VERSION }

	-- One Studio object per key for the whole session (toolbar, button, widget).
	function host.keep(key: string, create: () -> any): any
		if kept[key] == nil then
			kept[key] = create()
		end
		return kept[key]
	end

	-- The build this window tried to swap in and could not (reported, so the gateway stops asking).
	function host.failed(): string?
		return failed.build
	end

	function host.build(): string?
		return current and current.build
	end

	-- Swaps in a new build. Answers true, or false and why.
	function host.swap(bytes: string, build: string?): (boolean, string?)
		if swapping then
			return false, "a swap is already running"
		end
		if RunService:IsRunning() then
			return false, "Studio is in Play"
		end
		if type(bytes) ~= "string" or #bytes == 0 then
			return false, "no code to swap in"
		end
		swapping = true
		local ok, root, main = pcall(prepare, plugin, bytes, installed)
		if not ok then
			swapping = false
			failed.build = build
			return false, tostring(root)
		end
		local okStop, handoff = pcall(current.stop, "swap")
		if not okStop then
			handoff = nil
		end
		local stop, why = run(main, plugin, host, handoff)
		if not stop then
			root:Destroy()
			-- The code that ran before starts again (its modules are loaded already).
			current.stop = run(current.main, plugin, host, handoff) or function() end
			swapping = false
			failed.build = build
			return false, why
		end
		local old = current
		current = { stop = stop, main = main, root = root, build = build }
		if old.root then
			old.root:Destroy()
		end
		swapping = false
		return true
	end

	local stop, why = run(entry:FindFirstChild("Main"), plugin, host, nil)
	if not stop then
		error(why, 0)
	end
	current = { stop = stop, main = entry:FindFirstChild("Main"), root = nil, build = installed.BUILD }

	plugin.Unloading:Connect(function()
		if current then
			pcall(current.stop, "unload")
		end
	end)

	return host
end

return Loader
