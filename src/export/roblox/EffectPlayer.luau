--!nonstrict
-- EffectPlayer: replays an exported VFX effect (see EffectData) on native ParticleEmitters, Beams and PointLights.
-- Timeline is 60 ticks/s; all positions in EffectData are origin-relative studs.
--
--   local player = EffectPlayer.play(model, origin?, { loop = true })
--   player.stop()
--
-- Aiming (retargeting): pass options.source (Vector3 or CFrame, the caster) and options.target (Vector3, the hit
-- point). The effect is stretched along its authored Source->Target line to reach the target and rotated to face it
-- (sizes, widths and heights unchanged). options.speed (studs/s) or options.travelTime (s) retimes the projectile
-- flight; without them the authored speed is kept, so a farther target takes proportionally longer. Everything after
-- the arrival (impact, sparks, lights) shifts with it.
--
-- The returned handle also has setTarget(position) (follow a moving target) and hit(position?) (the projectile
-- really hit: jump to the impact now, where it happened).
--
-- options.scale (default 1) resizes the effect for your game (particle sizes, speeds, spread, beam/trail widths,
-- light range, offsets across the aim line); the Source->Target reach still follows source/target.
--
-- Recolouring: options.color (Color3) turns every coloured part of the effect to that hue, keeping each part's own
-- saturation and brightness (white-hot cores stay white; an effect that is all white or grey is tinted as a whole; a
-- white or grey color takes the colour out); options.hueShift (degrees) instead turns every hue by the
-- same amount, so multicoloured effects keep their variety. Both work on any clone and can change between plays.
-- Without them the model's own settings apply (Studio Properties, no code): the VfxColor Color3Value (white = the
-- authored colours) and the VfxHueShift NumberValue (degrees).
--
-- options.cameraShake (default 1) scales the effect's camera shake, 0 turns it off.
--
-- EffectPlayer.create(...) returns the same object plus update(dt) / isDone() so a host can drive time itself
-- (used by tools/roblox-check.mjs); options.onEmit(emitter, count) is called for every :Emit.

local RunService = game:GetService("RunService")

local TICK_RATE = 60
-- Roblox drops what is thinner than a pixel. A hairline is drawn this many pixels wide where it is seen (this many studs
-- on the server, which has no camera), and as much fainter as it got wider, down to a share that still shows.
local HAIRLINE_PIXELS, HAIRLINE_STUDS, HAIRLINE_LEAST = 2.5, 0.12, 0.4
local BEAMS_AHEAD = 12
local DASH_GAP = 0.2
-- The Neon copy sits this much outside its piece: at the same size the two surfaces flicker through each other.
local SHINE_SCALE = 1.03
-- How far the glow reaches each way from a piece's middle, as a share of its length.
local GLOW_REACH = 0.62
-- A ribbon that turns less than about 37 degrees at a point (cosine) is a curve; more is a kink of a lightning bolt.
local SMOOTH_TURN = 0.8

-- Metres from the effect to the camera: the full shake up to the first, none from the second on.
local SHAKE_FULL, SHAKE_NONE = 20, 60

local EffectPlayer = {}
local shakeCount = 0
-- model -> its running player. Two plays on one model would move and restore the same Parts against each other.
local playing = setmetatable({}, { __mode = "k" })

-- The rotation a Part was exported with, relative to the pivot. Kept on the Part: after an aimed play it stands turned,
-- and the next play would have added its own turn to that.
local function restRotation(part: BasePart, pivot: CFrame): CFrame
	local kept = part:GetAttribute("VfxRestRotation")
	if typeof(kept) ~= "CFrame" then
		kept = pivot:ToObjectSpace(part.CFrame).Rotation
		part:SetAttribute("VfxRestRotation", kept)
	end
	return kept
end

local function evalKeys(keys, t)
	-- keys: { {tick, value}, ... } ascending; linear between keys, held outside.
	local n = #keys
	if t <= keys[1][1] then
		return keys[1][2]
	end
	if t >= keys[n][1] then
		return keys[n][2]
	end
	local lo, hi = 1, n
	while hi - lo > 1 do
		local mid = (lo + hi) // 2
		if keys[mid][1] <= t then
			lo = mid
		else
			hi = mid
		end
	end
	local a, b = keys[lo], keys[lo + 1]
	return a[2] + (b[2] - a[2]) * ((t - a[1]) / (b[1] - a[1]))
end

-- Hundreds of ribbon pieces are set every frame, and setting a property costs far more than looking up what it was.
local function set(b, prop: string, value)
	if b[prop] ~= value then
		b[prop] = value
		b.beam[prop] = value
	end
end

local function scaleSequence(seq, s)
	local out = {}
	for i, k in ipairs(seq.Keypoints) do
		out[i] = NumberSequenceKeypoint.new(k.Time, k.Value * s, k.Envelope * s)
	end
	return NumberSequence.new(out)
end

local function buildColor(flat, recolor)
	local out = {}
	for i = 1, #flat, 4 do
		local c = Color3.new(flat[i + 1], flat[i + 2], flat[i + 3])
		out[#out + 1] = ColorSequenceKeypoint.new(flat[i], if recolor then recolor(c) else c)
	end
	return ColorSequence.new(out)
end

-- options.color / options.hueShift -> a Color3 mapper (nil = keep the authored colours).
-- `plain` = the whole effect is white or grey: then the colour tints it, as nothing else would show the choice.
local function makeRecolor(opts, plain: boolean?)
	local target, shift = opts.color, opts.hueShift
	if not target and not (shift and shift ~= 0) then
		return nil
	end
	local th = if target then (target:ToHSV()) else nil
	return function(c: Color3): Color3
		local h, s, v = c:ToHSV()
		if s < 0.08 then
			-- white / grey parts of a coloured effect (hot cores, smoke) keep their look
			return if plain and target then Color3.new(c.R * target.R, c.G * target.G, c.B * target.B) else c
		end
		if target and select(2, target:ToHSV()) < 0.08 then
			return Color3.fromHSV(h, 0, v) -- white and grey have no hue of their own; taken as one it came out red
		end
		h = if th then th else (h + shift / 360) % 1
		return Color3.fromHSV(h, s, v)
	end
end

-- Recolours instance property `prop` from its authored value (kept in an attribute, so replays and clones never
-- compound a shift); with no recolor the authored value is restored.
local function applyRecolor(inst: Instance, prop: string, recolor)
	local attr = "VfxBase" .. prop
	local base = inst:GetAttribute(attr)
	if base == nil then
		base = (inst :: any)[prop]
		inst:SetAttribute(attr, base)
	end
	if typeof(base) == "ColorSequence" then
		if recolor then
			local out = {}
			for i, kp in ipairs(base.Keypoints) do
				out[i] = ColorSequenceKeypoint.new(kp.Time, recolor(kp.Value))
			end
			base = ColorSequence.new(out)
		end
	elseif typeof(base) == "Color3" and recolor then
		base = recolor(base)
	end
	(inst :: any)[prop] = base
end

local function buildNumbers(flat)
	local out = {}
	for i = 1, #flat, 3 do
		out[#out + 1] = NumberSequenceKeypoint.new(flat[i], flat[i + 1], flat[i + 2])
	end
	return NumberSequence.new(out)
end

local function lerpFlat(a, b, f)
	if #a ~= #b or f <= 0 then
		return a
	end
	local out = table.create(#a)
	for i = 1, #a do
		-- index 1 of every stride is the key time: identical across frames, so lerping it is harmless.
		out[i] = a[i] + (b[i] - a[i]) * f
	end
	return out
end

export type Options = {
	loop: boolean?,
	onEmit: ((ParticleEmitter, number) -> ())?,
	source: (Vector3 | CFrame)?,
	target: Vector3?,
	speed: number?,
	travelTime: number?,
	scale: number?,
	color: Color3?,
	hueShift: number?,
	cameraShake: number?,
}

-- Right-handed frame (forward, up, side) around a direction; up follows +Y unless the direction is near vertical.
local function frameOf(dir: Vector3): (Vector3, Vector3, Vector3)
	local u = dir.Unit
	local ref = if math.abs(u.Y) < 0.95 then Vector3.yAxis else Vector3.xAxis
	local w = u:Cross(ref).Unit
	return u, w:Cross(u), w
end

-- The rotation turning a Part's Top (a ParticleEmitter's emission direction) along a direction of any length.
local function topAlong(dir: Vector3): CFrame
	local up = dir.Unit
	local right = up:Cross(Vector3.zAxis)
	if right.Magnitude < 1e-3 then
		right = up:Cross(Vector3.xAxis)
	end
	return CFrame.fromMatrix(Vector3.zero, right.Unit, up)
end

function EffectPlayer.create(model: Model, origin: CFrame?, options: Options?)
	local opts = options or {}
	if playing[model] then
		playing[model].stop()
	end
	-- A model cloned in the middle of a play brings that play's ribbons and pieces along, frozen.
	for _, name in { "_BeamRig", "_MeshRig" } do
		local stale = model:FindFirstChild(name)
		if stale then
			stale:Destroy()
		end
	end
	local leftovers = model:FindFirstChild("Emitters")
	for _, part in if leftovers then leftovers:GetChildren() else {} do
		if (part:GetAttribute("VfxUntil") or math.huge) < os.clock() then
			part:Destroy()
		end
	end
	-- EffectData: JSON in a StringValue (older exports: a ModuleScript returning the same table).
	local dataInst = model:FindFirstChild("EffectData")
	local data = if dataInst and dataInst:IsA("StringValue")
		then game:GetService("HttpService"):JSONDecode(dataInst.Value)
		else require(dataInst)
	local pivot = model:GetPivot()
	local originCF = origin or pivot
	local duration = data.durationTicks
	local onEmit = opts.onEmit
	local tint = { color = opts.color, hueShift = opts.hueShift }
	if tint.color == nil and tint.hueShift == nil then
		local cv = model:FindFirstChild("VfxColor")
		if cv and cv:IsA("Color3Value") then
			local _, s = cv.Value:ToHSV()
			if s >= 0.08 then
				tint.color = cv.Value
			end
		end
		local hv = model:FindFirstChild("VfxHueShift")
		if hv and hv:IsA("ValueBase") and type((hv :: any).Value) == "number" and (hv :: any).Value ~= 0 then
			tint.hueShift = (hv :: any).Value
		end
	end
	local recolor = makeRecolor(tint, data.plain)

	-- Space: authored origin-relative studs -> world. Default = the origin CFrame; with a target, the Source->Target
	-- line is stretched onto the runtime source->target and the effect is rotated to face it.
	local k = if opts.scale and opts.scale > 0 then opts.scale else 1
	-- Model:ScaleTo (Studio's Scale tool) resizes the instances but not EffectData: what is read from data takes both.
	local K = k * model:GetScale()
	local toWorld: (Vector3) -> Vector3 = function(p)
		return originCF * (p * K)
	end
	local worldRot: CFrame = originCF.Rotation
	local stretch = 1
	local anchors = data.anchors
	local Sa = anchors and Vector3.new(anchors.source[1], anchors.source[2], anchors.source[3])
	local Ta = anchors and Vector3.new(anchors.target[1], anchors.target[2], anchors.target[3])
	local runSource: Vector3? = nil
	-- Maps the authored Source->Target line onto runSource->t (called again by setTarget / hit).
	local function aimAt(t: Vector3)
		if not (Sa and Ta and runSource) then
			return
		end
		local s = runSource
		local D = Ta - Sa
		local runDir = t - s
		if D.Magnitude <= 1e-3 or runDir.Magnitude <= 1e-3 then
			return
		end
		local ua, upa, wa = frameOf(D)
		local v, upr, wr = frameOf(runDir)
		stretch = runDir.Magnitude / D.Magnitude
		toWorld = function(p)
			local d = p - Sa
			return s + v * (d:Dot(ua) * stretch) + (upr * d:Dot(upa) + wr * d:Dot(wa)) * K
		end
		worldRot = CFrame.fromMatrix(Vector3.zero, v, upr, wr) * CFrame.fromMatrix(Vector3.zero, ua, upa, wa):Inverse()
	end
	if opts.target and anchors then
		local src = opts.source
		runSource = if typeof(src) == "CFrame" then src.Position elseif typeof(src) == "Vector3" then src else originCF * Sa
		aimAt(opts.target)
	end

	-- Time: the flight [start, start + travel) is retimed; later ticks shift by the difference.
	local flightStart, flightA, flightR = 0, 0, 0
	if data.travel and data.travel.travelTicks > 0 then
		flightStart, flightA = data.travel.startTick, data.travel.travelTicks
		flightR = flightA * stretch
		if opts.target and opts.speed and opts.speed > 0 and anchors then
			flightR = (Ta - Sa).Magnitude * stretch / opts.speed * TICK_RATE
		elseif opts.travelTime and opts.travelTime > 0 then
			flightR = opts.travelTime * TICK_RATE
		end
		flightR = math.max(1, flightR)
	end
	local runDuration = duration + (flightR - flightA)
	local function authoredAt(n: number): number
		if flightA <= 0 or n <= flightStart then
			return n
		elseif n < flightStart + flightR then
			return flightStart + (n - flightStart) * flightA / flightR
		end
		return n - (flightR - flightA)
	end

	local emittersFolder = model:FindFirstChild("Emitters")
	local beamsFolder = model:FindFirstChild("Beams")
	local lightsFolder = model:FindFirstChild("Lights")

	local rig = Instance.new("Part")
	rig.Name = "_BeamRig"
	rig.Anchored = true
	rig.CanCollide = false
	rig.CanTouch = false
	rig.CanQuery = false
	rig.Transparency = 1
	rig.Size = Vector3.new(0.1, 0.1, 0.1)
	rig.CFrame = CFrame.identity -- Beam attachments are placed in world space (toWorld).
	rig.Parent = model

	local emitters = {}
	local maxLifetime = 0
	for _, d in ipairs(data.emitters) do
		local part = emittersFolder and emittersFolder:FindFirstChild(d.name)
		local em = part and part:FindFirstChildOfClass("ParticleEmitter")
		if part and em then
			-- A coloured sheet (an orange flame) cannot be tinted another hue: a recoloured copy swaps to its grey
			-- variant and multiplies the sheet's own hue into the colour before recolouring it.
			-- EffectData grey = { grey texture, r, g, b, original texture }; a colourway copy already holds the grey one.
			local emRecolor = recolor
			if d.grey then
				em.Texture = if recolor then d.grey[1] else d.grey[5]
				if recolor then
					local hr, hg, hb = d.grey[2], d.grey[3], d.grey[4]
					emRecolor = function(c: Color3): Color3
						return recolor(Color3.new(c.R * hr, c.G * hg, c.B * hb))
					end
				end
			end
			applyRecolor(em, "Color", emRecolor)
			local rest = restRotation(part, pivot)
			local s = {
				d = d,
				part = part,
				em = em,
				recolor = emRecolor,
				rot = rest,
				homeRot = rest,
				home = Vector3.new(d.pos[1], d.pos[2], d.pos[3]),
				baseSpeed = if k ~= 1 then NumberRange.new(em.Speed.Min * k, em.Speed.Max * k) else em.Speed,
				baseLife = em.Lifetime,
				baseSize = if k ~= 1 then scaleSequence(em.Size, k) else em.Size,
				baseAccel = em.Acceleration * k,
				baseDrag = em.Drag,
				baseColor = em.Color,
				baseTransparency = em.Transparency,
				own = { Speed = em.Speed, Size = em.Size, Lifetime = em.Lifetime, Acceleration = em.Acceleration, Drag = em.Drag, Transparency = em.Transparency, Color = em.Color },
				ownPartSize = part.Size,
				copies = {},
			}
			local lifeScale = 1
			if d.tracks and d.tracks.LifetimeScale then
				for _, k in ipairs(d.tracks.LifetimeScale) do
					lifeScale = math.max(lifeScale, k[2])
				end
			end
			maxLifetime = math.max(maxLifetime, s.baseLife.Max * lifeScale)
			if k ~= 1 then
				part.Size = part.Size * k
			end
			table.insert(emitters, s)
		end
	end

	local beamLayers = {}
	local beamByName = {}
	for _, d in ipairs(data.beams or {}) do
		beamByName[d.name] = d
	end
	for _, d in ipairs(data.beams or {}) do
		local folder = beamsFolder and beamsFolder:FindFirstChild(d.name)
		local template = folder and folder:FindFirstChildOfClass("Beam")
		if template then
			applyRecolor(template, "Color", recolor)
			-- Layers sharing a bolt (d.src) read the root layer's frames with widths x d.ratio.
			local root = (d.src and beamByName[d.src]) or d
			local frames = root.frames or {}
			local fullIdx, nextFull = {}, {}
			local last = 0
			for i, fr in ipairs(frames) do
				if type(fr[2]) == "table" then
					last = i
				end
				fullIdx[i] = last
			end
			local nxt = 0
			for i = #frames, 1, -1 do
				nextFull[i] = nxt
				if type(frames[i][2]) == "table" then
					nxt = i
				end
			end
			table.insert(beamLayers, {
				d = d,
				template = template,
				pool = {},
				used = 0,
				key = nil,
				frames = frames,
				fullIdx = fullIdx,
				nextFull = nextFull,
				ratio = d.ratio or 1,
				interp = root.interpolate == true or d.interpolate == true,
			})
		end
	end

	local lights = {}
	for _, d in ipairs(data.lights or {}) do
		local part = lightsFolder and lightsFolder:FindFirstChild(d.name)
		local light = part and part:FindFirstChildOfClass("PointLight")
		if part and light then
			applyRecolor(light, "Color", recolor)
			local range = light.Range
			if k ~= 1 then
				light.Range = math.min(60, light.Range * k)
			end
			table.insert(lights, {
				d = d,
				part = part,
				light = light,
				range = range,
				rot = restRotation(part, pivot),
				home = Vector3.new(d.pos[1], d.pos[2], d.pos[3]),
			})
		end
	end

	local trailsFolder = model:FindFirstChild("Trails")
	local trails = {}
	for _, d in ipairs(data.trails or {}) do
		local part = trailsFolder and trailsFolder:FindFirstChild(d.name)
		local trail = part and part:FindFirstChildOfClass("Trail")
		if part and trail then
			applyRecolor(trail, "Color", recolor)
			if k ~= 1 then
				for _, att in ipairs(part:GetChildren()) do
					if att:IsA("Attachment") then
						att.Position = att.Position * k
					end
				end
			end
			table.insert(trails, { d = d, part = part, trail = trail, brightness = trail.Brightness, rot = restRotation(part, pivot), home = Vector3.new(d.pos[1], d.pos[2], d.pos[3]) })
			maxLifetime = math.max(maxLifetime, trail.Lifetime)
		end
	end

	-- Mesh particles (rocks, crystals...): a pool of cloned template Parts per layer, moved along baked frames.
	local meshesFolder = model:FindFirstChild("Meshes")
	local meshRig = Instance.new("Folder")
	meshRig.Name = "_MeshRig"
	meshRig.Parent = model
	local meshLayers = {}
	for _, d in ipairs(data.meshes or {}) do
		local template = meshesFolder and meshesFolder:FindFirstChild(d.name)
		if template and template:IsA("BasePart") then
			applyRecolor(template, "Color", recolor)
			for _, extra in { "Glow", "Shine" } do
				local x = template:FindFirstChild(extra)
				if x then
					applyRecolor(x, "Color", recolor)
				end
			end
			table.insert(meshLayers, {
				d = d,
				template = template,
				stride = d.stride,
				varies = d.stride > 10,
				dressed = d.shine ~= nil or d.glow ~= nil,
				baseTransparency = d.transparency or 0,
				free = {},
				active = {},
				nextI = 1,
			})
		end
	end

	local player = {}
	local elapsed = 0
	local age = 0 -- like elapsed, but a loop does not start it again
	local phase = "run" -- run | tail | done
	local stopped = false
	local connection = nil
	-- Declared before cleanup(): declared below it, cleanup saw a global nil and every play left its ScreenGui behind.
	local flashGui: ScreenGui? = nil
	local flashFrame: Frame? = nil
	local shakeNow: { number }? = nil

	local function placePart(s, p)
		s.part.CFrame = CFrame.new(toWorld(p)) * worldRot * s.rot
	end

	-- Sparse per-tick paths: between two consecutive-tick entries the position is blended by the fractional tick
	-- (a retimed, slowed flight glides instead of stepping).
	local function pathAt(path, i: number, a: number): Vector3?
		local e = path[i - 1]
		if not e then
			return nil
		end
		local p = Vector3.new(e[2], e[3], e[4])
		local n = path[i]
		if n and n[1] - e[1] == 1 and a > e[1] then
			local f = math.min(1, a - e[1])
			p = p:Lerp(Vector3.new(n[2], n[3], n[4]), f)
		end
		return p
	end

	local function releaseMesh(layer, piece)
		local part = piece.part
		piece.part = nil
		if part then
			part.Parent = nil
			table.insert(layer.free, part)
		end
	end

	local function releaseAllMeshes()
		for _, layer in ipairs(meshLayers) do
			for _, piece in ipairs(layer.active) do
				releaseMesh(layer, piece)
			end
			table.clear(layer.active)
		end
	end

	local function resetState()
		elapsed = 0
		phase = "run"
		releaseAllMeshes()
		for _, layer in ipairs(meshLayers) do
			layer.nextI = 1
		end
		for _, s in ipairs(emitters) do
			local em = s.em
			em.Rate = 0
			em.Speed = s.baseSpeed
			em.Lifetime = s.baseLife
			em.Size = s.baseSize
			em.Acceleration = s.baseAccel
			em.Drag = s.baseDrag
			em.Color = s.baseColor
			em.Transparency = s.baseTransparency
			s.rateI, s.burstI, s.pathI, s.cfI, s.aimI = 1, 1, 1, 1, 1
			s.applied = {}
			s.cfKey = nil
			s.pos, s.rot = s.home, s.homeRot
			placePart(s, s.pos)
		end
		for _, layer in ipairs(beamLayers) do
			layer.key = nil
			for _, b in ipairs(layer.pool) do
				set(b, "Enabled", false)
			end
			layer.used = 0
		end
		for _, l in ipairs(lights) do
			l.light.Brightness = 0
			l.brightI, l.pathI = 1, 1
			l.pos = l.home
			placePart(l, l.pos)
		end
		for _, t in ipairs(trails) do
			t.trail.Enabled = false
			t.trail.Brightness = t.brightness
			t.pathI, t.gainI = 1, 1
			t.pos = t.home
			placePart(t, t.pos)
			t.trail:Clear()
		end
		rig.CFrame = CFrame.identity
	end

	local function getBeam(layer, index)
		local b = layer.pool[index]
		if b then
			return b
		end
		local a0 = Instance.new("Attachment")
		local a1 = Instance.new("Attachment")
		a0.Parent = rig
		a1.Parent = rig
		local beam = layer.template:Clone()
		beam.Name = layer.d.name
		beam.Attachment0 = a0
		beam.Attachment1 = a1
		beam.Enabled = false
		beam.Parent = rig
		b = { beam = beam, a0 = a0, a1 = a1, alpha = -1, Enabled = false }
		layer.pool[index] = b
		return b
	end

	-- A bolt of a few hundred ribbons built in the frame it strikes froze the picture for a quarter of a second, so they
	-- are built a few at a time from the first frame on.
	local unbuilt = {}
	for _, layer in ipairs(beamLayers) do
		for _, frame in ipairs(layer.frames) do
			if type(frame[2]) == "table" and #frame[2] > 0 then
				table.insert(unbuilt, { layer = layer, needed = frame[1] })
				break
			end
		end
	end
	table.sort(unbuilt, function(x, y)
		return x.needed < y.needed
	end)
	local function buildAhead(tick, ticksPerFrame)
		-- As many as it takes for every layer to be ready when it starts, spread over the frames until then.
		local due, waiting = BEAMS_AHEAD, 0
		for _, u in ipairs(unbuilt) do
			waiting += math.max(0, (u.layer.d.maxSegments or 0) - #u.layer.pool)
			due = math.max(due, math.ceil(waiting / math.max(1, (u.needed - tick) / math.max(1, ticksPerFrame))))
		end
		while due > 0 and unbuilt[1] do
			local layer = unbuilt[1].layer
			if #layer.pool < (layer.d.maxSegments or 0) then
				getBeam(layer, #layer.pool + 1)
				due -= 1
			else
				table.remove(unbuilt, 1)
			end
		end
	end

	local function decode(path)
		-- path = { alpha, "x y z w x y z w ...", decoded? }
		local pts = path[3]
		if not pts then
			pts = {}
			for token in string.gmatch(path[2], "%S+") do
				pts[#pts + 1] = tonumber(token)
			end
			path[3] = pts
		end
		return pts
	end

	local function sameShape(pa, pb)
		if #pa ~= #pb then
			return false
		end
		for i = 1, #pa do
			if #decode(pa[i]) ~= #decode(pb[i]) then
				return false
			end
		end
		return true
	end

	local function hideLayer(layer)
		for i = 1, layer.used do
			local b = layer.pool[i]
			if b then
				set(b, "Enabled", false)
			end
		end
		layer.used = 0
	end

	-- Roblox turns every Beam to the camera by itself, which opened a notch at each corner (rings like gears, water with
	-- kinks), so neighbouring pieces of a ribbon get one shared edge instead. At point i: the direction both pieces take
	-- there (nil where each keeps its own: an end or a sharp corner) and whether the ribbon bends on smoothly.
	local function bend(points, n: number, i: number): (Vector3?, boolean)
		local at = points[i]
		local closed = n > 3 and (points[1] - points[n]).Magnitude < 0.05
		local before = if i > 1 then points[i - 1] elseif closed then points[n - 1] else nil
		local after = if i < n then points[i + 1] elseif closed then points[2] else nil
		if before and after then
			local a, b = at - before, after - at
			if a.Magnitude > 1e-4 and b.Magnitude > 1e-4 then
				local turn = a.Unit:Dot(b.Unit)
				-- Rounded points often make exactly a right angle; a limit of 0 joined it or not by where the effect stood.
				return if turn > 0.05 then (a.Unit + b.Unit).Unit else nil, turn > SMOOTH_TURN
			end
		end
		return nil, true
	end

	-- An Attachment at `at` for a ribbon running along `dir` that faces `up`. Seen end on, any side does.
	local function edge(at: Vector3, dir: Vector3, up: Vector3): CFrame
		local side = dir:Cross(up)
		if side.Magnitude < 1e-3 then
			side = dir:Cross(if math.abs(dir.X) < 0.9 then Vector3.xAxis else Vector3.zAxis)
		end
		return CFrame.fromMatrix(at, dir, side.Unit)
	end

	local function updateBeams(layer, tick)
		local frames = layer.frames
		if #frames == 0 then
			return
		end
		-- last frame with frame.tick <= tick
		local idx = 0
		local lo, hi = 1, #frames
		if frames[1][1] <= tick then
			while lo < hi do
				local mid = (lo + hi + 1) // 2
				if frames[mid][1] <= tick then
					lo = mid
				else
					hi = mid - 1
				end
			end
			idx = lo
		end
		local key = if layer.interp then tick else idx
		-- Layer opacity over time (alphaTrack: [tick, multiplier] steps of a driven or keyframed opacity).
		local am = 1
		local track = layer.d.alphaTrack
		if track then
			for i = 1, #track do
				if track[i][1] <= tick then
					am = track[i][2]
				else
					break
				end
			end
		end
		-- Only a client has a camera to turn ribbons to; played on the server they keep Roblox's own facing.
		local camera = if RunService:IsClient() and not layer.d.flat then workspace.CurrentCamera else nil
		local eye = if camera then camera.CFrame.Position else nil
		-- Studs that HAIRLINE_PIXELS cover, for every stud away from the camera.
		-- While the game window opens its height reads 1, which made ribbons 80 studs wide.
		local pixel = if camera and camera.ViewportSize.Y > 1 then 2 * math.tan(math.rad(camera.FieldOfView / 2)) / camera.ViewportSize.Y * HAIRLINE_PIXELS else 0
		if key == layer.key and am == layer.am and not layer.d.dash and (not eye or layer.used == 0 or (layer.eye and (eye - layer.eye).Magnitude < 0.5)) then
			return
		end
		layer.eye = eye
		layer.key = key
		layer.am = am
		local a = if idx > 0 then layer.fullIdx[idx] else 0
		if a == 0 then
			hideLayer(layer)
			return
		end
		local frame = frames[idx]
		local scale = 1
		if frame[2] == false then
			scale = frame[3]
		end
		local A = frames[a]
		local pathsA = A[2]
		local pathsB, f = nil, 0
		if layer.interp then
			local nb = layer.nextFull[a]
			if nb and nb > 0 and tick > A[1] then
				local B = frames[nb]
				if A[3] == nil then
					A[3] = sameShape(pathsA, B[2])
				end
				if A[3] then
					pathsB = B[2]
					f = math.min(1, (tick - A[1]) / (B[1] - A[1]))
				end
			end
		end
		local wmul = scale * layer.ratio * K
		local baseT = layer.d.transparency
		local seg = 0
		for pi, pa in ipairs(pathsA) do
			local ptsA = decode(pa)
			local pb = pathsB and pathsB[pi]
			local ptsB = pb and decode(pb)
			local alpha = pa[1]
			if pb then
				alpha = alpha + (pb[1] - alpha) * f
			end
			alpha *= am
			local n = #ptsA // 4
			local function pos(o)
				if ptsB then
					return Vector3.new(
						ptsA[o + 1] + (ptsB[o + 1] - ptsA[o + 1]) * f,
						ptsA[o + 2] + (ptsB[o + 2] - ptsA[o + 2]) * f,
						ptsA[o + 3] + (ptsB[o + 3] - ptsA[o + 3]) * f
					)
				end
				return Vector3.new(ptsA[o + 1], ptsA[o + 2], ptsA[o + 3])
			end
			local function width(o)
				local w = ptsA[o + 4]
				if ptsB then
					w = w + (ptsB[o + 4] - w) * f
				end
				return w * wmul
			end
			local points = table.create(n)
			for i = 1, n do
				points[i] = toWorld(pos((i - 1) * 4))
			end
			-- How wide a dashed ribbon is at each point: its dashes travel along it.
			local dash, shown = layer.d.dash, nil
			if dash then
				local length, steps = 0, #dash.widths
				shown = table.create(n)
				for i = 1, n do
					length += if i > 1 then (points[i] - points[i - 1]).Magnitude / K else 0
					local at = (length / dash.tile + dash.scroll * tick / TICK_RATE) % 1 * steps - 0.5
					local before = math.floor(at)
					local a, b = dash.widths[before % steps + 1], dash.widths[(before + 1) % steps + 1]
					shown[i] = a + (b - a) * (at - before)
				end
			end
			-- On the server nobody knows where the camera is: Roblox turns the pieces, which still bend into each other.
			local unseen, up = not eye and not layer.d.flat, worldRot.UpVector
			local known, dir1, smooth1, frame1 = false, nil, true, nil -- where the last piece ended
			local nextW = width(0)
			for i = 1, n - 1 do
				seg += 1
				local b = getBeam(layer, seg)
				local from, to = points[i], points[i + 1]
				local w0, w1 = nextW, width(i * 4)
				nextW = w1
				-- An end that tapers to nothing (exactly 0) still comes to a point.
				local thinnest, wide, shows = if eye then (eye - from).Magnitude * pixel else HAIRLINE_STUDS, math.max(w0, w1), alpha
				if wide < thinnest and wide > 0 then
					shows *= math.max(HAIRLINE_LEAST, math.ceil(wide / thinnest * 10) / 10)
				end
				w0 = if w0 > 0 then math.max(w0, thinnest) else 0
				w1 = if w1 > 0 then math.max(w1, thinnest) else 0
				if shown then
					w0, w1 = w0 * shown[i], w1 * shown[i + 1]
				end
				local span = to - from
				if span.Magnitude > 1e-4 then
					local chord = span.Unit
					if not known then
						dir1, smooth1 = bend(points, n, i)
						frame1 = dir1 and edge(from, dir1, if eye then (eye - from).Unit else up)
					end
					local dir0, smooth0, frame0 = dir1, smooth1, frame1
					local facing = if eye then (eye - to).Unit else up
					dir1, smooth1 = bend(points, n, i + 1)
					frame1 = dir1 and edge(to, dir1, facing)
					known = true
					local start = if dir0 then frame0 else edge(from, chord, if eye then (eye - from).Unit else up)
					local stop = if dir1 then frame1 else edge(to, chord, facing)
					b.a0.CFrame, b.a1.CFrame = start, stop
					set(b, "CurveSize0", if smooth0 then span.Magnitude / 3 else 0)
					set(b, "CurveSize1", if smooth1 then span.Magnitude / 3 else 0)
					set(b, "FaceCamera", unseen)
					if dir0 and frame0 then
						w0 /= math.max(0.7, dir0:Dot(chord))
					end
					if dir1 and frame1 then
						w1 /= math.max(0.7, dir1:Dot(chord))
					end
				else
					known = false
					b.a0.Position, b.a1.Position = from, to
				end
				set(b, "Width0", w0)
				set(b, "Width1", w1)
				if b.alpha ~= shows then
					b.alpha = shows
					b.beam.Transparency = NumberSequence.new(1 - (1 - baseT) * shows)
				end
				set(b, "Enabled", not shown or math.max(shown[i], shown[i + 1]) > DASH_GAP)
			end
		end
		for i = seg + 1, layer.used do
			local b = layer.pool[i]
			if b then
				set(b, "Enabled", false)
			end
		end
		layer.used = seg
	end

	local function hideBeams()
		for _, layer in ipairs(beamLayers) do
			for _, b in ipairs(layer.pool) do
				set(b, "Enabled", false)
			end
			layer.used = 0
			layer.key = nil
		end
	end

	local function applyTracks(s, tick)
		local tracks = s.d.tracks
		if not tracks then
			return
		end
		local em = s.em
		for prop, keys in pairs(tracks) do
			local v = evalKeys(keys, tick)
			if s.applied[prop] ~= v then
				s.applied[prop] = v
				if prop == "SpeedScale" then
					em.Speed = NumberRange.new(s.baseSpeed.Min * v, s.baseSpeed.Max * v)
				elseif prop == "LifetimeScale" then
					em.Lifetime = NumberRange.new(s.baseLife.Min * v, s.baseLife.Max * v)
				elseif prop == "SizeScale" then
					em.Size = scaleSequence(s.baseSize, v)
				elseif prop == "Drag" then
					em.Drag = v
				elseif prop == "AccelerationY" then
					em.Acceleration = Vector3.new(s.baseAccel.X, v, s.baseAccel.Z)
				end
			end
		end
	end

	local function applyColorFrames(s, tick)
		local frames = s.d.colorFrames
		if not frames then
			return
		end
		local n = #frames
		local lo = 1
		if tick >= frames[n][1] then
			lo = n
		elseif tick > frames[1][1] then
			local l, h = 1, n
			while h - l > 1 do
				local mid = (l + h) // 2
				if frames[mid][1] <= tick then
					l = mid
				else
					h = mid
				end
			end
			lo = l
		end
		local a = frames[lo]
		local f = 0
		local b = a
		if lo < n and tick > a[1] then
			b = frames[lo + 1]
			f = (tick - a[1]) / (b[1] - a[1])
		end
		local key = lo + f
		if s.cfKey == key then
			return
		end
		s.cfKey = key
		s.em.Color = buildColor(lerpFlat(a[2], b[2], f), s.recolor)
		s.em.Transparency = buildNumbers(lerpFlat(a[3], b[3], f))
	end

	-- Copies stand in the rig, which goes when the effect ends, and are used again once their particles are gone: a
	-- looping effect would otherwise add parts forever.
	local function burstCopy(s)
		for _, c in ipairs(s.copies) do
			if c.free <= age then
				c.free = age + s.em.Lifetime.Max + 0.1
				for prop in s.own do
					c.em[prop] = s.em[prop]
				end
				return c
			end
		end
		local part = s.part:Clone()
		part.Name = "_Burst"
		local twin = part:FindFirstChildOfClass("ParticleEmitter") :: ParticleEmitter
		for _, x in part:GetDescendants() do
			if x:IsA("ParticleEmitter") then
				x.Enabled = false
			end
		end
		part.Parent = rig
		local c = { part = part, em = twin, free = age + s.em.Lifetime.Max + 0.1 }
		table.insert(s.copies, c)
		return c
	end

	local function stepEmitter(s, tick, a)
		local d = s.d
		local em = s.em
		local rate = d.rate
		while s.rateI <= #rate and rate[s.rateI][1] <= tick do
			em.Rate = rate[s.rateI][2]
			s.rateI += 1
		end
		-- Aiming at or from something that moves: the Part's Top (its emission direction) takes the direction of each tick.
		local aim = d.aim
		if aim then
			local turned = false
			while s.aimI <= #aim and aim[s.aimI][1] <= tick do
				s.aimI += 1
				turned = true
			end
			if turned then
				local k = aim[s.aimI - 1]
				s.rot = topAlong(Vector3.new(k[2], k[3], k[4]))
				placePart(s, s.pos)
			end
		end
		local path = d.path
		if path then
			while s.pathI <= #path and path[s.pathI][1] <= tick do
				s.pathI += 1
			end
			local p = pathAt(path, s.pathI, a)
			if p and p ~= s.pos then
				-- Axis follows motion (editor axisMode motion*): the Part's Top (its emission direction) along the travel.
				if d.follow and s.pos then
					local v = (p - s.pos) * d.follow
					if v.Magnitude > 1e-6 then
						s.rot = topAlong(v)
					end
				end
				s.pos = p
				placePart(s, p)
			end
		end
		local bursts = d.bursts
		if bursts then
			while s.burstI <= #bursts and bursts[s.burstI][1] <= tick do
				local e = bursts[s.burstI]
				if e[3] ~= nil then
					-- A burst at its own position (children where a parent died): a short-lived copy of the emitter's part
					-- stands there and emits. Moving the part there and straight back spawned them at its origin (the
					-- floor): Emit takes effect on the next simulation step (feature grid sub-emitter, 2026-10-30).
					local copy = burstCopy(s)
					copy.part.CFrame = CFrame.new(toWorld(Vector3.new(e[3], e[4], e[5]))) * worldRot * s.rot
					copy.em:Emit(e[2])
					if onEmit then
						onEmit(copy.em, e[2])
					end
				else
					em:Emit(e[2])
					if onEmit then
						onEmit(em, e[2])
					end
				end
				s.burstI += 1
			end
		end
		applyTracks(s, tick)
		applyColorFrames(s, tick)
	end

	local function stepLight(l, tick, a)
		local d = l.d
		local br = d.brightness
		while l.brightI <= #br and br[l.brightI][1] <= tick do
			l.light.Brightness = br[l.brightI][2]
			l.brightI += 1
		end
		local path = d.path
		if path then
			while l.pathI <= #path and path[l.pathI][1] <= tick do
				l.pathI += 1
			end
			local p = pathAt(path, l.pathI, a)
			if p and p ~= l.pos then
				l.pos = p
				placePart(l, p)
			end
		end
	end

	local function stepTrail(t, tick, a)
		local d = t.d
		local path = d.path
		if path then
			while t.pathI <= #path and path[t.pathI][1] <= tick do
				t.pathI += 1
			end
			local p = pathAt(path, t.pathI, a)
			if p and p ~= t.pos then
				t.pos = p
				placePart(t, p)
			end
		end
		local gain = d.gain
		while gain and t.gainI <= #gain and gain[t.gainI][1] <= tick do
			t.trail.Brightness = t.brightness * gain[t.gainI][2]
			t.gainI += 1
		end
		local on = tick >= d.on and tick < d.off
		if t.trail.Enabled ~= on then
			t.trail.Enabled = on
		end
	end

	-- piece = { birth, death, "frames string" }; frame layout: tick px py pz qx qy qz sx sy sz [r g b transparency]
	-- (the quaternion's w is rebuilt, it is always >= 0).
	local function decodeFrames(piece)
		local nums = piece.nums
		if not nums then
			nums = {}
			for token in string.gmatch(piece[3], "%S+") do
				nums[#nums + 1] = tonumber(token)
			end
			piece.nums = nums
		end
		return nums
	end

	local function frameRotation(nums, o)
		local x, y, z = nums[o + 5], nums[o + 6], nums[o + 7]
		return CFrame.new(0, 0, 0, x, y, z, math.sqrt(math.max(0, 1 - x * x - y * y - z * z)))
	end

	-- What a piece carries besides its surface: a Neon copy (Shine, its own light) and a soft Beam (Glow, the editor's bloom).
	local extrasOf = {}
	local function dressMesh(layer, part, shown: number)
		local extras = extrasOf[part]
		if not extras then
			extras = { shine = part:FindFirstChild("Shine"), glow = part:FindFirstChild("Glow"), a0 = part:FindFirstChild("Glow0"), a1 = part:FindFirstChild("Glow1") }
			extrasOf[part] = extras
		end
		local size = part.Size
		local shine, glow = extras.shine, extras.glow
		if shine then
			shine.CFrame, shine.Size = part.CFrame, size * SHINE_SCALE
			shine.Transparency = 1 - (1 - layer.d.shine) * shown
		end
		if glow then
			local long = if layer.d.shape == "Cylinder" then Vector3.xAxis * size.X else Vector3.yAxis * size.Y
			extras.a0.Position, extras.a1.Position = long * -GLOW_REACH, long * GLOW_REACH
			local width = (if layer.d.shape == "Cylinder" then size.Y else math.max(size.X, size.Z)) * layer.d.glow
			glow.Width0, glow.Width1 = width, width
			glow.Brightness, glow.Enabled = shown, shown > 0.02
		end
	end

	local function placeMesh(layer, piece, a)
		local part = piece.part
		local nums = decodeFrames(piece)
		local stride = layer.stride
		local n = #nums // stride
		-- last frame with tick <= a
		local lo, hi = 1, n
		if nums[1] > a then
			hi = 1
		end
		while lo < hi do
			local mid = (lo + hi + 1) // 2
			if nums[(mid - 1) * stride + 1] <= a then
				lo = mid
			else
				hi = mid - 1
			end
		end
		local o = (lo - 1) * stride
		local f, o2 = 0, o
		if lo < n and a > nums[o + 1] then
			o2 = o + stride
			f = math.min(1, (a - nums[o + 1]) / (nums[o2 + 1] - nums[o + 1]))
		end
		local pos = Vector3.new(nums[o + 2], nums[o + 3], nums[o + 4])
		local size = Vector3.new(nums[o + 8], nums[o + 9], nums[o + 10])
		local rot = frameRotation(nums, o)
		if f > 0 then
			pos = pos:Lerp(Vector3.new(nums[o2 + 2], nums[o2 + 3], nums[o2 + 4]), f)
			size = size:Lerp(Vector3.new(nums[o2 + 8], nums[o2 + 9], nums[o2 + 10]), f)
			rot = rot:Lerp(frameRotation(nums, o2), f)
		end
		size = size * K
		part.CFrame = CFrame.new(toWorld(pos)) * worldRot * rot
		part.Size = Vector3.new(math.max(size.X, 0.05), math.max(size.Y, 0.05), math.max(size.Z, 0.05))
		local tiny = math.max(size.X, size.Y, size.Z) < 0.06
		if layer.varies then
			local r, g, b, tr = nums[o + 11], nums[o + 12], nums[o + 13], nums[o + 14]
			if f > 0 then
				r += (nums[o2 + 11] - r) * f
				g += (nums[o2 + 12] - g) * f
				b += (nums[o2 + 13] - b) * f
				tr += (nums[o2 + 14] - tr) * f
			end
			part.Color = if recolor then recolor(Color3.new(r, g, b)) else Color3.new(r, g, b)
			part.Transparency = if tiny then 1 else tr
		else
			part.Transparency = if tiny then 1 else layer.baseTransparency
		end
		if layer.dressed then
			local left = 1 - part.Transparency
			dressMesh(layer, part, if layer.d.burns then 4 * left * (1 - left) else left)
		end
	end

	local function updateMeshes(a)
		for _, layer in ipairs(meshLayers) do
			local pieces = layer.d.pieces
			-- births due (a piece whose whole life already passed, e.g. after hit(), is skipped)
			while layer.nextI <= #pieces and pieces[layer.nextI][1] <= a do
				local piece = pieces[layer.nextI]
				layer.nextI += 1
				if piece[2] >= a then
					local part = table.remove(layer.free)
					if not part then
						part = layer.template:Clone()
						part.Name = layer.d.name
					end
					piece.part = part
					part.Parent = meshRig
					table.insert(layer.active, piece)
				end
			end
			local active = layer.active
			local i = 1
			while i <= #active do
				local piece = active[i]
				if piece[2] < a then
					releaseMesh(layer, piece)
					active[i] = active[#active]
					active[#active] = nil
				else
					placeMesh(layer, piece, a)
					i += 1
				end
			end
		end
	end

	local function finishRun()
		releaseAllMeshes()
		for _, s in ipairs(emitters) do
			s.em.Rate = 0
		end
		for _, t in ipairs(trails) do
			t.trail.Enabled = false
		end
		for _, l in ipairs(lights) do
			l.light.Brightness = 0
		end
		hideBeams()
		phase = "tail"
	end

	local function cleanup()
		if flashGui then
			flashGui:Destroy()
			flashGui, flashFrame = nil, nil
		end
		shakeNow = nil -- the next render step puts the camera back and unbinds itself
		if connection then
			connection:Disconnect()
			connection = nil
		end
		for _, s in ipairs(emitters) do
			s.em.Rate = 0
		end
		for _, l in ipairs(lights) do
			l.light.Brightness = 0
		end
		releaseAllMeshes()
		meshRig:Destroy()
		-- The model as it was exported: what a scale or the last tick of a track left behind became the next play's start.
		for _, s in ipairs(emitters) do
			for prop, value in s.own do
				s.em[prop] = value
			end
			s.part.Size = s.ownPartSize
			for _, c in ipairs(s.copies) do
				if c.free > age then -- stopped halfway: what already flies ends by itself
					c.part:SetAttribute("VfxUntil", os.clock() + c.free - age)
					c.part.Parent = s.part.Parent
					game:GetService("Debris"):AddItem(c.part, c.free - age)
				end
			end
		end
		rig:Destroy()
		for _, l in ipairs(lights) do
			l.light.Range = l.range
		end
		for _, t in ipairs(trails) do
			t.trail.Enabled, t.trail.Brightness = false, t.brightness
			for _, att in ipairs(t.part:GetChildren()) do
				if k ~= 1 and att:IsA("Attachment") then
					att.Position = att.Position / k
				end
			end
		end
		if playing[model] == player then
			playing[model] = nil
		end
	end

	-- Screen flashes (client only): a full-screen frame, the strongest flash at this tick fading linearly like the editor.
	local flashes = data.flashes
	local function stepFlash(a: number)
		if not flashes or #flashes == 0 or not RunService:IsClient() then
			return
		end
		local best, color = 0, Color3.new(1, 1, 1)
		for _, f in ipairs(flashes) do
			local u = (a - f[1]) / math.max(1, f[2])
			if u >= 0 and u < 1 and f[6] * (1 - u) > best then
				best = f[6] * (1 - u)
				color = Color3.new(f[3], f[4], f[5])
			end
		end
		if not flashFrame then
			if best <= 0 then
				return
			end
			local lp = game:GetService("Players").LocalPlayer
			local pg = lp and lp:FindFirstChildOfClass("PlayerGui")
			if not pg then
				return
			end
			local gui = Instance.new("ScreenGui")
			gui.Name = "VfxFlash"
			gui.IgnoreGuiInset = true
			gui.ResetOnSpawn = false
			gui.DisplayOrder = 100
			local frame = Instance.new("Frame")
			frame.Size = UDim2.fromScale(1, 1)
			frame.BorderSizePixel = 0
			frame.Parent = gui
			gui.Parent = pg
			flashGui, flashFrame = gui, frame
		end
		local frame = flashFrame :: Frame
		frame.BackgroundColor3 = color
		frame.BackgroundTransparency = 1 - best
	end

	-- Camera shake (client only): added after the game's camera script each frame, so the game keeps control of its camera.
	local shake = data.shake
	local shakeStrength = opts.cameraShake or 1
	local shakeBinding: string? = nil
	local shakeBase, shakeShown = CFrame.identity, nil :: CFrame?
	local function applyShake()
		local cam = workspace.CurrentCamera
		if not cam then
			return
		end
		-- A camera no script moves still holds last frame's shaken CFrame: go on from where it really stands.
		local base = if shakeShown and cam.CFrame == shakeShown then shakeBase else cam.CFrame
		local now = shakeNow
		if not now then
			cam.CFrame = base
			RunService:UnbindFromRenderStep(shakeBinding :: string)
			shakeBinding, shakeShown = nil, nil
			return
		end
		local meters = (base.Position - toWorld(Vector3.zero)).Magnitude / data.studsPerMeter
		local near = shakeStrength * (1 - math.clamp((meters - SHAKE_FULL) / (SHAKE_NONE - SHAKE_FULL), 0, 1))
		local offset = worldRot:VectorToWorldSpace(Vector3.new(now[1], now[2], now[3])) * near
		shakeBase = base
		cam.CFrame = (base + offset) * CFrame.Angles(0, 0, now[4] * near)
		shakeShown = cam.CFrame
	end
	local function stepShake(a: number)
		if not shake or shakeStrength <= 0 or not RunService:IsClient() then
			return
		end
		shakeNow = nil
		for _, s in ipairs(shake) do
			local t = a - s.tick
			if t >= 0 and t < #s.frames - 1 then
				shakeNow = lerpFlat(s.frames[math.floor(t) + 1], s.frames[math.floor(t) + 2], t % 1)
			end
		end
		if shakeNow and not shakeBinding then
			shakeCount += 1
			local name = "VfxShake" .. shakeCount
			shakeBinding = name
			RunService:BindToRenderStep(name, Enum.RenderPriority.Camera.Value + 1, applyShake)
		end
	end

	-- Re-places every Part after the aim changed (static emitters never move on their own).
	local function replaceAll()
		for _, e in ipairs(emitters) do
			placePart(e, e.pos or e.home)
		end
		for _, l in ipairs(lights) do
			placePart(l, l.pos or l.home)
		end
		for _, t in ipairs(trails) do
			placePart(t, t.pos or t.home)
		end
		for _, layer in ipairs(beamLayers) do
			layer.key = nil
		end
	end

	-- Without an origin or a target the effect belongs to its model: an aura on a walking character goes along.
	local follows = not origin and not runSource

	function player.update(dt: number)
		if stopped or phase == "done" then
			return
		end
		if follows and phase == "run" and model:GetPivot() ~= originCF then
			originCF = model:GetPivot()
			worldRot = originCF.Rotation
			rig.CFrame = CFrame.identity -- it is part of the model and moved along: its ribbons ended up twice as far
			replaceAll()
		end
		elapsed += dt
		age += dt
		if phase == "run" then
			local a = math.min(authoredAt(elapsed * TICK_RATE), duration)
			local tick = math.min(math.floor(a + 1e-6), duration)
			for _, s in ipairs(emitters) do
				stepEmitter(s, tick, a)
			end
			buildAhead(tick, dt * TICK_RATE)
			for _, layer in ipairs(beamLayers) do
				updateBeams(layer, tick)
			end
			for _, l in ipairs(lights) do
				stepLight(l, tick, a)
			end
			for _, t in ipairs(trails) do
				stepTrail(t, tick, a)
			end
			updateMeshes(a)
			stepFlash(a)
			stepShake(a)
			if tick >= duration then
				finishRun()
			end
		end
		if phase == "tail" and opts.loop then
			-- Straight into the next round, within this frame: waiting for the last particles left a hole in a burning torch.
			local late = math.max(0, elapsed - runDuration / TICK_RATE)
			resetState()
			player.update(math.min(late, 0.1))
		elseif phase == "tail" and elapsed >= runDuration / TICK_RATE + maxLifetime then
			phase = "done"
			cleanup()
		end
	end

	-- Moving target (homing, a running mob): re-aims the rest of the effect at `target`; the timing stays.
	function player.setTarget(target: Vector3)
		if stopped or not runSource then
			return
		end
		aimAt(target)
		replaceAll()
	end

	-- The projectile really hit (possibly early, or somewhere else): aim at `at` (when given) and jump straight to
	-- the arrival, so the impact plays now and where it happened. No effect once the flight is over.
	function player.hit(at: Vector3?)
		if stopped or phase ~= "run" then
			return
		end
		if at and runSource then
			aimAt(at)
			replaceAll()
		end
		if flightA > 0 then
			local arrival = (flightStart + flightR) / TICK_RATE
			if elapsed < arrival then
				elapsed = arrival - 1e-6
			end
		end
	end

	function player.isDone(): boolean
		return phase == "done" or stopped
	end

	function player.stop()
		if stopped then
			return
		end
		stopped = true
		phase = "done"
		cleanup()
	end

	resetState()
	playing[model] = player
	return player
end

-- Textures download on first use, and until a Beam/Trail texture has arrived Roblox draws that Beam SOLID (a flat slab or
-- a twisted band instead of a thin glowing line; seen on the first play in Studio, 2026-10-17). Requiring this module
-- starts downloading the model's textures in the background; EffectPlayer.preload(model) waits until they are there
-- (call it while loading, before the first cast).
local ContentProvider = game:GetService("ContentProvider")
local preloadState = setmetatable({}, { __mode = "k" }) -- model -> "loading" | "done"
function EffectPlayer.preload(model: Instance)
	if preloadState[model] == "done" then
		return
	end
	if preloadState[model] == "loading" then
		repeat
			task.wait()
		until preloadState[model] == "done"
		return
	end
	preloadState[model] = "loading"
	local list = {}
	for _, d in ipairs(model:GetDescendants()) do
		if d:IsA("ParticleEmitter") or d:IsA("Beam") or d:IsA("Trail") then
			table.insert(list, d)
		end
	end
	-- Both sheets of a recolourable emitter (EffectData emitters[].grey): a copy recoloured at play time swaps to the
	-- other one. Loaded through stand-in emitters: preloading the bare ids left the swapped-in sheet undownloaded on the
	-- first play (Meteor's blue flame trail drew nothing, 2026-10-17).
	local dataInst = model:FindFirstChild("EffectData")
	if dataInst and dataInst:IsA("StringValue") then
		pcall(function()
			for _, e in ipairs(game:GetService("HttpService"):JSONDecode(dataInst.Value).emitters or {}) do
				if e.grey then
					for _, texture in ipairs({ e.grey[1], e.grey[5] }) do
						local standIn = Instance.new("ParticleEmitter")
						standIn.Enabled = false
						standIn.Texture = texture
						table.insert(list, standIn)
					end
				end
			end
		end)
	end
	pcall(function()
		ContentProvider:PreloadAsync(list)
	end)
	preloadState[model] = "done"
end
if script.Parent then
	task.spawn(EffectPlayer.preload, script.Parent)
end

function EffectPlayer.play(model: Model, origin: CFrame?, options: Options?)
	local player = EffectPlayer.create(model, origin, options)
	local connection
	connection = RunService.Heartbeat:Connect(function(dt)
		player.update(dt)
		if player.isDone() then
			connection:Disconnect()
		end
	end)
	local stopFn = player.stop
	function player.stop()
		connection:Disconnect()
		stopFn()
	end
	return player
end

return EffectPlayer
