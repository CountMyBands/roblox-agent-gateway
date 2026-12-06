--[[
	The gateway panel's look in one place, so it can be restyled without
	touching the components: sizes, the few colours on top of Studio's theme,
	and the plain words for a machine. Calm: grey when fine, the gateway's
	green (theme.BrandColor, the dashboard's --accent) on the brand mark, the
	sync tick and the one button to act on (Sync, Try again); Disconnect
	tinted like the dashboard's .btn.danger; amber only on the Move here that
	confirms a move.
]]

return {
	Padding = 14,
	RowGap = 8,
	RowPadding = 12,
	ButtonHeight = 28,
	ActionHeight = 32,
	LineHeight = 18,
	TitleHeight = 22,
	HeaderHeight = 32,
	SectionHeight = 22,
	InsetHeight = 28,
	Corner = 6,

	-- Rows that are not part of a decision fade while one is open.
	FadeWhileConfirming = 0.6,

	Amber = Color3.fromRGB(245, 184, 61),
	-- The dashboard's --critical: something is broken, or Disconnect.
	Critical = Color3.fromRGB(255, 106, 61),

	-- "Windows PC (local)" -> "Windows PC": the panel says where in plain words.
	machine = function(label: string?): string
		local plain = string.gsub(label or "", "%s*%b()%s*$", "")
		return plain
	end,
}
