// 3D objects an engine's own particle meshes cannot copy (riding a path, bending like paper or cloth, wearing a picture,
// imported models), baked into a format every engine player reads: the shape once, and per piece its place, turn, size,
// tint and picture cell over time. Bending stays a formula (render/meshBend.ts) the players run, so files stay small.
// Units: metres, +Y up, right-handed, relative to the Source; each engine converts to its own axes.
import { readGlb, type GlbModel } from '../assets/glbGeometry.ts';
import { meshIsTransparent, type MeshLayer } from '../graph/particlePlan.ts';
import { greyTextured } from '../graph/recolor.ts';
import type { ColorValue, Vec3 } from '../model/types.ts';
import { createBuiltinMesh, SHEET_CELLS, sheetGeometry } from '../render/builtinMeshes.ts';
import { bendPhase, type MeshBend } from '../render/meshBend.ts';
import type { ParticleEmitterDescriptor } from '../runtime/particles.ts';
import { DISSOLVE_MESSAGE } from './dissolveFade.ts';
import { drawOrder } from './drawOrder.ts';
import { modelPictureFile } from './importedTextures.ts';
import { bakePieces, type Piece } from './pieces.ts';
import type { SharedReportItem } from './report.ts';

/** Indexed triangles at drawn proportions (the layer's length stretch is in them). uv from the bottom left; `colors` = linear RGB of an imported model. */
export type BodyGeometry = { positions: number[]; normals: number[]; uvs: number[]; colors?: number[]; indices: number[] };
/** Numbers per frame in BodyPiece.frames: tick, x, y, z, qx, qy, qz, qw, size, r, g, b, alpha, cell, share of the bend 0..1 (colour sRGB). */
export const BODY_FRAME = 15, BODY_CELL = 13, BODY_BENT = 14;
export type BodyPiece = { start: number; end: number; /** Start of its wave, 0..1. */ phase: number; frames: number[] };
export type Body = {
  name: string;
  /** Place in the editor's draw order, 0 = drawn first. */
  order?: number;
  geometry: BodyGeometry;
  lit: boolean; roughness: number; metalness: number;
  /** Lit: glow = tint × this. Unlit: tint × (1 + this). */
  emission: number;
  blend: 'additive' | 'translucent' | 'opaque' | 'cutout'; cutoff: number; twoSided: boolean;
  textureFile?: string;
  /** Sheet columns and rows; a frame's cell counts from the top left. */
  grid: [number, number];
  /** The uvs leave 0..1 (tiling, scrolling): the cell repeats. */
  repeats: boolean;
  /** Picture movement, uv per second. */
  scroll?: [number, number];
  bend?: MeshBend;
  /** Length ÷ width of the shape, for the bend. */
  aspect: number;
  pieces: BodyPiece[];
};
/** Bytes of a file the user imported, by its SHA-256. */
export type ImportedFile = (sha256: string) => Uint8Array | undefined;

/** Most separately animated pieces one export may hold. */
export const MAX_BODY_PIECES = 300;

/** Whether a layer needs baking; the rest are plain mesh particles every engine spawns itself. */
export const needsBody = (m: MeshLayer, d: ParticleEmitterDescriptor): boolean =>
  !!m.bend || !!m.sprite || !!m.meshAsset || m.mesh === 'sheet' || m.orientation === 'path' || !!m.aimAt || !!d.attachToSource || !!d.extraSourceTracks?.length || !!m.pathTint
  || (m.orientation === 'fixed' && !!d.spin);

const r4 = (x: number) => Math.round(x * 1e4) / 1e4, r3 = (x: number) => Math.round(x * 1e3) / 1e3;

type Triangles = { positions: ArrayLike<number>; normals: ArrayLike<number>; uvs: ArrayLike<number>; colors?: ArrayLike<number> };

/** Shared corners stored once; optionally facing the other way. */
function indexed(t: Triangles, back: boolean): BodyGeometry {
  const out: BodyGeometry = { positions: [], normals: [], uvs: [], ...(t.colors ? { colors: [] } : {}), indices: [] }, seen = new Map<string, number>(), n = t.positions.length / 3, s = back ? -1 : 1;
  for (let i = 0; i < n; i++) {
    const c = back ? i - (i % 3) + (2 - (i % 3)) : i, three = (a: ArrayLike<number>, k = 1) => [r4(k * a[c * 3]), r4(k * a[c * 3 + 1]), r4(k * a[c * 3 + 2])];
    const p = three(t.positions), nor = three(t.normals, s), uv = [r4(t.uvs[c * 2]), r4(t.uvs[c * 2 + 1])], col = t.colors ? three(t.colors) : [], key = [p, nor, uv, col].join();
    let at = seen.get(key);
    if (at === undefined) { at = out.positions.length / 3; seen.set(key, at); out.positions.push(...p); out.normals.push(...nor); out.uvs.push(...uv); out.colors?.push(...col); }
    out.indices.push(at);
  }
  return out;
}

/** The included mesh as the preview draws it: facets, except on a sheet. */
function builtin(m: MeshLayer, pieces: number): Triangles {
  // A crowd of sheets gets by with fewer squares each.
  const src = m.mesh === 'sheet' ? sheetGeometry(!m.bend ? 1 : pieces > 40 ? 5 : pieces > 8 ? 8 : SHEET_CELLS) : createBuiltinMesh(m.mesh), g = src.index ? src.toNonIndexed() : src;
  if (m.mesh !== 'sheet') { g.deleteAttribute('normal'); g.computeVertexNormals(); }
  return { positions: g.getAttribute('position').array, normals: g.getAttribute('normal').array, uvs: g.getAttribute('uv').array };
}

/** Sizes and pivots a shape as the preview does, stretches its length, and applies the material's still uv settings. */
function placed(parts: Triangles[], m: MeshLayer): Triangles[] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], sy = m.scaleY ?? 1, imported = !!m.meshAsset, uv = m.uv;
  for (const t of parts) for (let i = 0; i < t.positions.length; i++) { lo[i % 3] = Math.min(lo[i % 3], t.positions[i]); hi[i % 3] = Math.max(hi[i % 3], t.positions[i]); }
  const k = !imported ? 1 : m.meshAssetSize?.mode === 'real' ? m.meshAssetSize.importScale : 1 / Math.max(1e-6, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const mid = imported ? [0, 1, 2].map(i => (lo[i] + hi[i]) / 2) : [0, 0, 0];
  if (m.pivot === 'base') mid[1] = lo[1];
  const c = Math.cos(uv?.rotation ?? 0), s = Math.sin(uv?.rotation ?? 0), tile = uv?.tiling ?? [1, 1], shift = uv?.offset ?? [0, 0];
  return parts.map(t => {
    const positions = Array.from(t.positions, (v, i) => (v - mid[i % 3]) * k * (i % 3 === 1 ? sy : 1)), normals = Array.from(t.normals), uvs = Array.from(t.uvs);
    for (let i = 0; i < normals.length; i += 3) { const y = normals[i + 1] / sy, l = Math.hypot(normals[i], y, normals[i + 2]) || 1; normals[i] /= l; normals[i + 1] = y / l; normals[i + 2] /= l; }
    if (uv) for (let i = 0; i < uvs.length; i += 2) { const x = uvs[i] - 0.5, y = uvs[i + 1] - 0.5; uvs[i] = (c * x - s * y) * tile[0] + 0.5 + shift[0]; uvs[i + 1] = (s * x + c * y) * tile[1] + 0.5 + shift[1]; }
    return { ...t, positions, normals, uvs };
  });
}

/** Bakes every layer that needs it. `origin` = the Source; `nameOf` makes names unique; imported models are read through `file`. */
export function bodiesFrom(
  layers: readonly MeshLayer[], systems: ReadonlyMap<string, ParticleEmitterDescriptor>, origin: readonly number[], duration: number,
  nameOf: (base: string) => string, file: ImportedFile, report: SharedReportItem[],
): Body[] {
  const out: Body[] = [], models = new Map<string, GlbModel | undefined>();
  const say = (level: SharedReportItem['level'], item: string, message: string) => report.push({ level, item, message });
  for (const m of layers) {
    const d = systems.get(m.systemId)!, sheet = m.sprite?.sheet, grey = sheet && greyTextured(sheet, m.grade, m.hueShift);
    let model: GlbModel | undefined;
    if (m.meshAsset) {
      if (!models.has(m.meshAsset)) { const bytes = file(m.meshAsset); models.set(m.meshAsset, bytes && readGlb(bytes)); }
      model = models.get(m.meshAsset);
      if (!model?.parts.length) { say('dropped', m.nodeId, 'The imported 3D model is left out: its file could not be read here.'); continue; }
    }
    const baked = bakePieces(m, d, duration, 2, grey?.hue as ColorValue | undefined);
    if ('error' in baked) { say('dropped', m.nodeId, `Its 3D objects could not be simulated for export: ${baked.error}`); continue; }
    const pieces = baked.filter(p => p.frames.some(f => f.alpha > 0 && f.size > 0));
    if (!pieces.length) continue;
    if (m.dissolve) say('approximated', m.nodeId, DISSOLVE_MESSAGE);
    if (m.sprite?.crossfade) say('approximated', m.nodeId, 'The picture sequence on 3D objects steps from cell to cell (no blending between them).');
    if (model && m.modelColors && sheet && model.pictures.length) say('approximated', m.nodeId, "The material's picture replaces the imported model's own pictures.");

    const coloured = !!model && !!m.modelColors, geometry = placed(model ? model.parts.map(({ colors, ...t }) => (coloured ? { ...t, colors } : t)) : [builtin(m, pieces.length)], m);
    const see = meshIsTransparent(m), scrolls = !!m.uv && (m.uv.scroll[0] !== 0 || m.uv.scroll[1] !== 0);
    geometry.forEach((g, i) => {
      const picture = coloured && !sheet ? model!.parts[i].picture : undefined, textureFile = sheet ? grey?.file ?? sheet.file : picture === undefined ? undefined : modelPictureFile(m.meshAsset!, picture, model!.pictures[picture].mime);
      out.push({
        name: nameOf(i ? `${m.nodeId}_part${i + 1}` : m.nodeId), order: drawOrder(m), geometry: indexed(g, m.faceMode === 'back'),
        lit: m.lit && m.blend !== 'additive', roughness: m.roughness ?? 0.75, metalness: m.metalness ?? 0.05, emission: r3(m.emission),
        blend: m.blend === 'additive' ? 'additive' : m.blend === 'cutout' ? 'cutout' : see ? 'translucent' : 'opaque', cutoff: m.alphaCutoff ?? 0.5, twoSided: m.faceMode === 'double',
        ...(textureFile ? { textureFile } : {}), grid: sheet ? [sheet.columns, sheet.rows] : [1, 1],
        repeats: !sheet || scrolls || Array.from(g.uvs).some(x => x < -1e-3 || x > 1.001), ...(sheet && scrolls ? { scroll: m.uv!.scroll } : {}),
        ...(m.bend ? { bend: m.bend } : {}), aspect: r4(m.scaleY ?? 1), pieces: pieces.map(p => flatten(p, origin as Vec3)),
      });
    });
  }
  const total = out.reduce((n, b) => n + b.pieces.length, 0);
  if (total > MAX_BODY_PIECES) {
    for (const b of out) { const keep = Math.max(1, Math.floor((b.pieces.length * MAX_BODY_PIECES) / total)), all = b.pieces; b.pieces = Array.from({ length: keep }, (_, i) => all[Math.floor((i * all.length) / keep)]); }
    say('approximated', '3D objects', `The effect moves ${total} separate 3D objects; an even sample of ${MAX_BODY_PIECES} is exported.`);
  }
  return out;
}

const flatten = (p: Piece, o: Vec3): BodyPiece => ({
  start: p.birthTick, end: p.deathTick, phase: r4(bendPhase(p.hash)),
  frames: p.frames.flatMap(f => [f.tick, r4(f.pos[0] - o[0]), r4(f.pos[1] - o[1]), r4(f.pos[2] - o[2]), ...f.rot.map(r4), r4(f.size), ...f.color.map(r3), r3(f.alpha), f.cell, r3(f.bent)]),
});
