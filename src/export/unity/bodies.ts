// Baked 3D objects (bodies.ts) in Unity's axes: Z mirrored, so triangles and rotations turn the other way. Read by
// integrations/unity/VfxStudio (VfxBodyData.cs), whose JSON reader wants flat number arrays.
import { BODY_FRAME, type Body, type BodyGeometry } from '../bodies.ts';

export type UnityBody = {
  name: string; order: number; vertices: number[]; normals: number[]; uvs: number[]; colors: number[]; triangles: number[];
  lit: boolean; roughness: number; metalness: number; emission: number; cutoff: number; blend: Body['blend'];
  texture: string; columns: number; rows: number; repeats: boolean; scroll: number[]; bend: number[]; aspect: number; pieces: Body['pieces'];
};

const mirrored = (a: readonly number[], k = -1): number[] => a.map((v, i) => (i % 3 === 2 ? k * v || 0 : -k * v || 0));

/** Unity's stock shaders light a back face as if it were the front: shapes seen from both sides get a second, turned skin. */
function bothSides(g: BodyGeometry): BodyGeometry {
  const n = g.positions.length / 3, back: number[] = [];
  for (let i = 0; i < g.indices.length; i += 3) back.push(g.indices[i] + n, g.indices[i + 2] + n, g.indices[i + 1] + n);
  return { positions: [...g.positions, ...g.positions], normals: [...g.normals, ...g.normals.map(v => -v || 0)], uvs: [...g.uvs, ...g.uvs], ...(g.colors ? { colors: [...g.colors, ...g.colors] } : {}), indices: [...g.indices, ...back] };
}

export function unityBody(b: Body): UnityBody {
  const g = b.twoSided ? bothSides(b.geometry) : b.geometry, triangles: number[] = [];
  for (let i = 0; i < g.indices.length; i += 3) triangles.push(g.indices[i], g.indices[i + 2], g.indices[i + 1]);
  return {
    name: b.name, order: b.order ?? 0, vertices: mirrored(g.positions), normals: mirrored(g.normals), uvs: g.uvs, colors: g.colors ?? [], triangles,
    lit: b.lit, roughness: b.roughness, metalness: b.metalness, emission: b.emission, cutoff: b.cutoff, blend: b.blend,
    texture: b.textureFile ?? '', columns: b.grid[0], rows: b.grid[1], repeats: b.repeats, scroll: b.scroll ? [...b.scroll] : [],
    bend: b.bend ? [b.bend.flutter, b.bend.speed, b.bend.waves, b.bend.curl, b.bend.angle, b.bend.softness, b.bend.hold === 'front' ? 1 : 0] : [], aspect: b.aspect,
    // z of the place, and x and y of the rotation, change sign.
    pieces: b.pieces.map(p => ({ ...p, frames: p.frames.map((v, i) => ([3, 4, 5].includes(i % BODY_FRAME) ? -v || 0 : v)) })),
  };
}
