--[[
	This machine's gateway settings. The gateway writes this module into each
	machine's copy of the plugin when it installs it
	(features/rojo/plugin/model.js configSource): the port it finds the
	gateway's plugin API on from that machine, the machine's id, and the
	machine's own secret, and the id of the build it was made from (BUILD: the
	plugin reports it, so the gateway can reinstall an older copy). What is here is the build's placeholder; the keys
	must stay the same as configSource's (a gateway test checks).
]]

return {
	PORT = 5871,
	MACHINE = "",
	SECRET = "",
	SECRET_HEADER = "x-rag-plugin-secret",
	SECRET_QUERY = "rag_plugin_secret",
	VERSION = 3,
	BUILD = "",
	FOLDER = "RobloxAgentGateway",
	NAME = "Gateway",
	REPORT_SECONDS = 3,
	AUTOMATION_VERSION = 4,
	AUTO_ACCEPT_PLACE_PROJECT = true,
}
