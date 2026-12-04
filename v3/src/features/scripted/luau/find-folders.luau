-- The game's two harness folders: the one holding the server module and the
-- one holding the client module (they may be the same folder).
local function findFolders()
	local roots = {}
	for _, item in game:GetDescendants() do
		if item.Name == __HARNESS_FOLDER__ and item:IsA("Folder") then
			if (not roots.Server) and item:FindFirstChild(__SERVER_MODULE__) then roots.Server = item end
			if (not roots.Client) and item:FindFirstChild(__CLIENT_MODULE__) then roots.Client = item end
		end
	end
	return roots
end
