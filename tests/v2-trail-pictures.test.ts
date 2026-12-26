// Pictures on trails, and a single sprite that plays its animation at its own speed: compiled look and every export.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { compileParticlePreview } from '../src/graph/toParticles.ts';
import { unrealEffectFrom } from '../src/export/unreal/fromPlan.ts';
import { fitEmitterBudget } from '../src/export/unreal/emitterBudget.ts';
import { unityEffectFrom } from '../src/export/unity/fromUnreal.ts';
import { godotSceneFrom } from '../src/export/godot/scene.ts';
import { robloxEffectFrom } from '../src/export/roblox/fromPlan.ts';
import type { EffectDocumentV2 } from '../src/model/types.ts';

type Params = Record<string, unknown>;
const white = { srgb: '#FFFFFF', alpha: 1 };

function build() {
  const d = createBlankDocument('t', 'T') as EffectDocumentV2, g = d.graphs[0];
  d.durationTicks = 90;
  const add = (id: string, type: string, params: Params = {}) => { g.nodes.push({ id, type, definitionVersion: 1, label: id, enabled: true, randomStreamId: `rs-${id}`, params } as never); };
  const wire = (from: string, to: string) => { const [s, sp] = from.split('.'), [t, tp] = to.split('.'); g.edges.push({ id: `e${g.edges.length}`, source: { nodeId: s, port: sp }, target: { nodeId: t, port: tp }, order: g.edges.length } as never); };
  add('win', 'Schedule', { startTicks: 0, durationTicks: 90, mode: 'window' });
  return { d, add, wire };
}
/** A trail behind a point flying from Source to Target. */
function headTrail(material: Params, trail: Params = {}) {
  const { d, add, wire } = build();
  add('line', 'LinePath'); wire('node-source.out', 'line.start'); wire('node-target.out', 'line.end');
  add('fly', 'PathFollower', { durationTicks: 60 }); wire('line.paths', 'fly.paths'); wire('win.window', 'fly.window');
  add('mat', 'Material', { tint: white, ...material });
  add('tr', 'MotionTrail', { history: 0.4, width: 0.3, ...trail }); wire('fly.anchor', 'tr.anchor'); wire('mat.material', 'tr.material'); wire('win.window', 'tr.window'); wire('tr.visual', 'node-output.visual');
  return d;
}
/** A trail behind each of a stream of particles. */
function swarmTrail(material: Params) {
  const { d, add, wire } = build();
  add('em', 'Emitter', { shape: 'point', burst: 0, rate: 10, speedMin: 2, speedMax: 2, lifetimeMin: 0.5, lifetimeMax: 0.5 }); wire('win.window', 'em.window'); wire('node-source.out', 'em.anchor');
  add('mat', 'Material', { tint: white, ...material });
  add('tr', 'ParticleTrail', { history: 0.2, width: 0.1 }); wire('em.particles', 'tr.particles'); wire('mat.material', 'tr.material'); wire('tr.visual', 'node-output.visual');
  return d;
}
const planOf = (d: unknown) => { const r = compileParticlePreview(d, { ribbonsHandled: true }); assert.ok(r.ok, r.ok ? '' : r.errors.map(e => e.message).join(' ')); return r.value; };
const irOf = (d: EffectDocumentV2) => { const r = unrealEffectFrom(d); assert.ok(r.ok, r.ok ? '' : r.message); return r.value; };
const CLOTH = { template: 'SpriteTextured', sprite: 'paper-cloth', blend: 'normal' };

test('both kinds of trail carry the picture of their material, and plain ones stay plain', () => {
  const cloth = planOf(headTrail({ ...CLOTH, variant: 1, uvScroll: [2, 0] })).trails[0];
  assert.equal(cloth.sprite?.sheet.id, 'paper-cloth');
  assert.equal(cloth.sprite?.variant, 1);
  assert.deepEqual(cloth.uvAnim, { scroll: [2, 0], distort: 0 });
  assert.equal(planOf(swarmTrail(CLOTH)).trails[0].sprite?.variant, -1);
  const plain = planOf(headTrail({ template: 'RibbonUnlit', uvScroll: [2, 0] })).trails[0];
  assert.ok(!plain.sprite && !plain.uvAnim);
});

test('a missing picture is reported at the material', () => {
  const r = compileParticlePreview(headTrail({ template: 'SpriteTextured', textureAsset: 'gone' }), { ribbonsHandled: true });
  assert.ok(!r.ok && r.errors.some(e => e.nodeId === 'mat' && e.code === 'MISSING_REFERENCE'));
});

test('Unreal, Unity and Godot get the trail as strips that wear the picture', () => {
  const ir = irOf(headTrail({ ...CLOTH, variant: 2, uvScroll: [0.5, 0] })), strip = ir.ribbons[0];
  assert.ok(!ir.trails, 'no native trail beside it');
  assert.equal(strip.textureFile, 'paper-cloth.png');
  assert.deepEqual([strip.sheetGrid, strip.cell, strip.scroll], [[2, 2], 2, [0.5, 0]]);
  assert.equal(strip.crossSection, undefined, 'the picture itself, not a line made of it');
  assert.ok(ir.textures.includes('paper-cloth.png'));
  const unity = unityEffectFrom(ir).effect.ribbons[0];
  assert.equal(unity.texture, 'paper-cloth.png');
  assert.match(godotSceneFrom(ir).files.map(f => ('text' in f ? f.text : '')).join('\n'), /paper-cloth\.png/);
});

test('each trail of a swarm keeps its own picture from the sheet', () => {
  const strip = irOf(swarmTrail(CLOTH)).ribbons[0], cells = new Set(strip.frames.flatMap(f => (f.paths ?? []).map(p => p.cell)));
  assert.equal(strip.cell, -1);
  assert.ok(cells.size > 1 && [...cells].every(c => c !== undefined && c >= 0 && c < 4), [...cells].join());
});

test('lightning keeps its line, which many strips can share; pictures keep a layer of their own when Unreal must save emitters', () => {
  assert.ok(irOf(headTrail({ template: 'SpriteTextured', sprite: 'electric-arc' })).ribbons[0].crossSection);
  const ir = irOf(headTrail(CLOTH));
  const plain = { ...ir.ribbons[0], textureFile: undefined, softness: 1 }, crowded = fitEmitterBudget({ ...ir, ribbons: [ir.ribbons[0], { ...plain, name: 'a' }, { ...plain, name: 'b' }] }, 40);
  assert.deepEqual(crowded.ribbons.map(r => [!!r.styles, !!r.textureFile]), [[true, false], [false, true]]);
});

test('Roblox stretches the picture along a native Trail, or over the streaks of a swarm', () => {
  const r = robloxEffectFrom(headTrail({ ...CLOTH, variant: 3 })), s = robloxEffectFrom(swarmTrail(CLOTH));
  assert.ok(r.ok && s.ok);
  assert.equal(r.value.trails[0].textureKey, 'paper-cloth.png#3');
  const [streak] = s.value.emitters;
  assert.deepEqual([streak.textureKey, streak.flipbook?.framerate, streak.flipbook?.startRandom], ['paper-cloth.png', [0, 0], true], 'one cell each, picked at random');
  assert.ok(r.value.textures.includes('paper-cloth.png#3'));
});

test('a single sprite plays its animation once over the window, or again and again at its own speed', () => {
  const scene = (params: Params) => {
    const { d, add, wire } = build();
    add('mat', 'Material', { template: 'SpriteTextured', sprite: 'sim-flame', tint: white });
    add('sp', 'SpriteRenderer', { size: 1, ...params }); wire('node-source.out', 'sp.anchor'); wire('mat.material', 'sp.material'); wire('win.window', 'sp.window'); wire('sp.visual', 'node-output.visual');
    return d;
  };
  const once = planOf(scene({})).layers[0].sprite!, loop = planOf(scene({ flipbookMode: 'fps', flipbookFps: 30, flipbookCrossfade: true })).layers[0].sprite!;
  assert.deepEqual([once.mode, once.loop, once.crossfade], ['overLife', undefined, undefined]);
  assert.deepEqual([loop.mode, loop.fps, loop.crossfade], ['fps', 30, true]);
  const book = irOf(scene({ flipbookMode: 'fps', flipbookFps: 30 })).emitters[0].flipbook!;
  assert.deepEqual([book.fps, book.loop], [30, true]);
  assert.equal(irOf(scene({ flipbookMode: 'fps', flipbookFps: 30, flipbookLoop: false })).emitters[0].flipbook!.loop, false);
});

test('the trail of a flying head is saved every tick, a swarm of trails every 2 ticks', () => {
  const step = (d: EffectDocumentV2) => { const [a, b] = irOf(d).ribbons[0].frames; return b.tick - a.tick; };
  assert.equal(step(headTrail(CLOTH)), 1);
  assert.equal(step(swarmTrail(CLOTH)), 2);
});
