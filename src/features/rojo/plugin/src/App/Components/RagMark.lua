--[[
	RAG's hub mark (dashboard/app-icon.svg), drawn with Frames so it needs no
	image asset: an uploaded image is refused in places whose owner may not
	use it ("User is not authorized to access Asset", a group's game), and a
	plugin can't load a local file. The SVG's 128 grid, scaled to `size`:
	a dark rounded tile, three white arms 120 degrees apart from (64, 68),
	46 long and 10 wide, with round ends, and the green gateway square (44,
	its 16 hole) on top.
	props: size, transparency, layoutOrder, position, anchorPoint
]]

local Rojo = script:FindFirstAncestor("Rojo")
local Packages = Rojo.Packages

local Roact = require(Packages.Roact)

local e = Roact.createElement

local TILE_TOP = Color3.fromHex("2C2F37")
local TILE_BOTTOM = Color3.fromHex("18191E")
local HOLE = Color3.fromHex("23252B")
local INK = Color3.fromHex("F1F1F2")
local GREEN = Color3.fromHex("34D399")

return function(props)
	local size = props.size or 24
	local k = size / 128
	local cx, cy = 64 * k, 68 * k
	local arm, width, dot = 46 * k, 10 * k, 20 * k
	local transparency = props.transparency

	local children = {
		Corner = e("UICorner", { CornerRadius = UDim.new(30 / 128, 0) }),
		Gradient = e("UIGradient", {
			Rotation = 90,
			Color = ColorSequence.new(TILE_TOP, TILE_BOTTOM),
		}),
		Stroke = e("UIStroke", {
			ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
			Color = Color3.new(1, 1, 1),
			Transparency = transparency:map(function(t)
				return t + (1 - t) * 0.88
			end),
		}),
	}
	-- The jack: up, down-right, down-left (Rotation turns a Frame about its centre, clockwise).
	for i, angle in { 0, 120, 240 } do
		local dx, dy = math.sin(math.rad(angle)), -math.cos(math.rad(angle))
		children["Arm" .. i] = e("Frame", {
			Size = UDim2.fromOffset(width, arm),
			Position = UDim2.fromOffset(cx + dx * arm / 2, cy + dy * arm / 2),
			AnchorPoint = Vector2.new(0.5, 0.5),
			Rotation = angle,
			BackgroundColor3 = INK,
			BackgroundTransparency = transparency,
			BorderSizePixel = 0,
			ZIndex = 2,
		})
		children["Dot" .. i] = e("Frame", {
			Size = UDim2.fromOffset(dot, dot),
			Position = UDim2.fromOffset(cx + dx * arm, cy + dy * arm),
			AnchorPoint = Vector2.new(0.5, 0.5),
			BackgroundColor3 = INK,
			BackgroundTransparency = transparency,
			BorderSizePixel = 0,
			ZIndex = 2,
		}, {
			Corner = e("UICorner", { CornerRadius = UDim.new(1, 0) }),
		})
	end
	-- The gateway: the green square with its hole, over the arms' meeting point.
	children.Gateway = e("Frame", {
		Size = UDim2.fromOffset(44 * k, 44 * k),
		Position = UDim2.fromOffset(cx, cy),
		AnchorPoint = Vector2.new(0.5, 0.5),
		BackgroundColor3 = GREEN,
		BackgroundTransparency = transparency,
		BorderSizePixel = 0,
		ZIndex = 3,
	}, {
		Corner = e("UICorner", { CornerRadius = UDim.new(3 / 44, 0) }),
		Hole = e("Frame", {
			Size = UDim2.fromScale(16 / 44, 16 / 44),
			Position = UDim2.fromScale(0.5, 0.5),
			AnchorPoint = Vector2.new(0.5, 0.5),
			BackgroundColor3 = HOLE,
			BackgroundTransparency = transparency,
			BorderSizePixel = 0,
			ZIndex = 4,
		}),
	})

	return e("Frame", {
		Size = UDim2.fromOffset(size, size),
		Position = props.position,
		AnchorPoint = props.anchorPoint,
		LayoutOrder = props.layoutOrder,
		BackgroundColor3 = Color3.new(1, 1, 1),
		BackgroundTransparency = transparency,
		BorderSizePixel = 0,
		ClipsDescendants = false,
	}, children)
end
