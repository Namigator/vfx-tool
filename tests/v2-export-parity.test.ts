// Every engine export against the editor: the same number of particles, and no setting lost without a report line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPONENT_TEMPLATES, insertComponent } from '../src/graph/components.ts';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { compileParticlePreview, type ParticlePreviewPlan } from '../src/graph/toParticles.ts';
import { cameraShakeAt, shakeTracks } from '../src/graph/cameraShake.ts';
import { lightTrack } from '../src/graph/lightIntensity.ts';
import { createTextureAsset } from '../src/assets/importTexture.ts';
import { compileLifeCurve } from '../src/render/billboardLife.ts';
import { alongPath } from '../src/export/alongPath.ts';
import { dissolveFade } from '../src/export/dissolveFade.ts';
import { lostLooks } from '../src/export/lostLooks.ts';
import { rateTrack } from '../src/export/rateTrack.ts';
import { inheritedLaunch } from '../src/export/inheritedLaunch.ts';
import { rankOrders } from '../src/export/drawOrder.ts';
import { layerTint } from '../src/graph/pathColor.ts';
import { splitSpawns } from '../src/export/spawnSplit.ts';
import { godotSceneFrom } from '../src/export/godot/scene.ts';
import { robloxEffectFrom } from '../src/export/roblox/fromPlan.ts';
import { unityEffectFrom } from '../src/export/unity/fromUnreal.ts';
import { unrealEffectFrom } from '../src/export/unreal/fromPlan.ts';
import { shapeStarts } from '../src/export/unreal/heldShapes.ts';
import { ribbonSlices, UE_MAX_EMITTERS, UE_MAX_MERGED_SLICES, ueEmitterCount } from '../src/export/unreal/emitterBudget.ts';
import { forUnreal } from '../src/export/unreal/forUnreal.ts';
import type { UeEmitter } from '../src/export/unreal/types.ts';

const docOf = (id: string) => insertComponent(createBlankDocument(`x-${id}`, id), id, undefined, { group: true }).doc;
const irOf = (id: string) => { const r = unrealEffectFrom(docOf(id)); assert.ok(r.ok, id); return r.value; };
/** Particles a sparse rate track spawns up to `end` ticks. */
const streamed = (track: readonly (readonly [number, number])[], end: number) =>
  track.reduce((n, [t, v], i) => n + (v * Math.max(0, Math.min(end, track[i + 1]?.[0] ?? end) - Math.min(end, t))) / 60, 0);
const burst = (bursts: readonly { count: number }[]) => bursts.reduce((n, b) => n + b.count, 0);
const total = (e: Pick<UeEmitter, 'rateOverTime' | 'bursts'>, end: number) => streamed(e.rateOverTime, end) + burst(e.bursts);
const near = (a: number, b: number, what: string, share = 0.03) => assert.ok(Math.abs(a - b) <= Math.max(2, b * share), `${what}: ${a.toFixed(1)} instead of ${b.toFixed(1)}`);

for (const { id } of COMPONENT_TEMPLATES) test(`${id}: every engine spawns the editor's number of particles`, () => {
  const plan = compileParticlePreview(docOf(id), { ribbonsHandled: true, audioHandled: true });
  assert.ok(plan.ok);
  const end = plan.value.durationTicks, systems = new Map(plan.value.systems.map(s => [s.id, s.descriptor]));
  const editor = plan.value.layers.reduce((n, l) => {
    const d = systems.get(l.systemId)!;
    return n + (streamed(rateTrack(d, end), end) + burst(d.bursts)) * (1 + (d.extraSourceTracks?.length ?? 0));
  }, 0);
  const ir = irOf(id), sum = (list: readonly UeEmitter[]) => list.reduce((n, e) => n + total(e, end), 0);
  near(sum(ir.emitters), editor, 'shared format');
  near(sum(forUnreal(ir).emitters), editor, 'Unreal');
  const unity = unityEffectFrom({ ...ir, trails: [], meshEmitters: [] }).effect.emitters;
  near(unity.reduce((n, e) => n + streamed(e.rateTicks.map((t, i) => [t, e.rateValues[i]] as const), end) + e.burstCounts.reduce((a, b) => a + b, 0), 0), editor, 'Unity');

  const nodes = godotSceneFrom({ ...ir, trails: [], meshEmitters: [] }).tscn.split('\n[node ').filter(n => n.includes('type="GPUParticles3D"'));
  const fired = nodes.filter(n => n.includes('one_shot = true')).reduce((n, x) => n + Number(x.match(/\namount = (\d+)/)![1]), 0);
  const expected = ir.emitters.filter(e => !splitSpawns(e, { burstsPerEmitter: 1, maxParts: 16 }).merged).reduce((n, e) => n + burst(e.bursts), 0);
  assert.equal(fired, expected, 'Godot bursts');
});

test('a burst of one particle along a path stays one particle (it became one per spot)', () => {
  const plan = compileParticlePreview(docOf('flamethrower'), { ribbonsHandled: true, audioHandled: true });
  assert.ok(plan.ok);
  const d = plan.value.systems[0].descriptor, line = [[0, 0, 0], [4, 0, 0]];
  for (const count of [1, 3, 50]) {
    const parts = alongPath({ ...d, bursts: [{ tick: 0, count }], emission: { ...d.emission!, shape: 'path', paths: [line] } } as never);
    assert.ok(parts && parts.length > 3, 'split along the path');
    assert.equal(parts.reduce((n, p) => n + burst(p.bursts), 0), count);
  }
  const keyed = alongPath({ ...d, bursts: [], rate: { startTick: 0, endTick: 60, perSecond: 40 }, animation: [{ path: ['rate', 'perSecond'], keys: [[0, 40], [60, 40]] }], emission: { ...d.emission!, shape: 'path', paths: [line] } } as never)!;
  near(keyed.reduce((n, p) => n + streamed(rateTrack(p, 60), 60), 0), 40, 'keyframed rate');
});

test('bursts beyond an engine limit become one stream that visits their places in order', () => {
  const e = { ...irOf('flamethrower').emitters[0], name: 'pops', rateOverTime: [], bursts: Array.from({ length: 40 }, (_, i) => ({ tick: 10 + i * 2, count: 3, positionCm: [i * 10, 0, 0] as [number, number, number] })) };
  const { parts, merged } = splitSpawns(e, { burstsPerEmitter: 1, maxParts: 16 });
  assert.equal(parts.length, 1);
  assert.deepEqual(merged, { bursts: 40, particles: 120, from: 10, to: 88, moves: true });
  near(total(parts[0], 300), 120, 'stream');
  assert.deepEqual(parts[0].sourceTrack![0], [10, [0, 0, 0]]);
  assert.deepEqual(parts[0].sourceTrack!.at(-1)![1], [390, 0, 0]);
});

test('Unreal: a spawn rate that changes over time, or pauses, reaches the importer as it is', () => {
  const ir = irOf('flamethrower'), e = { ...ir.emitters[0], bursts: [], rateOverTime: [[0, 10], [30, 0], [40, 100], [60, 0]] as [number, number][] };
  const out = forUnreal({ ...ir, emitters: [e], trails: undefined, meshEmitters: undefined });
  assert.deepEqual(out.emitters[0].rateOverTime, e.rateOverTime);
  assert.ok(!out.report.some(r => /average/.test(r.message)));
});

test('dissolve fades a sprite out: full before it starts, gone at the end', () => {
  const d = { start: 0.4, amount: 1 } as never;
  assert.equal(dissolveFade(undefined, 0.9), 1);
  assert.equal(dissolveFade(d, 0.4), 1);
  assert.equal(dissolveFade(d, 1), 0);
  assert.ok(dissolveFade(d, 0.6) > dissolveFade(d, 0.75));
});

test('a flickering light keeps flickering in the export', () => {
  const l = { nodeId: 'l', color: { srgb: '#FFFFFF', alpha: 1 }, intensity: 20, range: 5, startTick: 0, endTick: 60, flicker: 0.6, flickerRate: 12, seed: 7,
    intensityOverWindow: { domain: 'normalized', interpolation: 'linear', keys: [{ x: 0, y: 1 }, { x: 1, y: 1 }] } } as never;
  const values = lightTrack(l, compileLifeCurve({ domain: 'normalized', interpolation: 'linear', keys: [{ x: 0, y: 1 }, { x: 1, y: 1 }] }), 60, v => Math.round(v * 10) / 10).map(([, v]) => v);
  assert.ok(new Set(values).size > 10);
  assert.ok(Math.max(...values.slice(0, -1)) - Math.min(...values.slice(0, -1)) > 4);
  assert.equal(values.at(-1), 0);
});

const IMPULSE = { tick: 20, durationTicks: 30, translation: 0.2, rotation: 0.05, seed: 3 } as ParticlePreviewPlan['presentation']['impulses'][number];
test('camera shake is baked per tick, and Unity mirrors only its depth', () => {
  const [t] = shakeTracks([IMPULSE], 120), s = cameraShakeAt([IMPULSE], 25)!;
  assert.equal(t.tick, 20);
  assert.equal(t.frames.length, 31);
  assert.deepEqual(t.frames.at(-1), [0, 0, 0, 0]);
  near(t.frames[5][0] * 1000, s.x * 1000, 'x');
  const ir = { ...irOf('flamethrower'), shake: [t] };
  const u = unityEffectFrom(ir).effect.shakes[0];
  assert.equal(u.frames.length, 31 * 4);
  assert.equal(u.frames[5 * 4 + 1], t.frames[5][1]);
  assert.equal(u.frames[5 * 4 + 2], Math.round(-t.frames[5][2] * 1e4) / 1e4);
  const g = godotSceneFrom(ir);
  assert.ok(g.files.some(f => f.path === 'vfx_shake.gd'));
  assert.match(g.tscn, /\[node name="CameraShake" type="Node" parent="\."\][\s\S]*?starts = PackedInt32Array\(20\)\nlengths = PackedInt32Array\(31\)/);
});

test('a force whose strength changes is animated in Godot, Unity and Unreal', () => {
  const ir = irOf('wind-gust'), swirl = ir.emitters.find(e => e.forceGain?.vortex);
  assert.ok(swirl, 'wind-gust has a changing vortex');
  const u = unityEffectFrom(ir);
  assert.deepEqual(u.effect.emitters.find(e => e.name === swirl.name)!.gains[0].ticks, swirl.forceGain!.vortex!.map(([t]) => t));
  const g = godotSceneFrom(ir);
  assert.ok(g.tscn.includes('_vortex:strength")'));
  assert.ok(![...u.report, ...g.report, ...forUnreal(ir).report].some(r => /full strength/.test(r.message)));
});

test('settings no engine draws are named in the report', () => {
  const plan = compileParticlePreview(docOf('flamethrower'), { ribbonsHandled: true, audioHandled: true });
  assert.ok(plan.ok);
  const layer = { ...plan.value.layers[0], depthTest: false, groundFade: 0.4, uv: {}, spinOverLife: {}, animation: { numbers: [{ path: ['opacity'], keys: [[0, 0], [10, 1]] }, { path: ['emission'], keys: [[0, 0]] }], colors: [] } };
  const messages = lostLooks({ ...plan.value, layers: [layer] } as never).filter(r => r.item === layer.nodeId).map(r => r.message).join('\n');
  for (const word of [/Depth test/, /meets the floor/, /tiling/, /Spin speed/, /Keyframed opacity/, /Keyframed emission/]) assert.match(messages, word);
});

test('Roblox: particles drawn only by their trails become streaks (they could not be exported)', () => {
  const lost: string[] = [];
  for (const { id } of COMPONENT_TEMPLATES) {
    const r = robloxEffectFrom(docOf(id));
    assert.ok(r.ok, id);
    if (r.value.report.some(x => /cannot be exported/.test(x.message))) lost.push(id);
  }
  assert.deepEqual(lost, []);
});

test('imported textures are exported under a file name every engine can load', async () => {
  const bytes = new Uint8Array(33); // A PNG header is all the importer reads.
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 64, 0, 0, 0, 64, 8, 6]);
  const made = await createTextureAsset(bytes, { filename: 'mine.png', role: 'color' });
  assert.ok(made.ok);
  const doc = structuredClone(docOf('flamethrower')), material = doc.graphs.flatMap(g => g.nodes).find(n => n.type === 'Material')!;
  doc.assets.push(made.value.asset);
  Object.assign(material.params, { template: 'SpriteTextured', textureAsset: made.value.asset.id });
  const r = unrealEffectFrom(doc);
  assert.ok(r.ok);
  const file = `imported-${made.value.asset.sha256.slice(0, 12)}.png`;
  assert.deepEqual(r.value.importedTextures, { [file]: made.value.asset.sha256 });
  assert.ok(r.value.textures.includes(file) && !r.value.textures.some(t => t.includes(':')));
  assert.ok(unityEffectFrom(r.value).effect.emitters.some(e => e.texture === file));
  assert.ok(godotSceneFrom(r.value).tscn.includes(`/Textures/${file}"`));
});

test('colour over window exports the colour it shows plus its fade (Slash crescent was exported black)', () => {
  const white = { srgb: '#FFFFFF', alpha: 1 }, stop = (position: number, srgb: string) => ({ position, color: { srgb, alpha: 1 } });
  const fade = layerTint({ color: white, colorOverWindow: { stops: [stop(0, '#40A0FF'), stop(0.5, '#40A0FF'), stop(1, '#000000')] } }, 0, { startTick: 10, endTick: 30 });
  assert.match(fade.color.srgb, /^#(3F|40|41)(9F|A0|A1)FF$/, 'the last colour before it fades out (rounded)');
  assert.deepEqual([fade.gain![0], fade.gain!.at(-1)], [[10, 1], [30, 0]]);
  assert.deepEqual(layerTint({ color: white, colorOverWindow: { stops: [stop(0, '#FF0000'), stop(1, '#0000FF')] } }, 0, { startTick: 0, endTick: 20 }).color.srgb, '#0000FF', 'a hue change without a fade settles on the end hue');
  const ir = irOf('slash-crescent'), lit = ir.trails!.filter(t => Math.max(...t.colorOverTrail.flatMap(k => [k.r, k.g, k.b])) > 0.2);
  assert.equal(lit.length, ir.trails!.length);
  const rbx = robloxEffectFrom(docOf('slash-crescent')); assert.ok(rbx.ok);
  const tails = rbx.value.beams.filter(b => /halo|rim|core/.test(b.name)), alphas = (b: typeof tails[number]) => b.frames.flatMap(f => f.paths ?? []).map(p => p.alpha);
  assert.ok(tails.length && tails.every(b => Math.max(...b.color) > 0.2 && Math.max(...alphas(b)) > 0.9 && alphas(b).at(-1)! < 0.1), 'in Roblox these short tails are Beams');
});

test('particles that inherit speed from their parent launch that way in every export', () => {
  const p = compileParticlePreview(docOf('spark-aftershock'), { audioHandled: true }); assert.ok(p.ok);
  const d = p.value.systems.map(s => s.descriptor).find(x => x.bursts.some(b => b.addVelocity))!;
  const fitted = inheritedLaunch(d)!;
  assert.ok(fitted.emission!.axis[1] < -0.95, 'the pops keep falling with the spark that made them');
  assert.ok(fitted.emission!.speed.min > 1 && fitted.emission!.speed.max < 3.5 && !fitted.bursts.some(b => b.addVelocity));
  assert.equal(inheritedLaunch(p.value.systems.map(s => s.descriptor).find(x => !x.bursts.some(b => b.addVelocity))!), undefined);
  const pops = irOf('spark-aftershock').emitters.find(e => e.name.endsWith('dbb'))!;
  assert.ok(pops.direction[2] < -0.95 && pops.speedCmSMin > 100);
});

test('every engine keeps the editor\'s draw order: the flamethrower\'s white core draws after its flames', () => {
  const ir = irOf('flamethrower'), at = (list: readonly { name: string; order?: number }[], part: string) => list.find(e => e.name.includes(part))!.order ?? 0;
  assert.ok(at(ir.emitters, 'corebb') > at(ir.emitters, 'tongueabb') && at(ir.emitters, 'corebb') > at(ir.emitters, 'tonguebbb'));
  const unity = unityEffectFrom(ir).effect;
  assert.equal(at(unity.emitters, 'corebb'), at(ir.emitters, 'corebb'));
  assert.match(godotSceneFrom(ir).tscn, new RegExp(`render_priority = ${at(ir.emitters, 'corebb')}\\n`));
  const rbx = robloxEffectFrom(docOf('flamethrower')); assert.ok(rbx.ok);
  const z = (part: string) => rbx.value.emitters.find(e => e.name.includes(part))!.zOffset;
  const zs = rbx.value.emitters.map(e => e.zOffset);
  assert.ok(z('corebb') > z('tongueabb') && Math.max(...zs) <= 20.5, zs.join(' '));
  assert.deepEqual([[7, 2048, 7, -1024].map(order => ({ order }))].map(l => { rankOrders(l); return l.map(x => x.order); }), [[1, 2, 1, 0]]);
});

test('Unreal: an effect with too many layers is fitted into the emitter budget, a small one is untouched', () => {
  const path = (x: number) => [[x, 0, 0, 5], [x + 10, 0, 0, 5]] as [number, number, number, number][];
  const layer = (name: string, y: number, blend: 'additive' | 'translucent' = 'additive') => ({ name, order: y, color: { t: 0, r: 1, g: 1, b: 1, a: 1 }, blend, widthCm: 5, softness: 1,
    frames: Array.from({ length: 20 }, (_, i) => ({ tick: i * 2, points: path(i), paths: [{ points: path(i), alpha: 0.5 }] })) });
  const small = { name: 'x', durationTicks: 60, ticksPerSecond: 60 as const, emitters: [], ribbons: [layer('a', 1), layer('b', 2)], lights: [], textures: [], report: [] };
  assert.deepEqual(forUnreal(small), small, '40 held shapes fit');
  const big = { ...small, ribbons: [...Array.from({ length: 8 }, (_, i) => ({ ...layer(`l${i}`, i), emission: i })).reverse(), layer('t1', 8, 'translucent'), layer('t2', 9, 'translucent')] }, out = forUnreal(big);
  assert.ok(ueEmitterCount(big) > UE_MAX_EMITTERS && ueEmitterCount(out) <= UE_MAX_EMITTERS, `${ueEmitterCount(big)} -> ${ueEmitterCount(out)}`);
  assert.deepEqual(out.ribbons.map(r => r.blend), ['additive', 'translucent'], 'one layer per blend mode');
  assert.deepEqual(out.ribbons[0].frames[3].paths!.map(p => out.ribbons[0].styles![p.style!].emission ?? 0), [0, 1, 2, 3, 4, 5, 6, 7], 'every strip is still drawn, in its own look and in draw order');
  assert.ok(out.report.some(r => /Niagara emitters/.test(r.message)));
});

test('Unreal: a lightning bolt appears on its tick although only some shapes are kept', () => {
  const ir = irOf('lightning-strike'), out = forUnreal(ir).ribbons[0], drawn = (frames: typeof out.frames, tick: number) => frames.find(f => f.tick === tick)?.paths?.reduce((n, p) => n + p.points.length, 0) ?? 0;
  const strike = out.frames.map(f => f.tick).find(t => drawn(out.frames, t) > 300)!, first = ir.ribbons.flatMap(r => r.frames.filter(f => (f.paths?.length ?? 0) > 20).map(f => f.tick)).sort((a, b) => a - b)[0];
  assert.ok(Math.abs(strike - first) <= 1, `strikes at ${first}, exported at ${strike}`);
  assert.ok(shapeStarts(out).length <= UE_MAX_MERGED_SLICES, 'held shapes repeat exactly, so the importer cuts where we did');
});

test('Unreal: every built-in component fits the emitter budget', () => {
  for (const t of COMPONENT_TEMPLATES) { const n = ueEmitterCount(forUnreal(irOf(t.id))); assert.ok(n <= UE_MAX_EMITTERS, `${t.id}: ${n}`); }
});

test('Unreal: the slash crescent fits the budget with every blade baked, and keeps its fade', () => {
  const ir = irOf('slash-crescent'), out = forUnreal(ir);
  assert.ok((ir.trails?.length ?? 0) > 60 && ueEmitterCount(ir) > 150, 'the case that filled the memory');
  assert.ok(ueEmitterCount(out) <= UE_MAX_EMITTERS, String(ueEmitterCount(out)));
  assert.equal(out.trails?.length ?? 0, 0);
  assert.ok(ribbonSlices(out.ribbons[0]) >= 30, 'and still moves nearly every tick');
  const at = (tick: number) => Math.max(...out.ribbons.flatMap(r => r.frames.filter(f => f.tick === tick).flatMap(f => f.paths!.map(p => p.alpha))));
  assert.ok(at(40) < at(16), `fades: ${at(16)} -> ${at(40)}`);
});
