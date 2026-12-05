--[[
	The gateway panel's look in one place, so it can be restyled without
	touching the components: sizes, and the few colours on top of Studio's
	theme. Calm: grey when fine, Rojo red (theme.BrandColor) only for the
	Syncing pill of a sync in this window, amber only on the Move here that
	confirms a move.
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Plugin = Rojo.Plugin

local Assets = require(Plugin.Assets)

return {
	-- The Rojo "R" mark (the toolbar icon).
	RojoMark = Assets.Images.PluginButton,

	Padding = 12,
	RowGap = 8,
	RowPadding = 12,
	ButtonHeight = 24,
	LineHeight = 18,
	TitleHeight = 22,
	FooterHeight = 28,
	HeaderHeight = 32,
	SectionHeight = 22,
	InsetHeight = 28,
	Corner = 4,

	-- Rows that are not part of a decision fade while one is open.
	FadeWhileConfirming = 0.6,

	Amber = Color3.fromRGB(240, 178, 50),
	Offline = Color3.fromRGB(232, 110, 64),
}
