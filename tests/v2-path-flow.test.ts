// PathFlow: a path carries the particles of an emitter from its start to its end, in the editor and in every export.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { compileParticlePreview } from '../src/graph/toParticles.ts';
import { ParticleSimulation, type ParticleEmitterDescriptor } from '../src/runtime/particles.ts';
import { evenFlow, flowAt } from '../src/export/flowKeys.ts';
import { unrealEffectFrom } from '../src/export/unreal/fromPlan.ts';
import { unityEffectFrom } from '../src/export/unity/fromUnreal.ts';
import { godotSceneFrom } from '../src/export/godot/scene.ts';
import { robloxEffectFrom } from '../src/export/roblox/fromPlan.ts';
import type { EffectDocumentV2 } from '../src/model/types.ts';

type Params = Record<string, unknown>;
const near = (a: readonly number[], b: readonly number[], tolerance: number, what: string) => assert.ok(Math.hypot(...a.map((v, i) => v - b[i])) <= tolerance, `${what}: ${a} should be ${b}`);

/** Emitter at Source -> PathFlow along a Source -> Target path -> sprites. Source (0, 1, 0), Target (4, 1, 0). */
function swarm({ emitter = {}, flow = {}, path = ['LinePath', {}], forces = [] }: { emitter?: Params; flow?: Params; path?: [string, Params]; forces?: [string, Params][] } = {}): EffectDocumentV2 {
  const doc = createBlankDocument('swarm', 'swarm') as EffectDocumentV2;
  doc.durationTicks = 120;
  for (const a of doc.anchors) a.position = a.id === 'target' ? [4, 1, 0] : [0, 1, 0];
  const g = doc.graphs[0];
  const add = (id: string, type: string, params: Params = {}) => g.nodes.push({ id, type, definitionVersion: 1, label: id, enabled: true, randomStreamId: `rs-${id}`, params } as never);
  let edges = 0;
  const wire = (from: string, to: string) => { const [a, ap] = from.split('.'), [b, bp] = to.split('.'); g.edges.push({ id: `e-${++edges}`, source: { nodeId: a, port: ap }, target: { nodeId: b, port: bp }, order: edges }); };
  add('win', 'Schedule', { startTicks: 0, durationTicks: 60, mode: 'window' });
  add('emit', 'Emitter', { shape: 'sphere', radius: 0.2, burst: 0, rate: 30, speedMin: 0, speedMax: 0, lifetimeMin: 1, lifetimeMax: 1, ...emitter });
  wire('node-source.out', 'emit.anchor'); wire('win.window', 'emit.window');
  add('path', path[0], path[1]);
  if (path[0] === 'RadialPath') wire('node-source.out', 'path.center'); else { wire('node-source.out', 'path.start'); wire('node-target.out', 'path.end'); }
  let last = 'emit.particles';
  forces.forEach(([type, params], i) => { add(`f${i}`, type, params); wire(last, `f${i}.particles`); last = `f${i}.particles`; });
  add('flow', 'PathFlow', flow); wire(last, 'flow.particles'); wire('path.paths', 'flow.paths');
  add('mat', 'Material', { template: 'SpriteUnlit', tint: { srgb: '#FFFFFF', alpha: 1 } }); add('bb', 'BillboardRenderer');
  wire('flow.particles', 'bb.particles'); wire('mat.material', 'bb.material');
  wire('bb.visual', 'node-output.visual');
  return doc;
}

function descriptor(doc: EffectDocumentV2): ParticleEmitterDescriptor {
  const r = compileParticlePreview(doc, { ribbonsHandled: true, audioHandled: true });
  assert.ok(r.ok, r.ok ? '' : r.errors.map(e => e.message).join('; '));
  return r.value.systems[0].descriptor;
}

/** Every particle's position and velocity per tick, and where it was born. */
function tracks(d: ParticleEmitterDescriptor) {
  const made = ParticleSimulation.create(d);
  assert.ok(made.ok);
  const sim = made.value, out = new Map<string, { born: number[]; at: { age: number; position: number[]; velocity: number[] }[] }>();
  for (;;) {
    for (const p of sim.snapshot().particles) {
      if (!out.has(p.id)) out.set(p.id, { born: p.position, at: [] });
      assert.ok(!('flow' in p), 'the carried speed stays inside the simulation');
      out.get(p.id)!.at.push({ age: p.ageTicks, position: p.position, velocity: p.velocity });
    }
    if (sim.tick >= d.durationTicks || !sim.step().ok) return [...out.values()];
  }
}

test('each particle keeps its place around the path and travels its whole length over its life', () => {
  for (const { born, at } of tracks(descriptor(swarm())).slice(0, 20)) {
    for (const { age, position, velocity } of at) {
      near(position, [born[0] + (4 * age) / 60, born[1], born[2]], 1e-6, `age ${age}`);
      near(velocity, [4, 0, 0], 1e-6, 'speed');
    }
  }
});

test('a fixed travel time arrives early and waits at the end; easing shapes the way', () => {
  for (const { born, at } of tracks(descriptor(swarm({ flow: { durationTicks: 20, easing: 'easeOut' } }))).slice(0, 5)) {
    near(at[10].position, [born[0] + 3, born[1], born[2]], 1e-6, 'half the time, three quarters of the way');
    near(at[40].position, [born[0] + 4, born[1], born[2]], 1e-6, 'waiting');
    near(at[40].velocity, [0, 0, 0], 1e-9, 'still');
  }
});

test('drag slows a particle\'s own drift, never the ride', () => {
  const doc = swarm({ emitter: { shape: 'cone', coneAngle: 0, direction: [0, 1, 0], radius: 0, speedMin: 2, speedMax: 2 }, forces: [['Drag', { coefficient: 6 }]] });
  for (const { born, at } of tracks(descriptor(doc)).slice(0, 5)) {
    const end = at.at(-1)!;
    assert.ok(Math.abs(end.position[0] - born[0] - (4 * end.age) / 60) < 1e-6);
    assert.ok(end.position[1] - born[1] > 0.2 && end.position[1] - born[1] < 0.4, 'drift 2 / 6 m');
  }
});

test('several paths share the particles out evenly', () => {
  const d = descriptor(swarm({ path: ['RadialPath', { mode: 'disc', count: 3, lengthMin: 2, lengthMax: 2 }] }));
  const flow = d.operators.find(o => o.kind === 'flow')!;
  assert.ok(flow.kind === 'flow' && flow.paths.length === 3);
  const ends = tracks(d).filter(t => t.at.length > 50).map(t => t.at[50].position.map((v, k) => Math.round((v - t.born[k]) * 100) / 100).join());
  const counts = [...new Set(ends)].map(e => ends.filter(x => x === e).length);
  assert.equal(counts.length, 3);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
});

test('it needs one path, and says so', () => {
  const doc = swarm(), g = doc.graphs[0];
  g.edges = g.edges.filter(e => e.target.port !== 'paths');
  const r = compileParticlePreview(doc, { ribbonsHandled: true, audioHandled: true });
  assert.ok(!r.ok && r.errors.some(e => e.nodeId === 'flow' && /path/.test(e.message)));
});

const HELIX: [string, Params] = ['HelixPath', { radius: 0.5, turns: 2 }];

test('Unreal carries the path as keys, exact for every lifetime', () => {
  const doc = swarm({ path: HELIX, emitter: { lifetimeMin: 0.5, lifetimeMax: 1.5 } }), ir = unrealEffectFrom(doc);
  assert.ok(ir.ok);
  const e = ir.value.emitters[0], flow = e.flow!;
  assert.equal(flow.seconds, 0);
  assert.deepEqual([e.lifetimeSecMin, e.lifetimeSecMax], [0.5, 1.5]);
  for (const { born, at } of tracks(descriptor(doc)).slice(0, 10)) {
    const life = at.length;
    const p = at[Math.floor(life / 2)], o = flowAt(flow.keys, p.age / life);
    if (at.at(-1)!.age < 25) continue;
    near([o[0] / 100, o[2] / 100], [p.position[0] - born[0], p.position[1] - born[1]], 0.05, 'half way');
  }
  const fixed = unrealEffectFrom(swarm({ flow: { durationTicks: 30 } }));
  assert.ok(fixed.ok && fixed.value.emitters[0].flow!.seconds === 0.5);
  near(flowAt(fixed.value.emitters[0].flow!.keys, 1), [400, 0, 0], 0.1, 'the end in cm');
});

test('Unity and Godot get a speed over life that adds up to the path', () => {
  const ir = unrealEffectFrom(swarm({ path: HELIX, emitter: { lifetimeMin: 0.8, lifetimeMax: 1.2 } }));
  assert.ok(ir.ok);
  const { e, speed, evened } = evenFlow(ir.value.emitters[0]);
  assert.ok(evened && e.lifetimeSecMin === 1 && e.lifetimeSecMax === 1);
  const sum = [0, 0, 0];
  let furthest = 0;
  for (let i = 1; i < speed!.length; i++) {
    for (let k = 0; k < 3; k++) sum[k] += ((speed![i][1][k] + speed![i - 1][1][k]) / 2) * (speed![i][0] - speed![i - 1][0]);
    furthest = Math.max(furthest, Math.hypot(...sum.map((v, k) => v - flowAt(ir.value.emitters[0].flow!.keys, speed![i][0])[k])));
  }
  assert.ok(furthest < 3, `at most 3 cm off the path, was ${furthest}`);
  const unity = unityEffectFrom(ir.value).effect, u = unity.emitters[0];
  assert.equal(u.flowKeysSpeed.length, u.flowKeysT.length * 3);
  assert.equal(u.lifetimeMin, u.lifetimeMax);
  assert.match(godotSceneFrom(ir.value).tscn, /directional_velocity_curve = SubResource/);
});

test('Roblox: riding emitters take the particles along, together emitting as many as the editor', () => {
  const doc = swarm({ emitter: { radius: 0 } }), r = robloxEffectFrom(doc);
  assert.ok(r.ok);
  const riders = r.value.emitters, S = r.value.studsPerMeter;
  assert.ok(riders.length > 4 && riders.length < 14, `${riders.length} riders`);
  assert.ok(riders.every(e => e.lockedToPart && e.path!.length > 1));
  const rateAt = (e: (typeof riders)[number], t: number) => { let v = 0; for (const [k, x] of e.rate) if (k <= t) v = x; return v; };
  for (let t = 0; t < 120; t++) assert.equal(riders.reduce((n, e) => n + rateAt(e, t), 0), t < 60 ? 30 : 0, `tick ${t}`);
  // A particle born in the middle of a slot is where the editor has it, half a life later.
  for (const e of riders) {
    const start = e.rate[0][0], end = e.rate.find(([t, v]) => t > start && v === 0)?.[0] ?? 120, born = (start + end) / 2;
    if (born + 30 > 118) continue;
    near([flowAt(e.path!, born + 30)[0] - flowAt(e.path!, start)[0]], [2 * S], 0.35 * S, `${e.name}: half the path`);
  }
});
