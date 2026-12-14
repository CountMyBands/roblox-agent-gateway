--[[
	Runs the gateway plugin's own AutomationApi:syncOnce (src/features/rojo/plugin/src/App/AutomationApi.lua) under
	Lune, in a pretend test copy (PlaceId 0), against a project list the hub answered (POST /api/plugin/projects).
	Only what lies outside the plugin's checks is stood in for: Studio's services, the plugin's other modules, and the
	Rojo session itself (its syncOnce answers at once). The plugin's lookup (findProject), its place check (copyOf), its
	running check and the address it picks are its own code.

	lune run sync-once.luau <AutomationApi.lua> <answer.json> <query> <copyOf> <host> <port>
	Prints one JSON line: { ok, error?, result?, baseUrl?, placeId? }.
]]
local fs = require("@lune/fs")
local luau = require("@lune/luau")
local process = require("@lune/process")
local serde = require("@lune/serde")

local sourcePath, answerPath, query, copyOf, host, port = table.unpack(process.args)
local answer = serde.decode("json", fs.readFile(answerPath))

local seen = {}

-- The plugin's modules, by the path it requires them at (script:FindFirstAncestor("Rojo").Plugin.Config...).
local modules = {
	["Rojo.Packages.Log"] = { trace = function() end, info = function() end, warn = function() end },
	["Rojo.Packages.Http"] = { Error = { Kind = { ConnectFailed = "ConnectFailed" } } },
	["Rojo.Plugin.Config"] = { managerUrl = "http://localhost" },
	["Rojo.Plugin.GatewayConfig"] = { FOLDER = "RobloxAgentGateway", AUTOMATION_VERSION = 5 },
	["Rojo.Plugin.Gateway"] = {
		startProject = function()
			error("the test copy's sync asked the gateway to start a project", 0)
		end,
	},
	["Rojo.Plugin.ApiContext"] = {
		new = function(baseUrl, options)
			seen.baseUrl = baseUrl
			seen.placeId = options and options.placeId
			return {}
		end,
	},
	["Rojo.Plugin.ServeSession"] = {
		new = function()
			return {
				syncOnce = function()
					return {
						timeout = function()
							return {
								await = function()
									return true, { projectName = "build", added = 1, updated = 0, removed = 0, unapplied = 0 }
								end,
							}
						end,
					}
				end,
			}
		end,
	},
}

local function node(path)
	return setmetatable({ __path = path }, {
		__index = function(self, key)
			return node(self.__path .. "." .. key)
		end,
	})
end

local env = {
	game = {
		PlaceId = 0,
		GetService = function()
			return {}
		end,
	},
	script = {
		FindFirstAncestor = function(_, name)
			return node(name)
		end,
	},
	require = function(m)
		return modules[m.__path] or error(`no stand-in for {m.__path}`)
	end,
	DateTime = {
		now = function()
			return { UnixTimestampMillis = os.time() * 1000 }
		end,
	},
}

local AutomationApi = luau.load(fs.readFile(sourcePath), { debugName = "AutomationApi", environment = env })()

-- The app's project list (App:fetchManagedProjects) resolves to the hub's answer.
local app = {
	serveSession = nil,
	fetchManagedProjects = function()
		return {
			await = function()
				return true, answer.projects
			end,
		}
	end,
}
local api = setmetatable({ __app = app, __syncingOnce = false }, AutomationApi)

local ok, result = pcall(api.syncOnce, api, query, {
	start = false,
	timeout = 30,
	host = host,
	port = tonumber(port),
	copyOf = tonumber(copyOf),
})
print(serde.encode("json", {
	ok = ok,
	error = if ok then nil else tostring(result),
	result = if ok then result else nil,
	baseUrl = seen.baseUrl,
	placeId = seen.placeId,
}))
