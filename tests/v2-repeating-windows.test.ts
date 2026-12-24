// A Schedule set to repeat opens its window again and again, for every node that has a window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { compileParticlePreview } from '../src/graph/toParticles.ts';
import { compilePathPreview } from '../src/graph/toPaths.ts';
import { lightIntensityAt } from '../src/graph/lightIntensity.ts';
import { layerTint, pathTintAmount } from '../src/graph/pathColor.ts';
import { compileLifeCurve } from '../src/render/billboardLife.ts';
import { timelineInfo } from '../src/render/timeline.ts';
import { sampleParticlesAtTick } from '../src/runtime/particles.ts';
import { spansOf } from '../src/runtime/spans.ts';
import { framesOf } from '../src/runtime/meshPose.ts';
import { bakeTrailFrames } from '../src/export/trailBake.ts';
import { rateTrack } from '../src/export/rateTrack.ts';
import { changedTicks } from '../src/export/onTrack.ts';
import { unrealEffectFrom } from '../src/export/unreal/fromPlan.ts';
import { robloxEffectFrom } from '../src/export/roblox/fromPlan.ts';
import type { EffectDocumentV2 } from '../src/model/types.ts';

const white = () => ({ srgb: '#FFFFFF', alpha: 1 });

/** `beat` opens for `length` ticks at 10, 10 + every, ... (`count` times); a follower flies 1 m along +X in 20 ticks each time. */
function repeating({ length = 20, every = 40, count = 3, follow = {} as Record<string, unknown> } = {}) {
  const d = createBlankDocument('t', 'T') as EffectDocumentV2, g = d.graphs[0];
  d.durationTicks = 150;
  d.anchors.find(a => a.id === 'source')!.position = [0, 1, 0];
  d.anchors.find(a => a.id === 'target')!.position = [1, 1, 0];
  const add = (id: string, type: string, params: Record<string, unknown> = {}) => { g.nodes.push({ id, type, definitionVersion: 1, label: id, enabled: true, randomStreamId: `rs-${id}`, params } as never); };
  const wire = (from: string, to: string) => { const [s, sp] = from.split('.'), [t, tp] = to.split('.'); g.edges.push({ id: `e${g.edges.length}`, source: { nodeId: s, port: sp }, target: { nodeId: t, port: tp }, order: g.edges.length } as never); };
  add('beat', 'Schedule', { startTicks: 10, durationTicks: length, mode: 'repeat', repeatIntervalTicks: every, repeatCount: count });
  add('line', 'LinePath'); wire('node-source.out', 'line.start'); wire('node-target.out', 'line.end');
  add('mat', 'Material', { template: 'SpriteUnlit', tint: white() });
  add('ink', 'Material', { template: 'RibbonUnlit', tint: white() });
  const fly = () => { add('fly', 'PathFollower', { durationTicks: 20, easing: 'linear', ...follow }); wire('line.paths', 'fly.paths'); wire('beat.window', 'fly.window'); };
  const show = (id: string, type: string, anchor: string, params: Record<string, unknown> = {}, window = 'beat.window') => {
    add(id, type, params); wire(anchor, `${id}.anchor`); wire(window, `${id}.window`); if (type !== 'PointLight') wire(type === 'RingRenderer' ? 'ink.material' : 'mat.material', `${id}.material`); wire(`${id}.visual`, 'node-output.visual');
  };
  return { d, add, wire, fly, show };
}
const planOf = (d: unknown) => { const r = compileParticlePreview(d, { ribbonsHandled: true }); assert.ok(r.ok, r.ok ? '' : r.errors.map(e => e.message).join(' ')); return Object.assign(r.value, { warnings: r.warnings }); };
const ribbonAt = (d: unknown, tick: number) => { const r = compilePathPreview(d, tick); assert.ok(r.ok, r.ok ? '' : r.errors.map(e => e.message).join(' ')); return r.value.layers[0]; };
const at = (d: Parameters<typeof sampleParticlesAtTick>[0], tick: number) => { const r = sampleParticlesAtTick(d, tick); assert.ok(r.ok); return r.value.particles; };
const near = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= eps, `[${a}] should be [${b}]`));

test('a sprite, a prop and a trail in place show at every opening, and only then', () => {
  const { d, show } = repeating();
  show('sp', 'SpriteRenderer', 'node-source.out'); show('pm', 'PropMesh', 'node-source.out'); show('mt', 'MotionTrail', 'node-source.out');
  for (const s of planOf(d).systems) assert.deepEqual([5, 15, 35, 55, 75, 95, 120].map(t => at(s.descriptor, t).length), [0, 1, 0, 1, 0, 1, 0], s.id);
});

test('overlapping openings in place overlap: one ring after another', () => {
  const { d, show } = repeating({ length: 30, every: 15 });
  show('sp', 'SpriteRenderer', 'node-source.out');
  assert.deepEqual([12, 27, 45, 60].map(t => at(planOf(d).systems[0].descriptor, t).length), [1, 2, 2, 1]);
  const r = repeating({ length: 30, every: 15 });
  r.show('rr', 'RingRenderer', 'node-source.out', { radius: { domain: 'normalized', interpolation: 'linear', keys: [{ x: 0, y: 0.1 }, { x: 1, y: 1 }] } });
  const rings = ribbonAt(r.d, 27).paths;
  assert.equal(rings.length, 2);
  assert.equal(new Set(rings.map(p => p.id)).size, 2);
  assert.equal(ribbonAt(r.d, 5).active, false);
});

test('a follower flies its path again at every opening, with its riders', () => {
  const { d, fly, show } = repeating();
  fly(); show('sp', 'SpriteRenderer', 'fly.anchor');
  const p = planOf(d), s = p.systems[0].descriptor;
  assert.deepEqual(s.sourceTrack!.restarts, [50, 90]);
  for (const start of [10, 50, 90]) near(at(s, start + 10)[0].position, [0.5, 1, 0], 1e-3);
  assert.ok(at(s, 50)[0].velocity[0] >= 0, 'the jump back to the start is not a movement');
  assert.deepEqual(p.followers[0].flights, [10, 50, 90]);
  assert.deepEqual(timelineInfo(p, null).markers.filter(m => m.kind === 'arrival').map(m => m.tick), [30, 70, 110]);
  assert.equal(p.warnings.length, 0);
});

test('an opening before the flight is over starts it over, and says so', () => {
  const { d, fly, show } = repeating({ length: 20, every: 15 });
  fly(); show('sp', 'SpriteRenderer', 'fly.anchor');
  const p = planOf(d);
  assert.ok(p.warnings.some(w => w.nodeId === 'fly' && /Repeat interval to 20/.test(w.message)));
  assert.deepEqual([12, 27, 42].map(t => at(p.systems[0].descriptor, t).length), [1, 1, 1], 'never two riders on one point');
});

test('arrivals of every flight fire bursts, flashes and the windows they start', () => {
  const { d, add, wire, fly, show } = repeating();
  fly();
  add('hit', 'Schedule', { startTicks: 0, durationTicks: 8, mode: 'window' }); wire('fly.arrival', 'hit.trigger');
  show('boom', 'SpriteRenderer', 'node-target.out', {}, 'hit.window');
  add('em', 'Emitter', { shape: 'sphere', burst: 5, rate: 0 }); wire('fly.arrival', 'em.trigger'); add('bb', 'BillboardRenderer'); wire('em.particles', 'bb.particles'); wire('mat.material', 'bb.material'); wire('bb.visual', 'node-output.visual');
  const p = planOf(d), bursts = (id: string) => p.systems.find(s => s.id === id)!.descriptor.bursts;
  assert.deepEqual(bursts('boom').map(b => b.tick), [30, 70, 110]);
  assert.deepEqual(bursts('em').map(b => [b.tick, b.count]), [[30, 5], [70, 5], [110, 5]]);
  for (const b of bursts('em')) near(b.position!, [1, 1, 0], 1e-3);
});

test('riders of one flight arriving apart open a window once per flight', () => {
  const { d, add, wire, show } = repeating({ length: 30, count: 2 });
  add('star', 'RadialPath', { count: 3, lengthMin: 1, lengthMax: 1 }); wire('node-source.out', 'star.center');
  add('fly', 'PathFollower', { durationTicks: 15, stagger: 5 }); wire('star.paths', 'fly.paths'); wire('beat.window', 'fly.window');
  add('hit', 'Schedule', { startTicks: 0, durationTicks: 8, mode: 'window' }); wire('fly.arrival', 'hit.trigger');
  show('boom', 'SpriteRenderer', 'node-target.out', {}, 'hit.window');
  assert.deepEqual(planOf(d).systems[0].descriptor.bursts.map(b => b.tick), [25, 65]);
});

test('an emitter streams only while the window is open, with its rate curve at each opening', () => {
  const { d, add, wire } = repeating();
  add('em', 'Emitter', { shape: 'sphere', burst: 0, rate: 60, lifetimeMin: 0.05, lifetimeMax: 0.05, rateOverWindow: { domain: 'normalized', interpolation: 'linear', keys: [{ x: 0, y: 2 }, { x: 1, y: 0 }] } });
  wire('node-source.out', 'em.anchor'); wire('beat.window', 'em.window'); add('bb', 'BillboardRenderer'); wire('em.particles', 'bb.particles'); wire('mat.material', 'bb.material'); wire('bb.visual', 'node-output.visual');
  const s = planOf(d).systems[0].descriptor, born = at(s, 149) && Array.from({ length: 150 }, (_, t) => at(s, t).filter(p => p.birthTick === t).length), sum = (a: number, b: number) => born.slice(a, b).reduce((x, y) => x + y, 0);
  assert.deepEqual([sum(0, 10), sum(30, 50), sum(70, 90), sum(110, 150)], [0, 0, 0, 0]);
  for (const start of [10, 50, 90]) { assert.ok(Math.abs(sum(start, start + 20) - 21) <= 1, `${sum(start, start + 20)}`); assert.ok(sum(start, start + 10) > sum(start + 10, start + 20)); }
  const track = rateTrack(s, 150), rateAt = (t: number) => track.filter(([k]) => k <= t).at(-1)?.[1] ?? 0;
  assert.deepEqual([5, 10, 35, 50, 75, 90, 120].map(rateAt), [0, 120, 0, 120, 0, 120, 0]);
});

test('a light comes on at every opening', () => {
  const { d, show } = repeating();
  show('pl', 'PointLight', 'node-source.out', { intensity: 10 });
  const l = planOf(d).lights[0], curve = compileLifeCurve(l.intensityOverWindow);
  assert.deepEqual(spansOf(l).map(s => [s.startTick, s.endTick]), [[10, 30], [50, 70], [90, 110]]);
  assert.deepEqual([9, 35, 80, 115].map(t => lightIntensityAt(l, curve, t)), [0, 0, 0, 0]);
  assert.ok(lightIntensityAt(l, curve, 52) > 0 && lightIntensityAt(l, curve, 52) === lightIntensityAt(l, curve, 12));
});

test('ribbons, Time progress and star paths follow the openings', () => {
  const { d, add, wire } = repeating();
  add('clock', 'Time'); wire('beat.window', 'clock.window'); wire('clock.progress', 'ink.opacity');
  add('rr', 'RibbonRenderer', { width: 0.1 }); wire('line.paths', 'rr.paths'); wire('ink.material', 'rr.material'); wire('beat.window', 'rr.window'); wire('rr.visual', 'node-output.visual');
  assert.deepEqual([5, 15, 35, 55, 95, 115].map(t => ribbonAt(d, t).active), [false, true, false, true, true, false]);
  for (const start of [10, 50, 90]) assert.ok(Math.abs(ribbonAt(d, start + 5).opacity - 0.25) < 1e-6);

  const star = repeating();
  star.add('star', 'RadialPath', { count: 4 }); star.wire('node-source.out', 'star.center'); star.wire('beat.window', 'star.window');
  star.add('rr', 'RibbonRenderer', { width: 0.1 }); star.wire('star.paths', 'rr.paths'); star.wire('ink.material', 'rr.material'); star.wire('rr.visual', 'node-output.visual');
  assert.deepEqual([5, 15, 35, 55].map(t => ribbonAt(star.d, t).paths.length), [0, 4, 0, 4]);
  assert.notDeepEqual(ribbonAt(star.d, 15).paths[0].points.at(-1), ribbonAt(star.d, 55).paths[0].points.at(-1), 'each opening throws a new star');
});

test('a trail does not draw a line from the end of one flight to the start of the next', () => {
  const { d, add, fly, show } = repeating();
  fly(); add('always', 'Schedule', { startTicks: 0, durationTicks: 150, mode: 'window' }); show('mt', 'MotionTrail', 'fly.anchor', { history: 0.2 }, 'always.window');
  const p = planOf(d), baked = bakeTrailFrames(p.trails[0], p.systems[0].descriptor, 150, 1);
  for (const f of baked) for (const path of f.paths) for (let i = 1; i < path.points.length; i++) assert.ok(path.points[i][0] >= path.points[i - 1][0] - 0.02, `backwards at tick ${f.tick}`);
  assert.ok(baked.find(f => f.tick === 60)!.paths.length > 0);
});

test('a 3D object riding again starts each flight turned like the first', () => {
  const { d, fly, show } = repeating();
  fly(); show('pm', 'PropMesh', 'fly.anchor', { facing: 'path' });
  const p = planOf(d), f = framesOf(p.meshes[0], p.systems[0].descriptor)![0].frames;
  near(f[45], f[5], 1e-9);
});

test('colour by path and colour over window start afresh each time', () => {
  const tint = { colors: [white()], from: [10], ticks: 10, flights: [10, 50] };
  assert.deepEqual([10, 15, 30, 50, 55].map(t => pathTintAmount(tint, 0, t)), [0, 0.5, 1, 0, 0.5]);
  const fade = layerTint({ color: white(), colorOverWindow: { stops: [{ position: 0, color: white() }, { position: 1, color: { srgb: '#000000', alpha: 1 } }] } }, 0, { startTick: 0, endTick: 30, spans: [{ startTick: 0, endTick: 10 }, { startTick: 20, endTick: 30 }] }).gain!;
  assert.deepEqual(fade.filter(([, v]) => v === 1 || v === 0), [[0, 1], [10, 0], [20, 1], [30, 0]]);
});

test('keys for engines hold a rest instead of drifting through it', () => {
  assert.deepEqual(changedTicks({ startTick: 5, positions: [[0, 0, 0], [1, 0, 0], [1, 0, 0], [1, 0, 0], [0, 0, 0]] }, v => [v[0]]), [[5, [0]], [6, [1]], [8, [1]], [9, [0]]]);
});

test('exports carry every opening', () => {
  const { d, fly, show } = repeating();
  fly(); show('sp', 'SpriteRenderer', 'fly.anchor'); show('mt', 'MotionTrail', 'fly.anchor'); show('pl', 'PointLight', 'fly.anchor');
  const ir = unrealEffectFrom(d);
  assert.ok(ir.ok);
  const sprite = ir.value.emitters.find(e => e.name.startsWith('sp'))!;
  assert.deepEqual(sprite.bursts.map(b => b.tick), [10, 50, 90]);
  assert.equal(ir.value.trails?.length ?? 0, 0, 'no engine trail can start over by itself');
  const frames = ir.value.ribbons.find(r => r.name.startsWith('mt'))!.frames;
  for (const start of [10, 50, 90]) assert.ok(frames.some(f => f.tick > start && f.tick < start + 20 && (f.paths?.length ?? 0) > 0), `no trail in the flight at ${start}`);
  assert.ok(ir.value.lights![0].intensity.filter(([, v]) => v === 0).length >= 3);
  const rbx = robloxEffectFrom(d);
  assert.ok(rbx.ok);
  assert.deepEqual(rbx.value.emitters.find(e => e.name.startsWith('sp'))!.bursts.map(b => b.tick), [10, 50, 90]);
});
