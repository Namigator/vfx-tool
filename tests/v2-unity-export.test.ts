// Unity exporter (src/export/unity/fromUnreal.ts): engine-neutral IR -> effect.unity.json shape.
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { insertComponent } from '../src/graph/components.ts';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { unrealEffectFrom } from '../src/export/unreal/fromPlan.ts';
import { MIN_FADE_POINTS, resampleForFade, unityEffectFrom, unityReadme, unityReportMarkdown } from '../src/export/unity/fromUnreal.ts';

const irOf = (component: string) => {
  const d = { ...insertComponent(createBlankDocument(`u-${component}`, component), component, undefined, { group: true }).doc, name: component };
  const r = unrealEffectFrom(d);
  assert.ok(r.ok);
  return r.value;
};

test('Unity: flamethrower emitters have consistent parallel arrays and 3-vectors', () => {
  const { effect, report } = unityEffectFrom(irOf('flamethrower'));
  assert.equal(effect.format, 'vfx-studio-unity');
  assert.ok(effect.emitters.length > 0);
  for (const e of effect.emitters) {
    assert.equal(e.rateTicks.length, e.rateValues.length);
    assert.equal(e.burstTicks.length, e.burstCounts.length);
    assert.equal(e.burstTicks.length, e.burstHasPosition.length);
    assert.equal(e.burstPositions.length, 3 * e.burstTicks.length);
    assert.equal(e.sizeKeysT.length, e.sizeKeysV.length);
    assert.equal(e.colorKeysRgb.length, 3 * e.colorKeysT.length);
    assert.equal(e.alphaKeysT.length, e.alphaKeysV.length);
    assert.equal(e.trackPositions.length, 3 * e.trackTicks.length);
    for (const v of [e.position, e.direction, e.boxSize, e.acceleration, e.attractPosition, e.vortexPosition, e.vortexAxis]) assert.equal(v.length, 3);
  }
  for (const l of effect.lights) {
    assert.equal(l.intensityTicks.length, l.intensityValues.length);
    assert.equal(l.trackPositions.length, 3 * l.trackTicks.length);
    assert.equal(l.position.length, 3);
    assert.equal(l.color.length, 3);
  }
  const md = unityReportMarkdown(effect.name, report);
  assert.match(md, /# Unity export: flamethrower/);
  assert.ok(!/Niagara/.test(md));
  assert.ok(!/Niagara/.test(unityReadme(effect.name)));
  JSON.parse(JSON.stringify(effect));
});

test('Unity: Z is mirrored and cm become metres', () => {
  const ir = irOf('flamethrower');
  ir.emitters[0] = { ...ir.emitters[0], position: [100, 200, 300] };
  const { effect } = unityEffectFrom(ir);
  assert.deepEqual(effect.emitters[0].position, [1, 3, -2]);
});

test('Unity: lightning strike ships ribbons with 4-float points', () => {
  const { effect, report } = unityEffectFrom(irOf('lightning-strike'));
  assert.ok(effect.ribbons.length > 0);
  let paths = 0;
  for (const rb of effect.ribbons) {
    assert.equal(rb.color.length, 3);
    assert.ok(rb.frames.length > 0);
    for (const f of rb.frames) for (const p of f.paths) { paths++; assert.equal(p.points.length % 4, 0); }
  }
  assert.ok(paths > 0);
  assert.ok(!/Niagara/.test(unityReportMarkdown(effect.name, report)));
});

test('Unity: ribbons draw like the editor (as Godot) - one sheet cell per path, tiling, soft untextured edges', () => {
  const ir = irOf('helix-beam');
  const { effect, report } = unityEffectFrom(ir);
  const irStrand = ir.ribbons.find(b => b.textureFile?.startsWith('electric-arc'))!;
  const strand = effect.ribbons.find(r => r.texture.startsWith('electric-arc'))!;
  const plain = effect.ribbons.find(r => !r.texture)!;
  assert.ok(strand && plain, 'helix-beam has textured strands and untextured core/haze');
  assert.deepEqual(strand.grid, [2, 2], 'a 2x2 variant sheet: one cell per path, not the whole atlas');
  const cells = strand.frames.flatMap(f => f.paths.map(p => p.cell));
  assert.ok(cells.length > 0 && cells.every(c => Number.isInteger(c) && c >= 0 && c < 4), 'every path carries a valid cell');
  if (irStrand.cell !== -1) assert.ok(cells.every(c => c === irStrand.cell));
  assert.equal(strand.tile, irStrand.tileCm !== undefined ? Math.round(irStrand.tileCm) / 100 : 0, 'tile length in metres');
  assert.equal(strand.scroll.length, 2);
  assert.equal(strand.softness, 0);
  assert.ok(plain.softness > 0, 'untextured strips keep the soft edge');
  assert.deepEqual(plain.grid, [1, 1]);
  assert.match(unityReportMarkdown(effect.name, report), /one sheet cell per path/);
});

test('Unity: short faded paths are resampled so the end fade has interior vertices (2-point paths vanished)', () => {
  const two: [number, number, number, number][] = [[0, 0, 0, 10], [100, 0, 0, 30]];
  const dense = resampleForFade(two, 0.2);
  assert.equal(dense.length, MIN_FADE_POINTS);
  assert.deepEqual(dense[0], two[0]);
  assert.deepEqual(dense[dense.length - 1], two[1]);
  assert.deepEqual(dense[8], [50, 0, 0, 20]);
  assert.equal(resampleForFade(two, 0), two, 'no fade: unchanged');
  const long = Array.from({ length: 20 }, (_, i) => [i, 0, 0, 1] as [number, number, number, number]);
  assert.equal(resampleForFade(long, 0.2), long, 'enough points: unchanged');
  const ir = irOf('helix-beam');
  const { effect } = unityEffectFrom(ir);
  for (const r of effect.ribbons) if (r.endFade > 0) for (const f of r.frames) for (const p of f.paths) assert.ok(p.points.length / 4 >= MIN_FADE_POINTS, `${r.name}: ${p.points.length / 4} points`);
});

test('Unity: trails left by many particles use the per-particle Trails module (head-first curves; were dropped)', () => {
  const ir = irOf('flamethrower');
  ir.trails = [{ name: 'sparks', emitter: ir.emitters[0], lifetimeSec: 0.3, maxPoints: 16, widthCm: 10, endFade: 0,
    widthOverTrail: [{ t: 0, v: 0 }, { t: 1, v: 1 }], colorOverTrail: [{ t: 0, r: 1, g: 0, b: 0, a: 1 }, { t: 1, r: 0, g: 0, b: 1, a: 1 }],
    opacityOverTrail: [{ t: 0, v: 0 }, { t: 1, v: 0.8 }], blend: 'additive' }];
  const { effect, report } = unityEffectFrom(ir);
  const t = effect.emitters.find(x => x.name === 'sparks_Trail')?.trail;
  assert.ok(t, 'a trail emitter');
  assert.equal(t.width, 0.1);
  assert.deepEqual([t.widthKeysT, t.widthKeysV], [[0, 1], [1, 0]], 'head (Unity 0) full width, tail thin');
  assert.deepEqual(t.colorKeysRgb.slice(0, 3), [0, 0, 1], 'head colour first');
  assert.deepEqual(t.alphaKeysV, [0.8, 0]);
  assert.equal(t.trailOnly, true);
  assert.ok(!report.some(x => x.level === 'dropped' && x.item === 'sparks'));
});

test('Unity: variants sheets draw the static editor cell (no flipping)', () => {
  const ir = irOf('flamethrower');
  ir.emitters[0] = { ...ir.emitters[0], flipbook: { columns: 2, rows: 2, fps: 4.4, loop: false, randomStartFrame: false, variantFrame: 3 } };
  ir.emitters[1] = { ...ir.emitters[1], flipbook: { columns: 2, rows: 2, fps: 4.4, loop: false, randomStartFrame: true, variantFrame: -1 } };
  const { effect } = unityEffectFrom(ir);
  assert.deepEqual([effect.emitters[0].flipFps, effect.emitters[0].flipStartFrame], [0, 3]);
  assert.deepEqual([effect.emitters[1].flipFps, effect.emitters[1].flipStartFrame], [0, -1]);
});

test('Unity: a moving-head trail is baked as a ribbon (tail first, head last and full, drains after the head dies)', () => {
  const ir = irOf('flamethrower');
  const track: [number, [number, number, number]][] = Array.from({ length: 11 }, (_, i) => [10 + i, [i * 100, 0, 0]]);
  ir.trails = [{ name: 'head_trail', emitter: { ...ir.emitters[0], sourceTrack: track, bursts: [{ tick: 10, count: 1 }], lifetimeSecMax: 10 / 60 },
    lifetimeSec: 5 / 60, maxPoints: 16, widthCm: 20, endFade: 0.3,
    widthOverTrail: [{ t: 0, v: 0 }, { t: 1, v: 1 }], colorOverTrail: [{ t: 0, r: 1, g: 0, b: 1, a: 1 }, { t: 1, r: 1, g: 0, b: 1, a: 1 }],
    opacityOverTrail: [{ t: 0, v: 0 }, { t: 1, v: 0.8 }], blend: 'additive' }];
  const { effect } = unityEffectFrom(ir);
  const r = effect.ribbons.find(x => x.name === 'head_trail');
  assert.ok(r);
  assert.equal(r.keepHead, true);
  assert.deepEqual(r.color, [1, 0, 1]);
  const at = (tick: number) => r.frames.find(f => f.tick === tick)!.paths[0]?.points ?? [];
  const p = at(18); // history 5 ticks: track ticks 13..18 -> x 3..8 m, tail first
  assert.deepEqual([p[0], p.at(-4)], [3, 8]);
  assert.equal(p.at(-1), 0.2); // head at full width
  assert.equal(p[3], 0); // tail tapers
  assert.equal(r.frames.find(f => f.tick === 20 + 5 + 1)!.paths.length, 0); // dies at 20, drained 5 ticks later
});

test('box emitters keep their box (they fell through to a point; feature grid 2026-10-29)', () => {
  const doc = JSON.parse(readFileSync('tests/fixtures/feature-box.json', 'utf8'));
  const r = unrealEffectFrom(doc);
  assert.ok(r.ok);
  const s = r.value.emitters[0].shape;
  assert.deepEqual(s, { kind: 'box', extentsCm: [70, 70, 70] });
  assert.deepEqual(unityEffectFrom(r.value).effect.emitters[0].boxSize, [1.4, 1.4, 1.4]);
});

test('Unity: a shared report item stays, unless it is about Unreal only or a setting Unity draws', () => {
  const ir = irOf('flamethrower');
  ir.report = [
    { level: 'dropped', item: 'decals', message: '2 decal layer(s) are not exported.' },
    { level: 'approximated', item: 'x', only: 'unreal', message: 'About a Niagara module.' },
    { level: 'approximated', item: 'y', code: 'forceGain', message: 'Exported at full strength.' },
    { level: 'dropped', item: 'z', code: 'depthTest', message: 'Depth test off is not exported.' },
  ];
  const items = unityEffectFrom(ir).report.map(x => x.item);
  assert.ok(items.includes('decals') && items.includes('z'));
  assert.ok(!items.includes('x') && !items.includes('y'));
});

test('flat (world-axis) quads stay flat: Unity Horizontal Billboard, Godot Y-facing quad (they stood upright; feature grid 2026-10-29)', async () => {
  const { godotSceneFrom } = await import('../src/export/godot/scene.ts');
  const ir = irOf('flamethrower');
  ir.emitters = [{ ...ir.emitters[0], alignment: 'worldUpCameraFacing', facingAxis: [0, 0, 1] }];
  assert.equal(unityEffectFrom(ir).effect.emitters[0].alignment, 'flat');
  const tscn = godotSceneFrom(ir).tscn;
  assert.match(tscn, /orientation = 1/);
  assert.match(tscn, /particle_flag_rotate_y = true/);
  ir.emitters = [{ ...ir.emitters[0], facingAxis: [1, 0, 0] }];
  const side = unityEffectFrom(ir);
  assert.equal(side.effect.emitters[0].alignment, 'camera');
  assert.ok(side.report.some(x => x.level === 'approximated' && /sideways/.test(x.message)));
});

test('untextured sprites ship the soft disc the editor draws (not the tight soft-glow dot)', () => {
  const doc = JSON.parse(readFileSync('tests/fixtures/feature-box.json', 'utf8'));
  for (const n of doc.graphs[0].nodes) if (n.type === 'Material') { n.params.template = 'SpriteUnlit'; delete n.params.sprite; }
  const r = unrealEffectFrom(doc);
  assert.ok(r.ok);
  assert.equal(r.value.emitters[0].textureFile, 'soft-disc.png');
  assert.equal(r.value.emitters[0].flipbook, undefined);
});

test('path emitters export as emitters spaced along the path (they collapsed to one point at the start)', () => {
  const r = unrealEffectFrom(JSON.parse(readFileSync('tests/fixtures/feature-path.json', 'utf8')));
  assert.ok(r.ok);
  const es = r.value.emitters;
  assert.equal(es.length, 12); // ring radius 0.8 m: 5 m of path, one emitter per ~30 cm, capped at 12
  assert.ok(es.every(e => Math.abs(Math.hypot(e.position[0], e.position[1]) - 80) < 3), 'all on the ring');
  assert.ok(es.every(e => e.rateOverTime[0][1] === 5), 'rate split 60/s -> 12 x 5/s');
  assert.ok(r.value.report.some(x => /spaced along it/.test(x.message)));
});

test('Godot exports attraction (attractor on its own layer) and ground collision (floor box) instead of dropping them', async () => {
  const { godotSceneFrom } = await import('../src/export/godot/scene.ts');
  const ir = irOf('flamethrower');
  ir.emitters = [{ ...ir.emitters[0], name: 'pulled', attract: { positionCm: [150, 0, 0], strengthCmS2: 800 }, groundCollision: { groundZCm: -100, restitution: 0.6, mode: 'bounce' } }, { ...ir.emitters[0], name: 'free' }];
  const g = godotSceneFrom(ir);
  assert.match(g.tscn, /type="GPUParticlesAttractorSphere3D"[\s\S]*?strength = 8\b[\s\S]*?cull_mask = 2/);
  assert.match(g.tscn, /\[node name="pulled" type="GPUParticles3D"[^\[]*layers = 2/);
  assert.doesNotMatch(g.tscn.split('[node name="free"')[1].split('[node')[0], /layers = /);
  assert.match(g.tscn, /collision_mode = 1[\s\S]*?collision_bounce = 0.6/);
  assert.match(g.tscn, /type="GPUParticlesCollisionBox3D"[\s\S]*?position = Vector3\(0, -1.5, 0\)/);
  assert.ok(!g.report.some(x => x.level === 'dropped' && /Attraction|collision/i.test(x.message)));
});

test('Godot: bursts at their own positions become one-shot nodes there (children streamed from the floor)', async () => {
  const { godotSceneFrom } = await import('../src/export/godot/scene.ts');
  const ir = irOf('flamethrower');
  ir.emitters = [{ ...ir.emitters[0], name: 'kids', rateOverTime: [[10, 30], [40, 0]], bursts: [{ tick: 10, count: 5, positionCm: [100, 0, 200] }, { tick: 20, count: 5, positionCm: [200, 0, 250] }] }];
  const g = godotSceneFrom(ir);
  const node = (n: string) => g.tscn.split(`[node name="${n}"`)[1]?.split('\n[')[0] ?? '';
  assert.match(node('kids_b1'), /one_shot = true/);
  assert.match(node('kids_b1'), /position = Vector3\(1(\.0)?, 2(\.0)?, -?0(\.0)?\)/);
  assert.match(node('kids_b2'), /position = Vector3\(2(\.0)?, 2\.5, -?0(\.0)?\)/);
  assert.doesNotMatch(node('kids'), /one_shot = true/, 'the stream is a node of its own');
});

test('mesh particles: the IR carries them, Unity and Godot draw the built-in mesh from Meshes/*.obj (they were dropped)', async () => {
  const { godotSceneFrom } = await import('../src/export/godot/scene.ts');
  const r = unrealEffectFrom(JSON.parse(readFileSync('tests/fixtures/feature-mesh.json', 'utf8')));
  assert.ok(r.ok);
  const me = r.value.meshEmitters?.[0];
  assert.ok(me && me.mesh === 'rock-a' && me.orientation === 'tumble' && me.lit);
  assert.ok(r.value.report.some(x => x.item === 'meshes' && x.level === 'approximated' && /random size and orientation per particle/.test(x.message)), 'Unreal: random size + orientation');
  const u = unityEffectFrom(r.value);
  const um = u.effect.emitters.find(e => e.mesh);
  assert.equal(um?.mesh?.file, 'rock-a.obj');
  assert.deepEqual(u.effect.meshes, ['rock-a.obj']);
  assert.match(u.files[0].text, /^# VFX Studio built-in mesh "rock-a"[\s\S]*\nv [\s\S]*\nvn [\s\S]*\nf 1\/\/1 2\/\/2 3\/\/3/);
  assert.ok(!u.report.some(x => x.item === 'meshes' && x.level === 'dropped'));
  const g = godotSceneFrom(r.value);
  assert.ok(g.files.some(f => f.path === 'Meshes/rock-a.obj'));
  assert.match(g.tscn, /path="res:\/\/vfx_studio\/[^"]*\/Meshes\/rock-a\.obj"/);
  assert.ok(g.tscn.includes('material_override = SubResource("ShaderMaterial_'));
  assert.ok(g.tscn.includes('VERTEX = rot(VERTEX, axis, t)'), 'Godot: tumble = random rotation per particle');
});

test('a static ribbon holds to the end of the effect (closing empty frame; Unreal gave a lone frame one tick)', () => {
  const doc = JSON.parse(readFileSync('tests/fixtures/feature-ribbon.json', 'utf8'));
  const r = unrealEffectFrom(doc);
  assert.ok(r.ok);
  const f = r.value.ribbons[0].frames;
  assert.deepEqual(f.map(x => x.tick), [0, doc.durationTicks]);
  assert.ok(f[0].points.length > 1);
  assert.deepEqual(f[1].points, []);
});

test('screen flashes reach Unity and Godot (they were dropped everywhere)', async () => {
  const { godotSceneFrom } = await import('../src/export/godot/scene.ts');
  const r = unrealEffectFrom(JSON.parse(readFileSync('tests/fixtures/feature-flash.json', 'utf8')));
  assert.ok(r.ok);
  assert.deepEqual(r.value.flashes, [{ name: 'f', tick: 28, durationTicks: 6, color: [1, 1, 1], alpha: 0.15 }]);
  // Unreal: one huge single-particle sprite per flash, fading from the flash alpha to 0 over its duration.
  const fe = r.value.flashEmitters!;
  assert.equal(fe.length, 1);
  assert.deepEqual(fe[0].bursts, [{ tick: 28, count: 1 }]);
  assert.equal(fe[0].lifetimeSecMax, 0.1);
  assert.equal(fe[0].opacityOverLife[0].v, 0.02); assert.equal(fe[0].opacityOverLife.at(-1)!.v, 0);
  assert.ok(fe[0].sizeCmMin >= 10000);
  assert.ok(!r.value.report.some(x => x.level === 'dropped' && x.item === 'flashes'));
  const u = unityEffectFrom(r.value);
  assert.ok(!u.effect.emitters.some(x => x.name.includes('_flash')), 'flash sprites are Unreal-only');
  assert.deepEqual(u.effect.flashes, [{ tick: 28, durationTicks: 6, color: [1, 1, 1], alpha: 0.15 }]);
  assert.ok(!u.report.some(x => x.level === 'dropped' && x.item === 'flashes'));
  const g = godotSceneFrom(r.value).tscn;
  assert.match(g, /\[node name="Rect" type="ColorRect" parent="Flash"\]/);
  assert.match(g, /NodePath\("Flash\/Rect:color"\)/);
});

test('Godot vortex: the exported cubes together push like the editor, also near the axis', async () => {
  const { readVortexCube, vortexCubes } = await import('../src/export/godot/vortexField.ts');
  const r = unrealEffectFrom(JSON.parse(readFileSync('tests/fixtures/feature-vortex.json', 'utf8')));
  assert.ok(r.ok);
  // Fast particles and a wide swirl: one cube alone would have cells of more than half a metre.
  const e = { ...r.value.emitters.find(x => x.vortex)!, speedCmSMax: 800, lifetimeSecMax: 1, attract: undefined };
  const v = { positionCm: [0, 0, 0], axis: [0, 0, 1], strengthCmS2: 600, inwardCmS2: 150, falloffCm: 200 } as NonNullable<typeof e.vortex>, cubes = vortexCubes(e, v);
  assert.ok(cubes.length > 1);
  for (const [x, z] of [[0.15, 0], [0, -0.3], [0.5, 0.5], [-1.5, 0.4]]) {
    // Editor, axis up: tangential along up x outward, minus inward along outward.
    const rho = Math.hypot(x, z), u = [x / rho, z / rho], fall = Math.exp(-rho / 2), want = [fall * (6 * u[1] - 1.5 * u[0]), 0, fall * (-6 * u[0] - 1.5 * u[1])];
    const got = cubes.reduce((sum, c) => readVortexCube(c, [x, 0.1, z]).map((f, i) => f + sum[i]), [0, 0, 0]);
    const off = Math.hypot(...got.map((g, i) => g - want[i]));
    assert.ok(off < 0.25 * Math.hypot(...want), `at ${x}, ${z}: ${got} instead of ${want}`);
  }
});

test('Godot vortex: the editor swirl sampled into GPUParticlesAttractorVectorField3D nodes on the emitter layer', async () => {
  const { godotSceneFrom } = await import('../src/export/godot/scene.ts');
  const r = unrealEffectFrom(JSON.parse(readFileSync('tests/fixtures/feature-vortex.json', 'utf8')));
  assert.ok(r.ok);
  const g = godotSceneFrom(r.value);
  assert.match(g.tscn, /type="GPUParticlesAttractorVectorField3D"/);
  assert.match(g.tscn, /\[sub_resource type="ImageTexture3D"/);
  // Godot blends any directionality toward the node's own Z: the swirl would become a push to one side.
  const fields = g.tscn.split('[node ').filter(x => x.includes('AttractorVectorField3D'));
  assert.ok(fields.length && fields.every(x => /attenuation = 1\.0/.test(x) && /directionality = 0\.0/.test(x)));
  assert.equal((g.tscn.match(/\[sub_resource type="Image" /g) ?? []).length, 16 * fields.length);
  const mask = g.tscn.match(/cull_mask = (\d+)/)![1];
  assert.match(g.tscn, new RegExp(`layers = ${mask}`));
  assert.ok(!g.report.some(x => x.level === 'dropped' && /Vortex/.test(x.message)));
});

test('spiral / shaped trails are baked into ribbon frames for Unity, Godot and Unreal; Roblox gets Beam frames', async () => {
  const { godotSceneFrom } = await import('../src/export/godot/scene.ts');
  const { robloxEffectFrom } = await import('../src/export/roblox/fromPlan.ts');
  const doc = JSON.parse(readFileSync('tests/fixtures/feature-trail-spiral.json', 'utf8'));
  const r = unrealEffectFrom(doc);
  assert.ok(r.ok);
  assert.equal(r.value.trails?.length ?? 0, 0, 'no native trail for a spiral');
  const baked = r.value.ribbons.find(b => b.name.endsWith('_baked'));
  assert.ok(baked && baked.frames.some(f => (f.paths?.[0]?.points.length ?? 0) > 20), 'spiral frames with many points');
  assert.ok(baked!.maxSlices! > 6, 'Unreal bakes one mesh per frame for a moving trail');
  const u = unityEffectFrom(r.value);
  assert.ok(u.effect.ribbons.some(b => b.name.endsWith('_baked')));
  assert.ok(godotSceneFrom(r.value).files.some(f => f.path.endsWith('ribbons.json') && f.text.includes('_baked')), 'Godot ribbons.json carries the baked trail');
  const rb = robloxEffectFrom(doc);
  assert.ok(rb.ok && rb.value.beams.some(b => b.frames.some(f => (f.paths?.[0]?.points.length ?? 0) > 10)), 'Roblox Beam frames');
});

test('emitter axis follows motion: IR flag, Unity sign, Godot rotation track, Roblox follow', async () => {
  const { godotSceneFrom } = await import('../src/export/godot/scene.ts');
  const { robloxEffectFrom } = await import('../src/export/roblox/fromPlan.ts');
  const doc = JSON.parse(readFileSync('tests/fixtures/feature-follow-motion.json', 'utf8'));
  const r = unrealEffectFrom(doc);
  assert.ok(r.ok);
  const e = r.value.emitters.find(x => x.followMotion);
  assert.equal(e?.followMotion, 'backward');
  assert.equal(unityEffectFrom(r.value).effect.emitters.find(x => x.name === e!.name)?.followMotion, -1);
  assert.match(godotSceneFrom(r.value).tscn, /:quaternion"/);
  const rb = robloxEffectFrom(doc);
  assert.ok(rb.ok && rb.value.emitters.some(x => x.follow === -1));
});
