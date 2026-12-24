// Baked 3D objects (../bodies.ts) for Unreal: every shown moment of a layer as triangles in one vertex file, which the
// importer turns into one static mesh and a material that shows only the triangles of the current moment. Bending and
// movement are worked out here, so the plugin holds no copy of either.
// File (little endian): vertex count, index count (uint32), vertices of BODY_VERTEX float32, indices (uint32).
// Units: centimetres, Unreal axes (editor x, z, y), relative to the Source.
import type { Vec3 } from '../../model/types.ts';
import { bendPoint } from '../../render/meshBend.ts';
import { rotate } from '../../runtime/rotate.ts';
import { BODY_BENT, BODY_CELL, BODY_FRAME, type Body, type BodyPiece } from '../bodies.ts';
import type { UeReportItem } from './types.ts';

/** Position 3, normal 3, uv 2, first and last moment shown (0..1 of the layer's time), picture cell, colour 3 (square root of linear, over `gain`), alpha. */
export const BODY_VERTEX = 15;
/** Most triangles one exported effect may hold for these layers. */
export const UE_MAX_BODY_TRIANGLES = 240_000;
/** Longest a moment is held before pieces are left out instead: 10 pictures a second. */
const MAX_STEP = 6;

export type UnrealBody = Omit<Body, 'geometry' | 'pieces' | 'grid' | 'bend' | 'aspect' | 'scroll'> & {
  file: string; columns: number; rows: number; startTick: number; endTick: number;
  /** Brightest colour channel: vertex colours stop at 1. */
  gain: number;
};

const linear = (s: number) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);

/** One piece's frame at a tick, blended like the other players do. */
function frameAt(p: BodyPiece, tick: number): number[] {
  const f = p.frames, last = f.length - BODY_FRAME;
  let a = 0;
  while (a + BODY_FRAME < last && f[a + BODY_FRAME] <= tick) a += BODY_FRAME;
  const b = Math.min(a + BODY_FRAME, last), u = Math.min(1, Math.max(0, (tick - f[a]) / Math.max(0.001, f[b] - f[a])));
  const sign = f[a + 4] * f[b + 4] + f[a + 5] * f[b + 5] + f[a + 6] * f[b + 6] + f[a + 7] * f[b + 7] < 0 ? -1 : 1;
  return Array.from({ length: BODY_FRAME }, (_, i) => (i === 0 || i === BODY_CELL ? f[a + i] : f[a + i] + ((i > 3 && i < 8 ? sign : 1) * f[b + i] - f[a + i]) * u));
}

const same = (a: number[], b: number[]) => a.every((v, i) => i === 0 || Math.abs(v - b[i]) < 1e-4);

function layerFile(b: Body, step: number): { bytes: Uint8Array; startTick: number; endTick: number; gain: number } {
  const g = b.geometry, n = g.positions.length / 3, startTick = Math.min(...b.pieces.map(p => p.start)), endTick = Math.max(...b.pieces.map(p => p.end)), life = endTick - startTick;
  let gain = 1;
  for (const p of b.pieces) for (let i = 0; i < p.frames.length; i += BODY_FRAME) gain = Math.max(gain, p.frames[i + 9], p.frames[i + 10], p.frames[i + 11]);
  gain = linear(gain);
  const moments: { piece: BodyPiece; from: number; to: number; f: number[] }[] = [];
  for (const piece of b.pieces) {
    for (let t = piece.start; t < piece.end; t += step) {
      const f = frameAt(piece, t), to = Math.min(piece.end, t + step), prev = moments[moments.length - 1];
      if (!b.bend && !b.scroll && prev?.piece === piece && same(prev.f, f)) prev.to = to;
      else moments.push({ piece, from: t, to, f });
    }
  }
  const head = new Uint32Array([moments.length * n, moments.length * g.indices.length]), vertices = new Float32Array(moments.length * n * BODY_VERTEX), indices = new Uint32Array(moments.length * g.indices.length);
  let v = 0, k = 0;
  moments.forEach(({ piece, from, to, f }, m) => {
    const q = [f[4], f[5], f[6], f[7]] as [number, number, number, number], tint = [0, 1, 2].map(i => Math.max(0, linear(f[9 + i]))), seconds = from / 60;
    // Half a tick early, so a frame drawn exactly on a tick is never the moment before it.
    const on = from === startTick ? -1 : (from - startTick - 0.5) / life, off = to >= endTick ? 2 : (to - startTick - 0.5) / life;
    for (let i = 0; i < n; i++) {
      let p: Vec3 = [g.positions[i * 3], g.positions[i * 3 + 1], g.positions[i * 3 + 2]], nor: Vec3 = [g.normals[i * 3], g.normals[i * 3 + 1], g.normals[i * 3 + 2]];
      if (b.bend) { const bent = bendPoint(b.bend, b.aspect, piece.phase, seconds, p, nor, f[BODY_BENT]); p = bent.p; nor = bent.n; }
      p = rotate(q, [p[0] * f[8], p[1] * f[8], p[2] * f[8]]); nor = rotate(q, nor);
      const c = tint.map((x, j) => Math.sqrt(Math.min(1, (x * (g.colors ? g.colors[i * 3 + j] : 1)) / gain)));
      vertices.set([(p[0] + f[1]) * 100, (p[2] + f[3]) * 100, (p[1] + f[2]) * 100, nor[0], nor[2], nor[1],
        g.uvs[i * 2] + (b.scroll ? b.scroll[0] * seconds : 0), g.uvs[i * 2 + 1] + (b.scroll ? b.scroll[1] * seconds : 0), on, off, f[13], c[0], c[1], c[2], f[12]], v);
      v += BODY_VERTEX;
    }
    // The axis swap mirrors, but so does Unreal's left-handed reading of a triangle: its corners keep their order.
    for (const i of g.indices) indices[k++] = m * n + i;
  });
  const bytes = new Uint8Array(8 + vertices.byteLength + indices.byteLength);
  bytes.set(new Uint8Array(head.buffer)); bytes.set(new Uint8Array(vertices.buffer), 8); bytes.set(new Uint8Array(indices.buffer), 8 + vertices.byteLength);
  return { bytes, startTick, endTick, gain };
}

const triangles = (bodies: readonly Body[], step: number): number =>
  bodies.reduce((sum, b) => sum + (b.geometry.indices.length / 3) * b.pieces.reduce((s, p) => s + Math.ceil((p.end - p.start) / step), 0), 0);

/** The layers as Unreal reads them (effect.json `bodies`) and their vertex files. */
export function unrealBodies(bodies: readonly Body[], budget = UE_MAX_BODY_TRIANGLES): { bodies: UnrealBody[]; files: { path: string; bytes: Uint8Array }[]; report: UeReportItem[] } {
  const report: UeReportItem[] = [], files: { path: string; bytes: Uint8Array }[] = [];
  if (!bodies.length) return { bodies: [], files, report };
  let step = 1;
  while (step < MAX_STEP && triangles(bodies, step) > budget) step++;
  let shown = bodies as Body[];
  const over = triangles(bodies, step) / budget;
  if (over > 1) {
    shown = bodies.map(b => { const keep = Math.max(1, Math.floor(b.pieces.length / over)); return { ...b, pieces: Array.from({ length: keep }, (_, i) => b.pieces[Math.floor((i * b.pieces.length) / keep)]) }; });
    while (triangles(shown, step) > budget && step < 60) step++;
    const all = bodies.reduce((n, b) => n + b.pieces.length, 0), kept = shown.reduce((n, b) => n + b.pieces.length, 0);
    if (kept < all) report.push({ level: 'approximated', item: '3D objects', only: 'unreal', message: `${kept} of ${all} moving 3D objects are exported (an even sample): more would make the mesh too heavy.` });
  }
  if (step > 1) report.push({ level: 'approximated', item: '3D objects', only: 'unreal', message: `Moving 3D objects step through ${Math.round(60 / step)} positions a second, to keep their mesh light.` });
  const out = shown.map((b): UnrealBody => {
    const { geometry: _g, pieces: _p, grid, bend: _b, aspect: _a, scroll: _s, ...look } = b, file = `Bodies/${b.name}.bin`, { bytes, ...rest } = layerFile(b, step);
    files.push({ path: file, bytes });
    return { ...look, file, columns: grid[0], rows: grid[1], ...rest };
  });
  report.push({ level: 'info', item: '3D objects', only: 'unreal', message: `${out.length} layer(s) of 3D objects (paths, paper and cloth, pictures, imported models) become one static mesh each that holds every moment of the movement. Needs the importer plugin of this version or newer.` });
  return { bodies: out, files, report };
}
