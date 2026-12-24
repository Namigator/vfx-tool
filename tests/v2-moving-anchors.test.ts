// Everything that hangs on an anchor can hang on a moving one: a PathFollower, or an OffsetAnchor on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { compileParticlePreview } from '../src/graph/toParticles.ts';
import { compilePathPreview } from '../src/graph/toPaths.ts';
import { sampleParticlesAtTick } from '../src/runtime/particles.ts';
import { framesOf } from '../src/runtime/meshPose.ts';
import { rotate } from '../src/runtime/rotate.ts';
import { unrealEffectFrom } from '../src/export/unreal/fromPlan.ts';
import { unityEffectFrom } from '../src/export/unity/fromUnreal.ts';
import { godotSceneFrom } from '../src/export/godot/scene.ts';
import { robloxEffectFrom } from '../src/export/roblox/fromPlan.ts';
import type { EffectDocumentV2, Vec3 } from '../src/model/types.ts';

const white = () => ({ srgb: '#FFFFFF', alpha: 1 });

/** A straight flight along +X at a constant speed: x(tick) = tick / 60 metres, from the Source to 1 m away. */
function flight(root?: Partial<EffectDocumentV2['rootTransform']>) {
  const d = createBlankDocument('t', 'T') as EffectDocumentV2, g = d.graphs[0];
  d.durationTicks = 120;
  Object.assign(d.rootTransform, root);
  d.anchors.find(a => a.id === 'source')!.position = [0, 1, 0];
  d.anchors.find(a => a.id === 'target')!.position = [1, 1, 0];
  const add = (id: string, type: string, params: Record<string, unknown> = {}) => { g.nodes.push({ id, type, definitionVersion: 1, label: id, enabled: true, randomStreamId: `rs-${id}`, params } as never); return id; };
  const wire = (from: string, to: string) => { const [s, sp] = from.split('.'), [t, tp] = to.split('.'); g.edges.push({ id: `e${g.edges.length}`, source: { nodeId: s, port: sp }, target: { nodeId: t, port: tp }, order: g.edges.length } as never); };
  add('always', 'Schedule', { startTicks: 0, durationTicks: 120, mode: 'window' });
  add('line', 'LinePath'); wire('node-source.out', 'line.start'); wire('node-target.out', 'line.end');
  add('fly', 'PathFollower', { durationTicks: 60, easing: 'linear' }); wire('line.paths', 'fly.paths'); wire('always.window', 'fly.window');
  add('mat', 'Material', { template: 'SpriteUnlit', tint: white() });
  add('ink', 'Material', { template: 'RibbonUnlit', tint: white() });
  const swarm = (params: Record<string, unknown> = {}) => {
    add('em', 'Emitter', { shape: 'point', burst: 0, rate: 30, speedMin: 2, speedMax: 2, lifetimeMin: 1, lifetimeMax: 1, ...params }); wire('always.window', 'em.window');
    add('bb', 'BillboardRenderer'); wire('mat.material', 'bb.material'); wire('bb.visual', 'node-output.visual');
  };
  const ribbon = (from: string) => { add('rr', 'RibbonRenderer', { width: 0.1 }); wire(from, 'rr.paths'); wire('ink.material', 'rr.material'); wire('rr.visual', 'node-output.visual'); };
  return { d, add, wire, swarm, ribbon };
}
const planOf = (d: unknown) => { const r = compileParticlePreview(d, { ribbonsHandled: true }); assert.ok(r.ok, r.ok ? '' : r.errors.map(e => e.message).join(' ')); return r.value; };
const pathsAt = (d: unknown, tick: number) => { const r = compilePathPreview(d, tick); assert.ok(r.ok, r.ok ? '' : r.errors.map(e => e.message).join(' ')); return r.value.layers[0].paths; };
const near = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `[${a}] should be [${b}]`));
const systemOf = (d: unknown, id: string) => planOf(d).systems.find(s => s.id === id)!.descriptor;

test('an offset on a moving point moves with it: sprite, light, prop and trail', () => {
  const { d, add, wire } = flight();
  add('above', 'OffsetAnchor', { offset: [0, 0.5, 0] }); wire('fly.anchor', 'above.anchor');
  for (const [id, type, params] of [['sp', 'SpriteRenderer', { size: 0.5 }], ['pm', 'PropMesh', {}], ['mt', 'MotionTrail', {}]] as const) {
    add(id, type, params); wire('above.out', `${id}.anchor`); wire('mat.material', `${id}.material`); wire('always.window', `${id}.window`); wire(`${id}.visual`, 'node-output.visual');
  }
  add('pl', 'PointLight'); wire('above.out', 'pl.anchor'); wire('always.window', 'pl.window'); wire('pl.visual', 'node-output.visual');
  const plan = planOf(d);
  for (const id of ['sp', 'pm', 'mt']) near(plan.systems.find(s => s.id === id)!.descriptor.sourceTrack!.positions[30], [0.5, 1.5, 0], 1e-3);
  near(plan.lights[0].track!.positions[30], [0.5, 1.5, 0], 1e-3);
});

test('an offset is in the effect\'s own space: a turned and scaled effect turns and scales it', () => {
  const half = Math.SQRT1_2, { d, add, wire } = flight({ position: [3, 0, 0], rotation: [0, half, 0, half], scale: 2 });
  add('ahead', 'OffsetAnchor', { offset: [1, 0, 0] }); wire('fly.anchor', 'ahead.anchor');
  add('sp', 'SpriteRenderer'); wire('ahead.out', 'sp.anchor'); wire('mat.material', 'sp.material'); wire('always.window', 'sp.window'); wire('sp.visual', 'node-output.visual');
  // +X turns to -Z about Y: 0.5 m flown + 1 m ahead, doubled.
  near(systemOf(d, 'sp').sourceTrack!.positions[30], [3, 2, -3], 2e-3);
});

test('attraction follows its moving centre', () => {
  const { d, wire, swarm, add } = flight();
  swarm({ speedMin: 0, speedMax: 0, lifetimeMin: 2, lifetimeMax: 2 }); wire('node-source.out', 'em.anchor');
  add('pull', 'Attract', { acceleration: 40, softRadius: 0.3, killRadius: 0 }); add('drag', 'Drag', { coefficient: 8 });
  wire('em.particles', 'pull.particles'); wire('fly.anchor', 'pull.anchor'); wire('pull.particles', 'drag.particles'); wire('drag.particles', 'bb.particles');
  const s = systemOf(d, 'drag'), op = s.operators.find(o => o.kind === 'attract')!;
  assert.ok(op.kind === 'attract' && op.centers?.length === 1);
  const r = sampleParticlesAtTick(s, 110);
  assert.ok(r.ok);
  const old = r.value.particles.filter(p => p.ageTicks > 60);
  assert.ok(old.length > 5);
  for (const p of old) assert.ok(p.position[0] > 0.7, `a particle stayed at x ${p.position[0]} while its centre went to 1`);
});

test('an emitter aims at a moving target, and from a moving source at a still one', () => {
  const a = flight();
  a.swarm(); a.add('below', 'OffsetAnchor', { offset: [0, -1, 0] }); a.wire('node-source.out', 'below.anchor'); a.wire('below.out', 'em.anchor'); a.wire('fly.anchor', 'em.aim'); a.wire('em.particles', 'bb.particles');
  const s = systemOf(a.d, 'em'), r = sampleParticlesAtTick(s, 59);
  assert.ok(r.ok);
  const last = r.value.particles.find(p => p.ageTicks <= 1)!, first = r.value.particles.find(p => p.birthTick <= 2)!;
  near(first.velocity.map(v => v / 2), [0, 1, 0], 0.05);
  near(last.velocity.map(v => v / 2), [Math.SQRT1_2, Math.SQRT1_2, 0], 0.05);

  const b = flight();
  b.swarm(); b.wire('fly.anchor', 'em.anchor'); b.wire('node-source.out', 'em.aim'); b.wire('em.particles', 'bb.particles');
  const back = sampleParticlesAtTick(systemOf(b.d, 'em'), 40);
  assert.ok(back.ok);
  for (const p of back.value.particles.filter(q => q.birthTick > 5)) near(p.velocity, [-2, 0, 0], 1e-6);
});

test('a still prop keeps pointing at something that moves', () => {
  const { d, add, wire } = flight();
  add('below', 'OffsetAnchor', { offset: [0, -1, 0] }); wire('node-source.out', 'below.anchor');
  add('pm', 'PropMesh', { facing: 'aim', pivot: 'center' }); wire('below.out', 'pm.anchor'); wire('fly.anchor', 'pm.aim'); wire('mat.material', 'pm.material'); wire('always.window', 'pm.window'); wire('pm.visual', 'node-output.visual');
  const plan = planOf(d), layer = plan.meshes[0], frames = framesOf(layer, plan.systems[0].descriptor)!;
  near(rotate(frames[0].frames[0], [0, 1, 0]), [0, 1, 0], 1e-6);
  near(rotate(frames[0].frames[60], [0, 1, 0]), [Math.SQRT1_2, Math.SQRT1_2, 0], 1e-3);
});

test('paths and rings hang on moving points, one per path of the follower', () => {
  const { d, add, wire, ribbon } = flight();
  add('beam', 'LinePath'); wire('node-target.out', 'beam.start'); wire('fly.anchor', 'beam.end'); ribbon('beam.paths');
  const end = (tick: number) => pathsAt(d, tick)[0].points.at(-1)!;
  near(end(0), [0, 1, 0], 1e-3); near(end(30), [0.5, 1, 0], 1e-3); near(end(100), [1, 1, 0], 1e-3);

  const many = flight();
  many.add('star', 'RadialPath', { count: 3, lengthMin: 1, lengthMax: 1 }); many.wire('node-source.out', 'star.center');
  many.add('spread', 'PathFollower', { durationTicks: 60 }); many.wire('star.paths', 'spread.paths'); many.wire('always.window', 'spread.window');
  many.add('ring', 'RingPath', { radius: 0.2 }); many.wire('spread.anchor', 'ring.center'); many.ribbon('ring.paths');
  const rings = pathsAt(many.d, 60);
  assert.equal(rings.length, 3);
  assert.equal(new Set(rings.map(r => r.id)).size, 3);
  assert.ok(Math.hypot(...rings[0].points[0].map((v, i) => v - rings[1].points[0][i])) > 0.05, 'the rings should have moved apart');
});

test('a star thrown from each of several moving points has its own rays', () => {
  const { d, add, wire, ribbon } = flight();
  add('fan', 'RadialPath', { count: 2, lengthMin: 1, lengthMax: 1 }); wire('node-source.out', 'fan.center');
  add('spread', 'PathFollower', { durationTicks: 60 }); wire('fan.paths', 'spread.paths'); wire('always.window', 'spread.window');
  add('star', 'RadialPath', { count: 3 }); wire('spread.anchor', 'star.center'); ribbon('star.paths');
  const rays = pathsAt(d, 60), dir = (i: number) => rays[i].points[1].map((v, k) => v - rays[i].points[0][k]);
  assert.equal(rays.length, 6);
  assert.notDeepEqual(dir(0), dir(3));
});

test('a path hung on a follower of itself is a cycle, not an endless compile', () => {
  const { d, add, wire, ribbon } = flight();
  add('loop', 'LinePath'); add('rider', 'PathFollower', { durationTicks: 60 });
  wire('node-source.out', 'loop.start'); wire('rider.anchor', 'loop.end'); wire('loop.paths', 'rider.paths'); wire('always.window', 'rider.window'); ribbon('loop.paths');
  const r = compilePathPreview(d, 0);
  assert.ok(!r.ok);
  assert.equal(r.errors[0].code, 'GRAPH_CYCLE');
});

test('every engine gets the moving centre and the moving aim', () => {
  const { d, add, wire, swarm } = flight();
  swarm({ shape: 'cone', coneAngle: 0.2 }); wire('node-source.out', 'em.anchor'); wire('fly.anchor', 'em.aim');
  add('pull', 'Attract', { acceleration: 20 }); add('swirl', 'Vortex', { tangential: 10 });
  wire('em.particles', 'pull.particles'); wire('fly.anchor', 'pull.anchor'); wire('pull.particles', 'swirl.particles'); wire('fly.anchor', 'swirl.anchor'); wire('node-source.out', 'swirl.aim'); wire('swirl.particles', 'bb.particles');
  const ir = unrealEffectFrom(d);
  assert.ok(ir.ok);
  const e = ir.value.emitters[0], at30 = (track: [number, Vec3][] | undefined) => track!.find(([t]) => t === 30)![1];
  near(at30(e.attract!.track), [50, 0, 0], 0.5); near(at30(e.vortex!.track), [50, 0, 0], 0.5);
  assert.ok(e.axisTrack!.length >= 1 && e.vortex!.axisTrack!.length >= 1);

  const unity = unityEffectFrom(ir.value).effect.emitters[0], i = unity.attractTrackTicks.indexOf(30);
  near(unity.attractTrackPositions.slice(i * 3, i * 3 + 3), [0.5, 0, 0], 0.01);
  const godot = JSON.stringify(godotSceneFrom(ir.value));
  for (const track of ['bb_attract:position', 'bb_vortex:position', 'bb_vortex:quaternion']) assert.ok(godot.includes(track), `Godot has no ${track} track`);

  const rbx = flight();
  rbx.swarm({ shape: 'cone', coneAngle: 0.2 }); rbx.add('below', 'OffsetAnchor', { offset: [0, -1, 0] }); rbx.wire('node-source.out', 'below.anchor'); rbx.wire('below.out', 'em.anchor'); rbx.wire('fly.anchor', 'em.aim'); rbx.wire('em.particles', 'bb.particles');
  const roblox = robloxEffectFrom(rbx.d);
  assert.ok(roblox.ok);
  near(roblox.value.emitters[0].aim!.at(-1)![1], [Math.SQRT1_2, Math.SQRT1_2, 0], 0.01);
});
