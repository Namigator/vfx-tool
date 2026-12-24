// 3D objects on paths, bent sheets, pictures and imported models in every engine export: the baked tracks follow what the
// preview draws, and each engine's own form of them holds the same shapes and places.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { EffectDocumentV2, NodeDefinition } from '../src/model/types.ts';
import { readGlb } from '../src/assets/glbGeometry.ts';
import { createMeshAsset } from '../src/assets/importMesh.ts';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { compileParticlePreview } from '../src/graph/toParticles.ts';
import { BODY_BENT, BODY_FRAME, bodiesFrom, MAX_BODY_PIECES, needsBody } from '../src/export/bodies.ts';
import { importedPicture, importedSource } from '../src/export/importedTextures.ts';
import type { SharedReportItem } from '../src/export/report.ts';
import { bakePieces, pieceAt } from '../src/export/pieces.ts';
import { godotSceneFrom } from '../src/export/godot/scene.ts';
import { robloxEffectFrom } from '../src/export/roblox/fromPlan.ts';
import { unityEffectFrom } from '../src/export/unity/fromUnreal.ts';
import { BODY_VERTEX, unrealBodies } from '../src/export/unreal/bodyFrames.ts';
import { unrealEffectFrom } from '../src/export/unreal/fromPlan.ts';
import { buildUnrealPackage } from '../src/export/unreal/package.ts';
import { glb } from './glb.ts';

type Params = NodeDefinition['params'];
const TINT = { srgb: '#FFFFFF', alpha: 1 };
/** A PropMesh riding an arc from Source to Target for a second. */
function rider(prop: Params = {}, material: Params = {}, follower: Params = {}): EffectDocumentV2 {
  const d = createBlankDocument('t', 'Rider'), g = d.graphs[0], node = (id: string, type: string, params: Params) => g.nodes.push({ id, type, definitionVersion: 1, label: id, enabled: true, randomStreamId: `rs-${id}`, params });
  const wire = (from: string, to: string) => { const [s, sp] = from.split('.'), [t, tp] = to.split('.'); g.edges.push({ id: `e${g.edges.length}`, source: { nodeId: s, port: sp }, target: { nodeId: t, port: tp }, order: g.edges.length }); };
  d.durationTicks = 90;
  node('fly', 'Schedule', { mode: 'window', durationTicks: 90 });
  node('arc', 'BezierPath', { startHandle: [1, 1.2, 0], endHandle: [-1, 1.2, 0] }); node('f', 'PathFollower', { durationTicks: 60, ...follower });
  node('m', 'Material', { template: 'MeshLit', blend: 'normal', tint: TINT, ...material }); node('p', 'PropMesh', { mesh: 'sheet', size: 0.6, length: 0.9, facing: 'path', pivot: 'center', ...prop });
  const output = g.nodes.find(n => n.type === 'EffectOutput')!.id;
  for (const [a, b] of [['node-source.out', 'arc.start'], ['node-target.out', 'arc.end'], ['arc.paths', 'f.paths'], ['fly.window', 'f.window'], ['f.anchor', 'p.anchor'], ['m.material', 'p.material'], ['fly.window', 'p.window']]) wire(a, b);
  wire('p.visual', `${output}.visual`);
  return d;
}
const planOf = (d: EffectDocumentV2) => { const r = compileParticlePreview(d); assert.ok(r.ok, r.ok ? '' : JSON.stringify(r.errors)); return r.value; };
const irOf = (d: EffectDocumentV2, file?: (sha: string) => Uint8Array | undefined) => { const r = unrealEffectFrom(d, file); assert.ok(r.ok, r.ok ? '' : r.message); return r.value; };
const PAPER = { flutter: 0.8, flutterWaves: 1, flutterSpeed: 1.5 }, PICTURE = { sprite: 'paper-cloth', variant: 0 };
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('a prop on a path is baked along the path, one piece per path traveller', () => {
  const d = rider(PAPER, PICTURE), plan = planOf(d), m = plan.meshes[0], sys = plan.systems.find(s => s.id === m.systemId)!.descriptor;
  assert.ok(needsBody(m, sys));
  const pieces = bakePieces(m, sys, plan.durationTicks);
  assert.ok(!('error' in pieces) && pieces.length === 1);
  const track = sys.sourceTrack!;
  for (const tick of [0, 10, 25, 47]) assert.ok(dist(pieceAt(pieces[0].frames, tick).pos, track.positions[tick - track.startTick]) < 0.03, `tick ${tick}`);
  assert.ok(new Set(pieces[0].frames.map(f => f.rot.map(x => x.toFixed(2)).join())).size > 3, 'it turns with the path');
});

test('Godot, Unity and Unreal receive the layer; nothing is reported as left out', () => {
  const ir = irOf(rider(PAPER, PICTURE)), body = ir.bodies![0];
  assert.equal(ir.meshEmitters, undefined);
  assert.deepEqual([body.textureFile, body.grid, body.pieces.length], ['paper-cloth.png', [2, 2], 1]);
  assert.ok(ir.textures.includes('paper-cloth.png'));
  assert.deepEqual(ir.report.filter(r => r.level === 'dropped'), []);
  const godot = godotSceneFrom(ir), layer = JSON.parse(godot.files.find(f => f.path === 'bodies.json')!.text).layers[0];
  assert.match(layer.texture, /Textures\/paper-cloth\.png$/);
  assert.ok(godot.files.some(f => f.path === 'vfx_bodies.gd'));

  const unity = unityEffectFrom(ir).effect.bodies[0], f = body.pieces[0].frames, u = unity.pieces[0].frames;
  assert.deepEqual([u[1], u[2], u[3], u[7]], [f[1], f[2], -f[3] || 0, f[7]]);
  assert.equal(unity.vertices.length, 2 * body.geometry.positions.length, 'both sides of the sheet');
  assert.equal(unity.bend.length, 7);
});

test('Unreal: the vertex file holds each moment where the preview has it, inside its own time span', () => {
  const ir = irOf(rider({ mesh: 'box', length: 0.6 })), { bodies, files } = unrealBodies(ir.bodies!), b = bodies[0], bytes = files[0].bytes, view = new DataView(bytes.buffer);
  const n = view.getUint32(0, true), k = view.getUint32(4, true), corners = ir.bodies![0].geometry.positions.length / 3;
  assert.equal(bytes.length, 8 + (n * BODY_VERTEX + k) * 4);
  const life = b.endTick - b.startTick, v = (i: number) => Array.from({ length: BODY_VERTEX }, (_, j) => view.getFloat32(8 + (i * BODY_VERTEX + j) * 4, true));
  for (const tick of [0, 13, 40]) {
    const on: number[][] = [];
    for (let i = 0; i < n; i++) { const x = v(i); if (tick / life >= x[8] && tick / life < x[9]) on.push(x); }
    assert.equal(on.length, corners, `one moment at tick ${tick}`);
    const mid = [0, 1, 2].map(j => on.reduce((s, x) => s + x[j], 0) / on.length), f = ir.bodies![0].pieces[0].frames;
    let a = 0; while (a + BODY_FRAME < f.length - BODY_FRAME && f[a + BODY_FRAME] <= tick) a += BODY_FRAME;
    const w = Math.min(1, (tick - f[a]) / (f[a + BODY_FRAME] - f[a])), at = [1, 3, 2].map(j => (f[a + j] + (f[a + BODY_FRAME + j] - f[a + j]) * w) * 100);
    assert.ok(dist(mid, at) < 1.5, `tick ${tick}: ${mid} instead of ${at}`);
  }
  for (let i = 0; i < k; i++) assert.ok(view.getUint32(8 + n * BODY_VERTEX * 4 + i * 4, true) < n);
  // Unreal takes a triangle's front from (P2 - P0) x (P1 - P0); against the normals, the object shows its inside.
  const corner = (i: number) => v(view.getUint32(8 + n * BODY_VERTEX * 4 + i * 4, true));
  for (let i = 0; i < k; i += 3) {
    const [p, q, r] = [corner(i), corner(i + 1), corner(i + 2)], a = [0, 1, 2].map(j => r[j] - p[j]), c = [0, 1, 2].map(j => q[j] - p[j]);
    const front = [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]];
    assert.ok(front[0] * p[3] + front[1] * p[4] + front[2] * p[5] > 0, `triangle ${i / 3} faces inwards`);
  }
  const paths = buildUnrealPackage(ir, new Map()).map(f => f.path);
  assert.ok(paths.includes(`Bodies/${b.name}.bin`));
});

test('Unreal: a heavy layer steps through fewer moments and says so', () => {
  const ir = irOf(rider(PAPER, PICTURE)), all = unrealBodies(ir.bodies!), light = unrealBodies(ir.bodies!, 9000);
  const size = (r: typeof all) => new DataView(r.files[0].bytes.buffer).getUint32(4, true) / 3;
  assert.ok(size(all) > 9000 && size(light) <= 9000);
  assert.ok(light.report.some(r => r.level === 'approximated' && /positions a second/.test(r.message)));
});

test('Bend over window: every engine gets a sheet that starts flat and ends bent', () => {
  const lift = { domain: 'normalized', interpolation: 'linear', keys: [{ x: 0, y: 0 }, { x: 0.2, y: 0 }, { x: 0.8, y: 1 }, { x: 1, y: 1 }] } as const, d = rider({ ...PAPER, bendOverWindow: structuredClone(lift) as never }, PICTURE);
  const ir = irOf(d), f = ir.bodies![0].pieces[0].frames, share = (tick: number) => { let a = 0; while (f[a + BODY_FRAME] <= tick) a += BODY_FRAME; return f[a + BODY_BENT] + (f[a + BODY_FRAME + BODY_BENT] - f[a + BODY_BENT]) * (tick - f[a]) / (f[a + BODY_FRAME] - f[a]); };
  for (const [tick, want] of [[5, 0], [45, 0.5], [80, 1]]) assert.ok(Math.abs(share(tick) - want) < 0.03, `tick ${tick}: ${share(tick)}`);
  const unity = unityEffectFrom(ir).effect.bodies[0].pieces[0].frames;
  assert.deepEqual(unity.filter((_, i) => i % BODY_FRAME === BODY_BENT), f.filter((_, i) => i % BODY_FRAME === BODY_BENT));

  // Unreal holds shapes, Roblox strips: how far each moment is from flat.
  const { files } = unrealBodies(ir.bodies!), v = new Float32Array(files[0].bytes.slice(8, 8 + new Uint32Array(files[0].bytes.slice(0, 4).buffer)[0] * BODY_VERTEX * 4).buffer), n = ir.bodies![0].geometry.positions.length / 3;
  const turned = (moment: number) => { let least = 1; for (let i = 1; i < n; i++) { const a = moment * n * BODY_VERTEX, b = a + i * BODY_VERTEX; least = Math.min(least, v[a + 3] * v[b + 3] + v[a + 4] * v[b + 4] + v[a + 5] * v[b + 5]); } return least; };
  assert.ok(turned(5) > 0.9999 && turned(80) < 0.9, `Unreal normals: ${turned(5)}, ${turned(80)}`);
  const r = robloxEffectFrom(d);
  assert.ok(r.ok);
  const strips = r.value.meshes[0].pieces.map(p => p.frames), S = r.value.studsPerMeter;
  const span = (k: 0 | -1) => { const at = strips.map(s => s.at(k)!); return dist(at[0].pos, at[at.length - 1].pos) / S; }, flat = 0.9 * (1 - 1 / strips.length);
  assert.ok(Math.abs(span(0) - flat) < 0.01 && span(-1) < flat - 0.01, `Roblox strips span ${span(0)}, then ${span(-1)} m of ${flat}`);
});

test('Roblox: bent paper becomes strips that join up along the sheet', () => {
  const r = robloxEffectFrom(rider(PAPER, PICTURE));
  assert.ok(r.ok);
  const m = r.value.meshes[0], strips = m.pieces.length;
  assert.ok(strips >= 3 && m.shape === 'Block');
  const S = r.value.studsPerMeter, at = m.pieces.map(p => p.frames[0]);
  const total = at.reduce((s, f) => s + f.size[1], 0) / S;
  assert.ok(Math.abs(total - 0.9 * 1.06) < 0.03, `strips add up to ${total} m`);
  for (let i = 1; i < strips; i++) assert.ok(dist(at[i].pos, at[i - 1].pos) <= (at[i].size[1] + at[i - 1].size[1]) / 2 + 0.05, `strip ${i} touches the one before`);
  assert.ok(r.value.report.some(x => /straight strips/.test(x.message)) && r.value.report.some(x => /average colour/.test(x.message)));
});

test('many moving pieces are sampled evenly and reported', () => {
  const plan = planOf(rider({ mesh: 'box' })), m = plan.meshes[0], one = plan.systems.find(s => s.id === m.systemId)!.descriptor, report: SharedReportItem[] = [];
  const many = { ...one, bursts: [{ ...one.bursts[0], count: 500 }] };
  const bodies = bodiesFrom([m], new Map([[m.systemId, many]]), [0, 0, 0], plan.durationTicks, x => x, () => undefined, report);
  assert.equal(bodies[0]?.pieces.length, MAX_BODY_PIECES, JSON.stringify(report));
  assert.ok(report.some(r => /moves 500 separate 3D objects/.test(r.message)));
});

test('an imported model keeps its shape in the exports, or is reported when its file is missing', async () => {
  const bytes = glb(), made = await createMeshAsset(bytes, 'leaf.glb', 1);
  assert.ok(made.ok);
  const asset = made.value.asset, d = rider({ meshAsset: asset.id, size: 1, length: 1 });
  d.assets.push(asset);
  assert.equal(planOf(d).meshes[0].meshAsset, asset.sha256);
  const g = irOf(d, sha => (sha === asset.sha256 ? bytes : undefined)).bodies![0].geometry;
  assert.equal(g.indices.length, 3);
  assert.ok(Math.abs(Math.max(...g.positions) - 0.5) < 1e-3 && Math.abs(Math.min(...g.positions) + 0.5) < 1e-3, 'fitted to 1 m around its middle');
  const missing = irOf(d);
  assert.equal(missing.bodies, undefined);
  assert.ok(missing.report.some(r => r.level === 'dropped' && /file could not be read/.test(r.message)));
});

test('GLB reader: node placement, material colour, and pictures by index', () => {
  const model = readGlb(glb({ nodes: [{ mesh: 0, translation: [2, 0, 0], scale: [3, 1, 1] }], materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.5, 0.25, 1, 1] } }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }] }))!;
  assert.deepEqual(model.parts[0].positions, [2, 0, 0, 5, 0, 0, 2, 1, 0]);
  assert.deepEqual(model.parts[0].colors.slice(0, 3), [0.5, 0.25, 1]);
  assert.equal(readGlb(new Uint8Array([1, 2, 3])), undefined);
  assert.equal(importedSource('abc#2'), 'abc');
  const whole = new Uint8Array([9]);
  assert.equal(importedPicture('abc', whole), whole);
});

