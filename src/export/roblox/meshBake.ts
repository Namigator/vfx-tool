// Roblox exporter: 3D objects (rocks, crystals, props on paths, paper, imported models...) -> Roblox Parts driven by
// baked trajectories (../pieces.ts); the Luau player blends between the frames.
// A built-in kind uploaded to Roblox (assets.ts ROBLOX_MESH_IDS) is a MeshPart with the editor's own geometry; others
// (and imported GLB models) are approximated by a primitive Part (see KINDS), bent ones by strips (bentStrips.ts).
import { readGlb } from '../../assets/glbGeometry.ts';
import type { MeshLayer } from '../../graph/particlePlan.ts';
import type { ColorValue } from '../../model/types.ts';
import { qMul, type Quat } from '../../runtime/meshPose.ts';
import type { ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { rotate } from '../../runtime/rotate.ts';
import type { ImportedFile } from '../bodies.ts';
import { DISSOLVE_MESSAGE } from '../dissolveFade.ts';
import { builtinMeshObj, isBuiltinMesh } from '../meshObj.ts';
import { bakePieces, pieceAt, thinFrames, type Piece, type PieceFrame } from '../pieces.ts';
import { ROBLOX_MESH_IDS } from './assets.ts';
import { squareRoll, stripPose } from './bentStrips.ts';
import { meshLook } from './meshLook.ts';
import { STUDS_PER_METER, type RbxMeshFrame, type RbxMeshLayer, type RbxMeshPiece, type RbxReportItem, type Vec3 } from './types.ts';

const S = STUDS_PER_METER;
/** Most Parts one export may animate (each is a real Part in the game). */
export const MAX_MESH_PIECES = 300;
/** Frame spacing in ticks (birth and death frames are always kept). */
const FRAME_STEP = 2;

/** Paper is not flat enough to vanish edge-on; a Part under 0.05 studs does. */
const SHEET_THICKNESS = 0.05 / S;
/** Straight strips one bent piece may become; fewer when there are many pieces. */
const MAX_STRIPS = 10, MIN_STRIPS = 3;

type Shape = RbxMeshLayer['shape'];
/**
 * Per mesh kind: the Roblox primitive, and the extents of the built-in geometry at scale 1 (x, y, z, in units of the
 * particle size) so the Part matches the preview's proportions.
 * - rock-a/b/c: Block (a block circumscribes the rock, so 0.85 of the extents), each piece gets its own irregular ratios.
 * - orb: Ball (Roblox balls stay round, so a stretched orb is a round ball of the width).
 * - cylinder: Cylinder (its length axis is turned onto our up axis).
 * - cone, crystal, crystal-b, shard: Wedge (a sloped block with a pointed top edge; the closest pointed primitive).
 * - box / plane / sheet: Block (plane and sheet are thin slabs).
 * - imported GLB: a Block of the model's own proportions.
 */
const KINDS: Record<string, { shape: Shape; ext: Vec3; irregular?: boolean }> = {
  'rock-a': { shape: 'Block', ext: [0.85, 0.64, 0.77], irregular: true },
  'rock-b': { shape: 'Block', ext: [0.94, 0.6, 0.72], irregular: true },
  'rock-c': { shape: 'Block', ext: [0.77, 0.68, 0.94], irregular: true },
  orb: { shape: 'Ball', ext: [1, 1, 1] },
  cylinder: { shape: 'Cylinder', ext: [1, 1, 1] },
  cone: { shape: 'Wedge', ext: [0.7, 1, 0.7] },
  crystal: { shape: 'Wedge', ext: [0.6, 1, 0.5] },
  'crystal-b': { shape: 'Wedge', ext: [0.6, 1, 0.48] },
  shard: { shape: 'Wedge', ext: [0.45, 1.3, 0.35] },
  box: { shape: 'Block', ext: [1, 1, 1] },
  plane: { shape: 'Block', ext: [1, 0.03, 1] },
  sheet: { shape: 'Block', ext: [1, 1, 0] },
};
const IMPORTED = { shape: 'Block' as Shape, ext: [1, 1, 1] as Vec3 };

/** An imported model's box at size 1 and its average colour (white without its own colours). */
function importedModel(m: MeshLayer, file: ImportedFile): { ext: Vec3; tint: Vec3 } | undefined {
  const bytes = file(m.meshAsset!), model = bytes && readGlb(bytes);
  if (!model?.parts.length) return undefined;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], tint = [0, 0, 0];
  let n = 0;
  for (const p of model.parts) {
    for (let i = 0; i < p.positions.length; i++) { lo[i % 3] = Math.min(lo[i % 3], p.positions[i]); hi[i % 3] = Math.max(hi[i % 3], p.positions[i]); tint[i % 3] += p.colors[i]; }
    n += p.positions.length / 3;
  }
  const ext = [0, 1, 2].map(i => hi[i] - lo[i]), k = m.meshAssetSize?.mode === 'real' ? m.meshAssetSize.importScale : 1 / Math.max(1e-6, ...ext);
  return { ext: ext.map(x => x * k) as Vec3, tint: m.modelColors ? tint.map(x => x / Math.max(1, n)) as Vec3 : [1, 1, 1] };
}

/** A built-in mesh's bounding box at scale 1 (size units), after the base pivot (lowest point at the origin):
 *  extents and centre. A MeshPart is centred on its box, the editor's geometry on its own origin. */
const meshBoxes = new Map<string, { ext: Vec3; centre: Vec3 }>();
function meshBox(kind: string, base: boolean): { ext: Vec3; centre: Vec3 } {
  const key = `${kind}:${base}`;
  let b = meshBoxes.get(key);
  if (!b) {
    const v = builtinMeshObj(kind as Parameters<typeof builtinMeshObj>[0]).split(/\r?\n/).filter(l => l.startsWith('v ')).map(l => l.trim().split(/\s+/).slice(1, 4).map(Number));
    const lo = [0, 1, 2].map(i => Math.min(...v.map(p => p[i]))), hi = [0, 1, 2].map(i => Math.max(...v.map(p => p[i])));
    const ext = [0, 1, 2].map(i => hi[i] - lo[i]) as Vec3, centre = [0, 1, 2].map(i => (hi[i] + lo[i]) / 2) as Vec3;
    if (base) centre[1] = ext[1] / 2;
    b = { ext, centre }; meshBoxes.set(key, b);
  }
  return b;
}

/** A Roblox Cylinder's length runs along its local X: turn X onto our Y (rotation +90 degrees about Z). */
const CYLINDER_TURN: Quat = [0, 0, Math.SQRT1_2, Math.SQRT1_2];

/** A nearly solid piece is drawn solid: Roblox sorts see-through Parts badly against particles and drops their shadows. */
const SOLID_FROM = 0.15;
/** Each shining or glowing piece costs a second Part or a Beam: only for effects with this many pieces or fewer. */
const MAX_DRESSED_PIECES = 120;

const linToSrgb = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);

const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Is `m` (between a and b in time) within tolerance of the blend the player will make from a to b? */
function blendsTo(a: RbxMeshFrame, m: RbxMeshFrame, b: RbxMeshFrame): boolean {
  const f = (m.tick - a.tick) / (b.tick - a.tick);
  for (let i = 0; i < 3; i++) {
    if (Math.abs(a.pos[i] + (b.pos[i] - a.pos[i]) * f - m.pos[i]) > 0.06) return false;
    if (Math.abs(a.size[i] + (b.size[i] - a.size[i]) * f - m.size[i]) > 0.05 + 0.03 * m.size[i]) return false;
    if (Math.abs(a.color![i] + (b.color![i] - a.color![i]) * f - m.color![i]) > 0.012) return false;
  }
  if (Math.abs(a.transparency! + (b.transparency! - a.transparency!) * f - m.transparency!) > 0.02) return false;
  // Rotation: the halfway blend (normalized lerp) must be within ~1.6 degrees of the baked rotation.
  const sign = a.rot[0] * b.rot[0] + a.rot[1] * b.rot[1] + a.rot[2] * b.rot[2] + a.rot[3] * b.rot[3] < 0 ? -1 : 1;
  const q = a.rot.map((x, i) => x + (sign * b.rot[i] - x) * f);
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return Math.abs(q[0] * m.rot[0] / n + q[1] * m.rot[1] / n + q[2] * m.rot[2] / n + q[3] * m.rot[3] / n) > 0.9999;
}
/** Rocks get a stable irregular ratio per piece. */
const irregular = (h: number, shift: number) => 0.85 + 0.3 * (((h >>> shift) & 255) / 255);

export function bakeMeshes(
  meshes: readonly MeshLayer[], systems: ReadonlyMap<string, ParticleEmitterDescriptor>, origin: Vec3, duration: number,
  nameOf: (base: string) => string, report: RbxReportItem[], file: ImportedFile = () => undefined,
): RbxMeshLayer[] {
  const say = (level: RbxReportItem['level'], item: string, message: string) => report.push({ level, item, message });
  const baked: { layer: MeshLayer; pieces: Piece[] }[] = [];
  for (const layer of meshes) {
    const d = systems.get(layer.systemId);
    if (!d) continue;
    const mean = layer.sprite?.sheet.meanColor, pieces = bakePieces(layer, d, duration, FRAME_STEP, mean ? { srgb: mean, alpha: 1 } as ColorValue : undefined);
    if ('error' in pieces) { say('dropped', layer.nodeId, `Mesh particles could not be simulated for export: ${pieces.error}`); continue; }
    if (pieces.length) baked.push({ layer, pieces });
  }
  const bentCount = baked.reduce((n, b) => n + (b.layer.bend ? b.pieces.length : 0), 0), rigidCount = baked.reduce((n, b) => n + (b.layer.bend ? 0 : b.pieces.length), 0);
  const strips = Math.min(MAX_STRIPS, Math.max(MIN_STRIPS, Math.floor((MAX_MESH_PIECES - rigidCount) / Math.max(1, bentCount))));
  const total = rigidCount + bentCount * strips, ratio = Math.min(1, MAX_MESH_PIECES / Math.max(1, total));

  const dressed = total <= MAX_DRESSED_PIECES;
  const out: RbxMeshLayer[] = [];
  for (const { layer, pieces: all } of baked) {
    const meshId = !layer.meshAsset && !layer.bend && isBuiltinMesh(layer.mesh) ? ROBLOX_MESH_IDS[layer.mesh]?.mesh : undefined;
    const box = meshId ? meshBox(layer.mesh, layer.pivot === 'base') : undefined, model = layer.meshAsset ? importedModel(layer, file) : undefined;
    const kind = box ? { shape: 'Mesh' as Shape, ext: box.ext } : model ? { shape: 'Block' as Shape, ext: model.ext } : layer.meshAsset ? IMPORTED : KINDS[layer.mesh] ?? IMPORTED;
    if (layer.bend) say('approximated', layer.nodeId, `Bending paper and cloth become ${strips} straight strips per piece: Roblox parts cannot bend.${layer.bend.softness > 0.05 ? ' The ripples across the cloth are left out.' : ''}`);
    else if (box) say('approximated', layer.nodeId, "Built-in meshes become MeshParts with the editor's geometry (uploaded mesh asset) moved along the previewed paths.");
    else if (layer.meshAsset) say('approximated', layer.nodeId, 'Imported 3D models become a plain Roblox block of the same size (custom mesh shapes are not exported).');
    else if (layer.mesh !== 'sheet') say('approximated', layer.nodeId, 'Rocks, crystals and other meshes become simple Roblox parts moved along the previewed paths; no custom mesh shape.');
    if (layer.sprite) say('approximated', layer.nodeId, "The picture on this 3D object becomes its average colour: Roblox only shows pictures uploaded to your account. Upload it and add a Decal to the template part to show it.");
    if (layer.dissolve) say('approximated', layer.nodeId, DISSOLVE_MESSAGE);
    if (kind.shape === 'Ball' && (layer.scaleY ?? 1) !== 1) say('approximated', layer.nodeId, 'Stretched orbs stay round: a Roblox ball cannot be squashed.');
    const look = meshLook(layer, dressed), shine = look.shine, glow = layer.bend ? undefined : look.glow;
    if (layer.surface && layer.surface.detail > 0) say('dropped', layer.nodeId, 'Mesh surface grain is not exported.');
    if (layer.emission > 0 || (layer.surface?.reflection ?? 0) > 0 || (layer.rim?.strength ?? 0) > 0) say('approximated', layer.nodeId, `The object's glow, reflections and rim light become a lighter colour${shine !== undefined ? ' and a see-through Neon copy' : ''}${glow ? ' with a soft glow around it' : ''}.`);
    if (layer.refraction) say('dropped', layer.nodeId, 'Mesh refraction is not exported.');

    const stretch = layer.scaleY ?? 1, tint = model?.tint.map(linToSrgb) ?? [1, 1, 1], thin = layer.mesh === 'sheet' && !layer.meshAsset;
    const frame = (f: PieceFrame, centre: Vec3, rot: Quat, size: Vec3): RbxMeshFrame => ({
      tick: f.tick, pos: centre.map((x, i) => r2((x - origin[i]) * S)) as Vec3, rot: (rot[3] < 0 ? rot.map(x => -x) : rot).map(r3) as Quat, size: size.map(x => r2(x * S)) as Vec3,
      color: look.shown(f.color.map((x, i) => Math.min(1, Math.max(0, x * tint[i]))) as Vec3), transparency: 1 - f.alpha < SOLID_FROM ? 0 : r2(1 - f.alpha),
    });
    const rigid = (f: PieceFrame, h: number): RbxMeshFrame => {
      const k = f.size, ky = k * stretch, rough = !box && 'irregular' in kind && kind.irregular ? [irregular(h, 3), irregular(h, 11), irregular(h, 19)] : [1, 1, 1];
      let size: Vec3 = [k * kind.ext[0] * rough[0], ky * kind.ext[1] * rough[1], Math.max(thin ? SHEET_THICKNESS : 0, k * kind.ext[2] * rough[2])], rot = f.rot;
      // The Part is centred; the mesh stands on its position with a base pivot, or has its own origin.
      const off = box ? rotate(rot, [box.centre[0] * k, box.centre[1] * ky, box.centre[2] * k]) : layer.pivot === 'base' ? rotate(rot, [0, size[1] / 2, 0]) : [0, 0, 0];
      if (kind.shape === 'Cylinder') { rot = qMul(rot, CYLINDER_TURN); size = [size[1], size[0], size[2]]; }
      else if (kind.shape === 'Ball') { const d = Math.max(size[0], size[2]); size = [d, d, d]; }
      return frame(f, [f.pos[0] + off[0], f.pos[1] + off[1], f.pos[2] + off[2]], rot, size);
    };
    const bend = layer.bend && squareRoll(layer.bend), ext: Vec3 = [kind.ext[0], kind.ext[1] * stretch, kind.ext[2]];
    const bent = (p: Piece, strip: number): RbxMeshFrame[] => {
      const frames: RbxMeshFrame[] = [];
      for (let t = p.birthTick; ; t = Math.min(p.deathTick, t + FRAME_STEP)) {
        const f = pieceAt(p.frames, t), s = stripPose(f, p.hash, bend!, ext, strip, strips, SHEET_THICKNESS);
        frames.push(frame(f, s.centre, s.rot, s.size));
        if (t >= p.deathTick) return frames;
      }
    };
    const keep = Math.max(1, Math.floor(all.length * ratio)), kept = ratio < 1 ? Array.from({ length: keep }, (_, i) => all[Math.floor((i * all.length) / keep)]) : all;
    const pieces = kept.flatMap((p): RbxMeshPiece[] => (bend ? Array.from({ length: strips }, (_, i) => bent(p, i)) : [p.frames.map(f => rigid(f, p.hash))])
      .map(frames => ({ birthTick: p.birthTick, deathTick: p.deathTick, frames: thinFrames(frames, blendsTo) })));

    const first = pieces[0].frames[0];
    const differs = pieces.some(pc => pc.frames.some(f =>
      Math.abs(f.transparency! - first.transparency!) > 0.01 || f.color!.some((x, i) => Math.abs(x - first.color![i]) > 1 / 255)));
    out.push({
      name: nameOf(layer.nodeId), shape: bend ? 'Block' : kind.shape, ...(meshId ? { meshId } : {}), material: look.material, ...(meshId ? { nativeSize: meshBox(layer.mesh, false).ext.map(r3) as Vec3 } : {}), ...(shine !== undefined ? { shine } : {}), ...(glow ? { glow } : {}), source: layer.meshAsset ? 'imported model' : layer.mesh,
      color: first.color!, transparency: first.transparency!, reflectance: r3(Math.min(1, Math.max(0, layer.metalness ?? 0)) * 0.5),
      castShadow: layer.lit, colorVaries: differs, pieces,
    });
  }
  const parts = out.reduce((n, l) => n + l.pieces.length, 0);
  if (ratio < 1) say('approximated', 'meshes', `The effect has ${total} mesh pieces; only ${parts} (an even sample) are exported to keep Roblox fast (limit ${MAX_MESH_PIECES}).`);
  else if (total > 0) say('info', 'meshes', `${total} mesh pieces are animated as Parts (limit ${MAX_MESH_PIECES}).`);
  return out;
}
