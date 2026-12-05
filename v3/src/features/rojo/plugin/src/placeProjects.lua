--[[
	Which managed projects belong to a place. The manager reports each
	project's servePlaceIds as `placeIds` (read from the project file, so
	stopped projects have them too); older managers only report them for
	running projects, as `server.expectedPlaceIds`.
]]

local placeProjects = {}

function placeProjects.placeIdsOf(project): { number }?
	if type(project.placeIds) == "table" then
		return project.placeIds
	end
	if type(project.server) == "table" and type(project.server.expectedPlaceIds) == "table" then
		return project.server.expectedPlaceIds
	end
	return nil
end

function placeProjects.targets(project, placeId: number): boolean
	local placeIds = placeProjects.placeIdsOf(project)
	if placeIds == nil then
		return false
	end
	for _, id in placeIds do
		if tonumber(id) == placeId then
			return true
		end
	end
	return false
end

function placeProjects.forPlace(projects, placeId: number)
	local matches = {}
	for _, project in projects do
		if placeProjects.targets(project, placeId) then
			table.insert(matches, project)
		end
	end
	return matches
end

return placeProjects
