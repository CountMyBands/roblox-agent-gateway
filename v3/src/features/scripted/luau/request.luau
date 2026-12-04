-- Asks the harness to run suites: a JSON Request attribute on its folder.
local HttpService = game:GetService("HttpService")
local folder = game:GetService(__PROTOCOL_SERVICE__):FindFirstChild(__PROTOCOL_FOLDER__)
if not folder then return "ERROR no " .. __PROTOCOL_SERVICE__ .. "." .. __PROTOCOL_FOLDER__ end
folder:SetAttribute("Response", nil)
folder:SetAttribute("Request", HttpService:JSONEncode({ Id = __ID__, Target = "Suites", Names = __NAMES__ }))
return "SENT"
