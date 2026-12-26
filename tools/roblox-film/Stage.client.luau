--!nonstrict
-- Roblox film stage: plays the clips of ReplicatedStorage.Clips one after another, each with its own camera and mood.
-- The picture says which clip and tick it shows: 16 squares (black 0, white 1: 5 bits clip, 10 bits tick, 1 parity bit)
-- between two magenta ones, from the top left corner; a third magenta square marks the bottom right corner.
local Lighting = game:GetService("Lighting")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local StarterGui = game:GetService("StarterGui")
local clips = require(ReplicatedStorage.Clips)
local player = Players.LocalPlayer
local CELL = 14

pcall(function() StarterGui:SetCoreGuiEnabled(Enum.CoreGuiType.All, false) end)
pcall(function() StarterGui:SetCore("TopbarEnabled", false) end)

local floor = Instance.new("Part")
floor.Name, floor.Anchored, floor.Size, floor.Position = "StageFloor", true, Vector3.new(1200, 1, 1200), Vector3.new(0, -0.5, 0)
floor.Parent = workspace
local bloom = Instance.new("BloomEffect")
bloom.Enabled = false
bloom.Parent = Lighting

-- The editor's exported frames have no floor either. Roblox's haze lightened the black walls.
local function plainRoom(color)
	floor.Parent, Lighting.FogColor = nil, color
	Lighting.ClockTime, Lighting.Brightness = 14.5, 3
	Lighting.Ambient, Lighting.OutdoorAmbient = Color3.fromRGB(70, 70, 70), Color3.fromRGB(70, 70, 70)
	bloom.Enabled = false
end

local MOODS = {
	-- A new Baseplate place.
	day = function()
		Lighting.ClockTime, Lighting.Brightness = 14.5, 3
		Lighting.Ambient, Lighting.OutdoorAmbient = Color3.fromRGB(70, 70, 70), Color3.fromRGB(70, 70, 70)
		floor.Color, floor.Material, bloom.Enabled = Color3.fromRGB(91, 93, 105), Enum.Material.Plastic, false
	end,
	-- A stylized arena on grass, with bloom.
	grass = function()
		Lighting.ClockTime, Lighting.Brightness = 15.8, 2.2
		Lighting.Ambient, Lighting.OutdoorAmbient = Color3.fromHex("#8078A8"), Color3.fromHex("#9C93C4")
		floor.Color, floor.Material = Color3.fromHex("#4E6B4A"), Enum.Material.Grass
		bloom.Enabled, bloom.Intensity, bloom.Size, bloom.Threshold = true, 0.35, 18, 1.8
	end,
	black = function() plainRoom(Color3.new()) end,
	dusk = function() plainRoom(Color3.fromHex("#333333")) end,
	light = function() plainRoom(Color3.fromHex("#B9BEC8")) end,
	-- The editor's own dark room.
	dark = function()
		Lighting.ClockTime, Lighting.Brightness = 0, 0
		Lighting.Ambient, Lighting.OutdoorAmbient = Color3.fromRGB(60, 60, 66), Color3.fromRGB(60, 60, 66)
		floor.Color, floor.Material, bloom.Enabled = Color3.fromRGB(32, 32, 40), Enum.Material.SmoothPlastic, false
	end,
}

local view, fov = CFrame.new(0, 10, 30), 45

-- Plain walls that cast no shadow: the sun still lights the effect, and nothing else is in the picture (hunt.mjs).
-- A Neon wall shows darker than its colour: #3B3B3B shows as the editor's #333333.
local walls, WALLS = Instance.new("Folder"), { black = Color3.new(), dusk = Color3.fromHex("#3B3B3B"), light = Color3.fromHex("#B9BEC8") }
for _, w in { { 0, 0, 1 }, { 0, 0, -1 }, { 1, 0, 0 }, { -1, 0, 0 }, { 0, 1, 0 }, { 0, -1, 0 } } do
	local side, wall = Vector3.new(w[1], w[2], w[3]), Instance.new("Part")
	wall.Anchored, wall.CastShadow, wall.Material, wall.Color = true, false, Enum.Material.Neon, Color3.new()
	wall.Size, wall.Position = Vector3.new(802, 802, 802) - side:Abs() * 800, side * 400
	wall.Parent = walls
end
RunService:BindToRenderStep("FilmCamera", Enum.RenderPriority.Last.Value, function()
	local camera = workspace.CurrentCamera
	camera.CameraType, camera.FieldOfView, camera.CFrame = Enum.CameraType.Scriptable, fov, view
end)

local gui = Instance.new("ScreenGui")
gui.IgnoreGuiInset, gui.ResetOnSpawn, gui.DisplayOrder = true, false, 100
gui.Parent = player:WaitForChild("PlayerGui")
local function square(position, anchor, color)
	local f = Instance.new("Frame")
	f.Size, f.Position, f.AnchorPoint, f.BackgroundColor3, f.BorderSizePixel = UDim2.fromOffset(CELL, CELL), position, anchor, color, 0
	f.Parent = gui
	return f
end
square(UDim2.fromOffset(0, 0), Vector2.zero, Color3.new(1, 0, 1))
square(UDim2.fromOffset(17 * CELL, 0), Vector2.zero, Color3.new(1, 0, 1))
square(UDim2.fromScale(1, 1), Vector2.one, Color3.new(1, 0, 1))
local cells = {}
for i = 1, 16 do cells[i] = square(UDim2.fromOffset(i * CELL, 0), Vector2.zero, Color3.new()) end
local function show(clip, tick)
	local value, ones = clip * 1024 + math.clamp(tick, 0, 1023), 0
	for i = 1, 15 do
		local bit = value // 2 ^ (15 - i) % 2
		ones += bit
		cells[i].BackgroundColor3 = if bit == 1 then Color3.new(1, 1, 1) else Color3.new()
	end
	cells[16].BackgroundColor3 = if ones % 2 == 1 then Color3.new(1, 1, 1) else Color3.new()
end

local lab = ReplicatedStorage:FindFirstChild("Lab")
local models = ReplicatedStorage:FindFirstChild("Models")
print("[FILM] LOADED")
if models then game:GetService("ContentProvider"):PreloadAsync(models:GetDescendants()) end
task.wait(3)
for index, clip in clips do
	floor.Parent, Lighting.FogColor = workspace, Color3.fromRGB(192, 192, 192)
	MOODS[clip.mood or "day"]()
	walls.Parent = if WALLS[clip.mood] then workspace else nil
	for _, wall in walls:GetChildren() do wall.Color = WALLS[clip.mood] or wall.Color end
	view, fov = CFrame.lookAt(Vector3.new(table.unpack(clip.cam)), Vector3.new(table.unpack(clip.look))), clip.fov or 45
	local folder = Instance.new("Folder")
	folder.Parent = workspace
	local play
	if clip.lab then
		play = function() require(lab)[clip.lab](folder) end
	else
		local model = models[clip.model]:Clone()
		model.Parent = folder
		local player_ = require(model:WaitForChild("EffectPlayer"))
		if player_.preload then player_.preload(model) end
		play = function() player_.play(model) end
	end
	task.wait(0.5)
	RunService.RenderStepped:Wait()
	local began = os.clock()
	local code = RunService.RenderStepped:Connect(function() show(index, math.floor((os.clock() - began) * 60)) end)
	local ok, problem = pcall(play)
	if not ok then print("[FILM] ERROR", clip.name, problem) end
	task.wait(clip.ticks / 60)
	code:Disconnect()
	show(0, 0)
	print("[FILM] CLIP", index, clip.name)
	folder:Destroy()
end
print("[FILM] DONE")
