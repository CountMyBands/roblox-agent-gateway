-- PLAYERS_CONNECTED: how many players the multi-client test's server has connected (joinCheck). Run in the
-- test's server Studio; a player's Studio that opened but never joined (it opened in Edit) is not counted.
return tostring(#game:GetService("Players"):GetPlayers())
