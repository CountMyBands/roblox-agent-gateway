--[[
	This machine's gateway settings. The gateway writes this module into each
	machine's copy of the plugin when it installs it
	(features/rojo/plugin/model.js configSource): the port it finds the
	gateway's plugin API on from that machine, the machine's id, and the
	machine's own secret. What is here is the build's placeholder; the keys
	must stay the same as configSource's (a gateway test checks).
]]

return {
	PORT = 5871,
	MACHINE = "",
	SECRET = "",
	SECRET_HEADER = "x-rag-plugin-secret",
	VERSION = 2,
	FOLDER = "RobloxAgentGateway",
	NAME = "Gateway",
	REPORT_SECONDS = 3,
	AUTOMATION_VERSION = 3,
	AUTO_ACCEPT_PLACE_PROJECT = true,
}
