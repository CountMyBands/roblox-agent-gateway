--[[
	The loader's host for the code it runs (Loader.lua; Main sets it): Studio
	objects kept for the whole session, and the swap to a new build. Without a
	loader (a test, or Rojo's own tooling) keep just creates, and nothing swaps.
]]

local PluginHost = {}

PluginHost.host = nil

function PluginHost.set(host)
	PluginHost.host = host
end

-- The object for key, made once per Studio session when a loader runs this
-- plugin. Answers it and whether the loader keeps it (then never Destroy it).
function PluginHost.keep(key: string, create: () -> any): (any, boolean)
	local host = PluginHost.host
	if host and host.keep then
		return host.keep(key, create), true
	end
	return create(), false
end

-- The loader's version (the plugin reports it), or nil when nothing can swap.
function PluginHost.loader(): number?
	local host = PluginHost.host
	return if host and host.swap then host.loader else nil
end

-- The build running now (the installed one, or the last swapped in), or nil without a loader.
function PluginHost.build(): string?
	local host = PluginHost.host
	return if host and host.build then host.build() else nil
end

-- The build this window could not swap in, or nil.
function PluginHost.failed(): string?
	local host = PluginHost.host
	return if host and host.failed then host.failed() else nil
end

function PluginHost.swap(bytes: string, build: string?): (boolean, string?)
	local host = PluginHost.host
	if not (host and host.swap) then
		return false, "this plugin has no loader"
	end
	return host.swap(bytes, build)
end

return PluginHost
