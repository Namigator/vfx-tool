// The PathFlow force: a path carries each particle from its start to its end while the particle ages.
//   flowOffset(flow, path, age, life)   how far from its birthplace the path has carried a particle (metres)
//   flowPathOf(flow, ordinal, track?)   which of the paths a particle rides
//   flowError(input)                    what is wrong with an unchecked flow, else undefined
//   flowSpeed(flows, particle, age, dt)  how fast several flows together move a particle
// It moves the particle itself and leaves its velocity alone: drag slows the particle's own drift, never the ride.
import type { Vec3 } from '../model/types.ts';
import { ease, type Easing } from './paths.ts';

export type PathFlow = {
  kind: 'flow';
  /** Each path as points spaced evenly along its length. */
  paths: Vec3[][];
  /** Ticks from start to end; 0 = the particle's whole life. */
  ticks: number;
  easing: Easing;
};

/** Most points one flow may hold over all its paths (implementation limit). */
export const MAX_FLOW_POINTS = 8192;
const EASINGS: readonly unknown[] = ['linear', 'easeIn', 'easeOut', 'easeInOut'];

/** Riders of a PathFollower keep to their own path number; other particles take the paths in turn. */
export const flowPathOf = (flow: PathFlow, ordinal: number, track?: number): number => (track ?? ordinal) % flow.paths.length;

export function flowOffset(flow: PathFlow, path: number, age: number, life: number): Vec3 {
  const p = flow.paths[path], x = ease(flow.easing, age / (flow.ticks || life)) * (p.length - 1), i = Math.min(p.length - 2, Math.floor(x)), u = x - i, a = p[i], b = p[i + 1];
  return [a[0] + (b[0] - a[0]) * u - p[0][0], a[1] + (b[1] - a[1]) * u - p[0][1], a[2] + (b[2] - a[2]) * u - p[0][2]];
}

export function flowError(o: Record<string, unknown>): string | undefined {
  const paths = o.paths, finite = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(c => typeof c === 'number' && Number.isFinite(c));
  if (!Array.isArray(paths) || !paths.length || !paths.every(p => Array.isArray(p) && p.length >= 2 && p.every(finite))) return 'flow.paths must be 1+ paths of 2+ finite points.';
  if (paths.reduce((n: number, p: unknown[]) => n + p.length, 0) > MAX_FLOW_POINTS) return `flow.paths may hold at most ${MAX_FLOW_POINTS} points in all.`;
  if (!Number.isInteger(o.ticks) || (o.ticks as number) < 0 || (o.ticks as number) > 600) return 'flow.ticks must be an integer 0..600.';
  return EASINGS.includes(o.easing) ? undefined : 'flow.easing must be linear, easeIn, easeOut or easeInOut.';
}

/** `follower`: the emitter rides several follower paths. How fast the flows together move a particle over the tick that ends at `age` (metres per second). */
export function flowSpeed(flows: readonly PathFlow[], p: { entityOrdinal: number; track?: number; lifetimeTicks: number }, age: number, dt: number, follower: boolean): Vec3 {
  const v: Vec3 = [0, 0, 0];
  for (const f of flows) {
    const k = flowPathOf(f, p.entityOrdinal, follower ? p.track ?? 0 : undefined), a = flowOffset(f, k, age - 1, p.lifetimeTicks), b = flowOffset(f, k, age, p.lifetimeTicks);
    for (let i = 0; i < 3; i++) v[i] += (b[i] - a[i]) / dt;
  }
  return v;
}
