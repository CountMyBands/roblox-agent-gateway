--@include find-folders
-- Runs the unit modules in Edit mode and answers the runner's JSON report.
local roots = findFolders()
local Runner = require(roots.Client[__RUNNER_MODULE__])
return Runner:Encode(Runner:RunUnits(roots.Server:FindFirstChild(__UNITS_FOLDER__), __FILTER__))
