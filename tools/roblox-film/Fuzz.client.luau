--!nonstrict
-- Option hunter (fuzz.mjs): plays every model of ReplicatedStorage.Models on a simulated clock, in all the ways a game
-- can ask for (again, scaled, moved, recoloured, aimed, looped, at a low frame rate, stopped halfway, cloned while it
-- plays, for how long it keeps the game busy), and prints "[FILM] ERROR <model>: <what went wrong>" where the effect or the model it leaves behind is wrong.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local PROPS = {
	ParticleEmitter = { "Speed", "Size", "Lifetime", "Acceleration", "Drag", "Transparency", "Color", "Texture", "Rate" },
	Part = { "Size", "Transparency", "Color" }, MeshPart = { "Size", "Transparency", "Color" }, WedgePart = { "Size", "Transparency", "Color" },
	PointLight = { "Range", "Brightness", "Color" }, Trail = { "Brightness", "Color", "Enabled" }, Beam = { "Color", "Width0", "Width1" }, Attachment = { "Position" },
}
local FULL, SLOW = 1 / 60, 1 / 8
-- Milliseconds of script per frame an effect may take on this computer (a frame lasts 16.7), and seconds one effect may take of the test.
local BUSY, PATIENCE = 4, 90

local function near(a, b, tolerance)
	if typeof(a) == "number" then return math.abs(a - b) <= tolerance * math.max(1, math.abs(a)) end
	if typeof(a) == "Vector3" then return (a - b).Magnitude <= tolerance * math.max(1, a.Magnitude) end
	return a == b
end

local function snapshot(model)
	local out = {}
	for _, d in model:GetDescendants() do
		local props = PROPS[d.ClassName]
		if props and not d:FindFirstAncestor("_BeamRig") and not d:FindFirstAncestor("_MeshRig") and d.Name ~= "_BeamRig" then
			local v = {}
			for _, p in props do v[p] = d[p] end
			out[d] = v
		end
	end
	return out
end
local function firstChange(model, before)
	local after, count, said = snapshot(model), 0, nil
	for d, props in before do
		for p, v in props do
			local now = after[d] and after[d][p]
			if now == nil or not near(v, now, 1e-3) then
				count += 1
				said = said or `{d.Name}.{p} was {v}, is {now}`
			end
		end
	end
	return if count > 0 then `{count} properties changed, e.g. {said}` else nil
end

-- One simulated play. Positions are kept in the space of `frame` (the model's own unless given).
local function record(Player, model, origin, options, dt, during, frame)
	local r = { emitted = 0, streamed = 0, low = Vector3.one * math.huge, high = -Vector3.one * math.huge, pieces = 0, beams = 0, widest = 0, largest = 0, steps = 0, busy = 0, bad = nil }
	local space = frame or model:GetPivot()
	-- Hairlines are drawn wider the further away the camera is, so it keeps its place beside the effect.
	workspace.CurrentCamera.CameraType = Enum.CameraType.Scriptable
	workspace.CurrentCamera.CFrame = space * CFrame.lookAt(Vector3.new(0, 5, 20), Vector3.zero)
	local function at(p)
		if p ~= p then r.bad = r.bad or "a position is not a number" return end
		local q = space:PointToObjectSpace(p)
		r.low, r.high = r.low:Min(q), r.high:Max(q)
	end
	options = options or {}
	options.onEmit = function(em, n) r.emitted += n at(em.Parent.Position) end
	local ok, player = pcall(Player.create, model, origin, options)
	if not ok then r.bad = "create: " .. tostring(player) return r end
	local data = r
	local limit = (during and during.limit) or 60 * 40
	while not player.isDone() and r.steps < limit do
		r.steps += 1
		if during and during.each then during.each(player, r.steps) end
		local before = os.clock()
		local fine, why = pcall(player.update, dt)
		r.busy += os.clock() - before
		if not fine then r.bad = "update: " .. tostring(why) break end
		for _, part in model.Emitters:GetChildren() do
			local em = part:FindFirstChildOfClass("ParticleEmitter")
			if em and em.Rate > 0 then data.streamed += em.Rate * dt at(part.Position) end
		end
		local rig, meshes = model:FindFirstChild("_BeamRig"), model:FindFirstChild("_MeshRig")
		local shown = 0
		for _, b in if rig then rig:GetChildren() else {} do
			if b:IsA("Beam") and b.Enabled then
				shown += 1
				if math.max(b.Width0, b.Width1) > data.widest then data.widest = math.max(b.Width0, b.Width1) data.who = `{b.Name} at step {r.steps}, {math.round((workspace.CurrentCamera.CFrame.Position - b.Attachment0.WorldPosition).Magnitude)} studs from the camera, window {workspace.CurrentCamera.ViewportSize.Y} high` end
				at(b.Attachment0.WorldPosition) at(b.Attachment1.WorldPosition)
			end
		end
		data.beams = math.max(data.beams, shown)
		local pieces = if meshes then meshes:GetChildren() else {}
		for _, p in pieces do at(p.Position) data.largest = math.max(data.largest, p.Size.Magnitude) end
		data.pieces = math.max(data.pieces, #pieces)
		if r.steps % 100 == 0 then task.wait() end
	end
	r.player, r.done = player, player.isDone()
	return r
end

local function differs(a, b, times, slack)
	times, slack = times or 1, slack or 0.02
	if b.bad then return b.bad end
	if a.emitted ~= b.emitted then return `{b.emitted} particles burst instead of {a.emitted}` end
	if not near(a.streamed, b.streamed, 0.03 + slack) then return `{b.streamed} particles streamed instead of {a.streamed}` end
	if a.beams ~= b.beams or a.pieces ~= b.pieces then return `{b.beams} ribbons and {b.pieces} pieces instead of {a.beams} and {a.pieces}` end
	if a.widest > 0.3 and not near(a.widest * times, b.widest, 0.03) then return `ribbons {b.widest} wide instead of {a.widest * times} ({b.who}; {a.who})` end
	if a.largest > 0.3 and not near(a.largest * times, b.largest, 0.03) then return `pieces {b.largest} large instead of {a.largest * times}` end
	if a.low.X < math.huge and ((a.low * times - b.low).Magnitude > 0.1 + slack * times * (a.high - a.low).Magnitude or (a.high * times - b.high).Magnitude > 0.1 + slack * times * (a.high - a.low).Magnitude) then
		return `reaches from {b.low} to {b.high} instead of {a.low * times} to {a.high * times}`
	end
	return nil
end

local function hueProblem(model, want: number?)
	for _, d in model:GetDescendants() do
		local ok, c = pcall(function() return (d :: any).Color end)
		-- Sparks of a play that was stopped keep their colour until they are gone.
		local old = d.Parent and d.Parent:GetAttribute("VfxUntil")
		if ok and not old and (not d:IsA("BasePart") or d:FindFirstAncestor("Meshes")) then
			local list = if typeof(c) == "ColorSequence" then c.Keypoints else { { Value = c } }
			for _, kp in list do
				local h, s = kp.Value:ToHSV()
				local gap = math.abs(h - (want or h))
				if s >= 0.1 and kp.Value ~= Color3.new() and math.min(gap, 1 - gap) > 0.03 then return `{d:GetFullName()} has hue {math.round(h * 360)} instead of {math.round((want or 0) * 360)}` end
			end
		end
	end
	return nil
end

local models = ReplicatedStorage:WaitForChild("Models"):GetChildren()
print("[FILM] LOADED")
local found = 0
for _, template in models do
	local function make(at)
		local m = template:Clone()
		m:PivotTo(at or CFrame.new(0, 0, 0))
		m.Parent = workspace
		return m
	end
	local began = os.clock()
	local function say(what, problem)
		if os.clock() - began > PATIENCE then error(`stopped after {PATIENCE} s, at "{what}"`, 0) end
		if problem then
			found += 1
			print(`[FILM] ERROR {template.Name}: {what}: {problem}`)
		end
	end
	print("[FILM] START", template.Name)
	local model = make()
	local Player = require(model.EffectPlayer)
	local data = game:GetService("HttpService"):JSONDecode(model.EffectData.Value)
	local seconds, before = data.durationTicks / 60, snapshot(model)
	local ok, crash = pcall(function()
		local base = record(Player, model, nil, nil, FULL)
		say("first play", base.bad or (not base.done and "never ended") or nil)
		local cost = base.busy / base.steps * 1000
		if cost > BUSY then say("first play", `keeps the game busy {math.floor(cost * 10) / 10} ms a frame ({base.beams} ribbons, {base.pieces} pieces)`) end
		say("first play left", firstChange(model, before))
		if base.emitted + base.streamed + base.beams + base.pieces == 0 and #data.trails + #data.lights + #(data.flashes or {}) == 0 and #data.emitters > 0 then say("first play", "shows nothing at all") end
		say("second play", differs(base, record(Player, model, nil, nil, FULL)))
		say("scale 2", differs(base, record(Player, model, nil, { scale = 2 }, FULL), 2))
		say("scale 2 left", firstChange(model, before))
		say("scale 2 again", differs(base, record(Player, model, nil, { scale = 2 }, FULL), 2))

		local moved = make(CFrame.new(90, 12, -40) * CFrame.Angles(0.3, 1.1, 0.2))
		say("moved and turned model", differs(base, record(Player, moved, nil, nil, FULL)))
		local where = CFrame.new(-60, 3, 20) * CFrame.Angles(0, 2, 0)
		say("given an origin", differs(base, record(Player, moved, where, nil, FULL, nil, where)))
		say("played at its own place after that", differs(base, record(Player, moved, nil, nil, FULL)))
		local walked = make()
		local walk = record(Player, walked, nil, nil, FULL, { each = function(_, step) if step == 2 then walked:PivotTo(CFrame.new(50, 0, 0)) end end }, CFrame.new(50, 0, 0))
		if base.steps > 20 and base.low.X < math.huge then
			local early = Vector3.new(50, 0, 0)
			local slack = 0.5 + 0.02 * (base.high - base.low).Magnitude
			-- What played before the step stood 50 studs back.
			local under = base.low - early - walk.low
			-- A single burst at the start was over before the step.
			local allBefore = (walk.low - base.low + early).Magnitude < slack and (walk.high - base.high + early).Magnitude < slack
			if not allBefore and ((walk.high - base.high).Magnitude > slack or math.max(under.X, under.Y, under.Z) > slack or math.max(walk.low.X - base.low.X, walk.low.Y - base.low.Y, walk.low.Z - base.low.Z) > slack) then say("model moved while playing", `reaches {walk.low} to {walk.high} instead of {base.low} to {base.high}`) end
		end
		walked:Destroy()
		moved:Destroy()

		local big = make()
		big:ScaleTo(2)
		say("Studio scale tool x2", differs(base, record(Player, big, nil, nil, FULL), 2))
		big:Destroy()

		-- Recolouring.
		for _, want in { 0.6, 0.02 } do
			local p = Player.create(model, nil, { color = Color3.fromHSV(want, 0.9, 1) })
			for _ = 1, 20 do p.update(seconds / 20) end
			say(`colour hue {math.round(want * 360)}`, hueProblem(model, want))
			p.stop()
		end
		local grey = Player.create(model, nil, { color = Color3.new(1, 1, 1) })
		grey.update(FULL)
		grey.stop()
		record(Player, model, nil, { hueShift = 90 }, FULL)
		record(Player, model, nil, nil, FULL)
		say("colours after recolouring", firstChange(model, before))

		-- Aiming: the far end of the effect goes where the target is.
		local S, T = Vector3.new(table.unpack(data.anchors.source)), Vector3.new(table.unpack(data.anchors.target))
		local reach = (T - S).Magnitude
		if reach > 1 then
			local source, target = Vector3.new(10, 5, 10), Vector3.new(10, 9, 10 - reach * 1.7)
			local rot = record(Player, model, nil, { source = source, target = target }, FULL, nil, CFrame.lookAt(source, target))
			say("aimed", rot.bad)
			-- What the unaimed effect reaches along Source -> Target, the aimed one must reach stretched.
			local along = (T - S).Unit
			local far = -math.huge
			for _, x in { base.low.X, base.high.X } do for _, y in { base.low.Y, base.high.Y } do for _, z in { base.low.Z, base.high.Z } do far = math.max(far, (Vector3.new(x, y, z) - S):Dot(along)) end end end
			if base.low.X < math.huge and far > reach * 0.8 and -rot.low.Z < reach * 1.7 * 0.75 then say("aimed", `reaches {-rot.low.Z} studs of the {reach * 1.7} to the target`) end
			say("aimed again", differs(rot, record(Player, model, nil, { source = source, target = target }, FULL, nil, CFrame.lookAt(source, target))))
			say("unaimed after aiming", differs(base, record(Player, model, nil, nil, FULL)))
			say("moving target and an early hit", record(Player, model, nil, { source = source, target = target, speed = 60 }, FULL, { each = function(p, step)
				if step % 5 == 0 then p.setTarget(target + Vector3.new(step / 10, 0, 0)) end
				if step == 25 then p.hit(target * 0.7) end
			end }).bad)
		end

		-- Looping: every round like the first, no hole between rounds, nothing piling up.
		local rounds = 4
		local held = {}
		local looped = record(Player, model, nil, { loop = true }, FULL, { limit = math.ceil(seconds * 60 * rounds) + 2, each = function(_, step)
			if step % math.ceil(seconds * 60) == math.ceil(seconds * 30) then table.insert(held, #model:GetDescendants()) end
		end })
		say("loop", looped.bad or (looped.done and "ended by itself") or nil)
		if base.emitted > 0 and not near(base.emitted * rounds, looped.emitted, 0.3) then say("loop", `{looped.emitted} particles burst in {rounds} rounds instead of {base.emitted * rounds}`) end
		if not near(base.streamed * rounds, looped.streamed, 0.1) then say("loop", `{looped.streamed} particles streamed in {rounds} rounds instead of {base.streamed * rounds}`) end
		if #held > 2 and held[#held] > held[2] + 5 then say("loop", `parts pile up: {table.concat(held, ", ")}`) end
		looped.player.stop()
		say("loop left", firstChange(model, before))

		-- A slow phone.
		local slow = record(Player, model, nil, nil, SLOW)
		say("8 frames a second", slow.bad or (slow.emitted ~= base.emitted and `{slow.emitted} particles burst instead of {base.emitted}`) or nil)

		-- Stopped halfway, started again halfway, cloned halfway.
		record(Player, model, nil, { scale = 1.5 }, FULL, { limit = math.ceil(seconds * 30) }).player.stop()
		say("stopped halfway left", firstChange(model, before) or (model:FindFirstChild("_BeamRig") or model:FindFirstChild("_MeshRig")) and "its ribbons or pieces" or nil)
		local first = record(Player, model, nil, { scale = 2 }, FULL, { limit = math.ceil(seconds * 30) })
		local copy = model:Clone()
		say("started again halfway", differs(base, record(Player, model, nil, nil, FULL)))
		pcall(first.player.update, FULL)
		say("started again halfway left", firstChange(model, before))
		copy.Parent = workspace
		local twin = record(Player, copy, nil, nil, FULL)
		say("clone of a playing model", twin.bad or (#copy:GetChildren() ~= #template:GetChildren() and "still holds the first play's parts") or nil)
		copy:Destroy()
	end)
	if not ok then
		found += 1
		print(`[FILM] ERROR {template.Name}: the test itself: {crash}`)
	end
	model:Destroy()
	print("[FILM] CLIP", template.Name, math.floor((os.clock() - began) * 10) / 10)
	task.wait()
end
print(`[FILM] DONE {#models} models, {found} faults`)
