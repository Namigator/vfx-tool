// The editor's vortex (runtime/particles.ts) as cubes of samples, one GPUParticlesAttractorVectorField3D each: Godot has no
// swirl force of its own (orbit_velocity is 2D only). Lengths in metres, Godot axes, around the vortex centre.
// The swirl changes direction at the axis, so within a cell of it the filtered force all but vanishes. The largest cube
// covers no more than where the emitter's particles go, and smaller ones inside it add what the larger ones miss
// (attractor forces add up).
import type { UeEmitter } from '../unreal/types.ts';

type V3 = [number, number, number];
type Vortex = NonNullable<UeEmitter['vortex']>;

/** Cells per side. */
export const VORTEX_RES = 16;
/** Past this many falloffs the swirl is below 5%. */
const FALLOFFS = 3;
/** Each cube's side is this fraction of the one around it, until its cells are fine enough. */
const NEXT = 1 / 4, FINE = 0.12, MAX_CUBES = 3;

const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const godot = (p: readonly number[], scale = 1): V3 => [p[0] * scale, p[2] * scale, p[1] * scale];
const at = (track: readonly (readonly [number, readonly number[]])[] | undefined, tick: number, fixed: readonly number[]): V3 =>
  godot(track?.filter(k => k[0] <= tick).at(-1)?.[1] ?? fixed, 0.01);

/** The acceleration (m/s²) at `r` from the centre. */
function swirl(v: Vortex, r: V3): V3 {
  const l = Math.hypot(...v.axis) || 1, a = godot(v.axis, 1 / l), q = add(r, a, -dot(r, a)), rho = Math.hypot(...q);
  if (rho < 1e-6) return [0, 0, 0];
  const tangential = v.strengthCmS2 / 100, inward = (v.inwardCmS2 ?? 0) / 100, fall = Math.exp(-rho / falloff(v)) / rho;
  return [a[1] * q[2] - a[2] * q[1], a[2] * q[0] - a[0] * q[2], a[0] * q[1] - a[1] * q[0]].map((t, i) => fall * (tangential * t - inward * q[i])) as V3;
}
const falloff = (v: Vortex) => Math.max(0.05, (v.falloffCm ?? 100) / 100);

/** How far from the (moving) centre the emitter's particles get: a few of them flown through its own forces. */
function reach(e: UeEmitter, v: Vortex): number {
  const dt = 1 / 60, on = e.rateOverTime.filter(([, r]) => r > 0).map(([t]) => t), births = [...new Set([...on, ...e.bursts.map(b => b.tick)])].slice(0, 6);
  const size = (e.shape.kind === 'point' ? 0 : e.shape.kind === 'box' ? Math.max(...e.shape.extentsCm) / 2 : e.shape.radiusCm) / 100, aim = godot(e.direction), speed = e.speedCmSMax / 100;
  const sides: V3[] = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], far: number[] = [];
  for (const birth of births.length ? births : [0]) for (const side of sides) for (const way of side.some(Boolean) ? [aim, side] : [aim]) {
    let p = add(godot(e.position, 0.01), side, size), u: V3 = [way[0] * speed, way[1] * speed, way[2] * speed], most = 0;
    for (let k = 0; k < e.lifetimeSecMax * 60; k++) {
      const r = add(p, at(v.track, birth + k, v.positionCm), -1);
      most = Math.max(most, Math.hypot(...r));
      let a = add(godot(e.acceleration, 0.01), swirl(v, r));
      if (e.attract) { const pull = add(at(e.attract.track, birth + k, e.attract.positionCm), p, -1), d = Math.hypot(...pull); a = add(a, pull, e.attract.strengthCmS2 / 100 / Math.hypot(d, (e.attract.softRadiusCm ?? 1) / 100)); }
      u = add([0, 0, 0], add(u, a, dt), Math.exp(-e.drag * Math.LN2 * dt));
      p = add(p, u, dt);
    }
    far.push(most);
  }
  return Math.max(...far);
}

/** Half the cube's side, its strongest force, and one RGB8 slice per z. Godot pushes a particle by (rgb * 2 - 1) x strength
 *  when the node has attenuation 1 and directionality 0 (any directionality mixes in a push along the node's own Z), so a
 *  cell holds (1 + force / strongest) / 2. Checked by rendering both signs against the editor (2026-12-24). */
export type VortexCube = { half: number; strength: number; slices: number[][] };

/** The force Godot takes from a cube at `r`: linear between cell centres, held at the outermost ones, none outside. */
export function readVortexCube({ half, strength, slices }: VortexCube, r: V3): V3 {
  const N = VORTEX_RES, sum: V3 = [0, 0, 0];
  if (r.some(x => Math.abs(x) > half)) return sum;
  const axis = r.map(x => { const u = Math.max(0, Math.min(N - 1, (x / half + 1) / 2 * N - 0.5)), i = Math.min(N - 2, Math.floor(u)); return [i, u - i]; });
  for (let c = 0; c < 8; c++) {
    const [x, y, z] = axis.map(([i], j) => i + (c >> j & 1)), w = axis.reduce((p, [, t], j) => p * (c >> j & 1 ? t : 1 - t), 1);
    for (let j = 0; j < 3; j++) sum[j] += w * (2 * slices[z][(y * N + x) * 3 + j] / 255 - 1) * strength;
  }
  return sum;
}

function cube(half: number, force: (r: V3) => V3): VortexCube {
  const N = VORTEX_RES, cells = Array.from({ length: N }, (_, i) => ((i + 0.5) / N * 2 - 1) * half);
  const field = cells.map(z => cells.flatMap(y => cells.map(x => force([x, y, z]))));
  const strength = Math.max(1e-6, ...field.flat().map(f => Math.hypot(...f)));
  const slices = field.map(slice => slice.flatMap(f => f.map(s => Math.max(0, Math.min(255, Math.round((1 + s / strength) / 2 * 255))))));
  return { half, strength, slices };
}

/** Largest first. */
export function vortexCubes(e: UeEmitter, v: Vortex): VortexCube[] {
  const out: VortexCube[] = [];
  let half = Math.min(Math.max(2, FALLOFFS * falloff(v)), Math.max(0.5, reach(e, v) * 1.1)), missing = (r: V3) => swirl(v, r);
  for (;;) {
    const now = cube(half, missing), before = missing;
    out.push(now);
    if (out.length === MAX_CUBES || 2 * half / VORTEX_RES <= FINE) return out;
    missing = r => add(before(r), readVortexCube(now, r), -1);
    half *= NEXT;
  }
}
