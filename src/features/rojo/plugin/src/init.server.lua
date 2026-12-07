-- The plugin's entry: the loader runs the rest (Loader.lua, Main.lua), so a
-- gateway update can swap the code in without a Studio restart.
if not plugin then
	return
end

require(script.Loader).start(plugin, script)
