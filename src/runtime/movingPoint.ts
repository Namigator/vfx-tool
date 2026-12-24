// A point (or a direction) that moves over effect time, sampled per tick and held at both ends.
// Shared by emitters riding a path, force centres, aims and lights.
import type { Vec3 } from '../model/types.ts';

/** positions[i] is the value at tick startTick + i. `restarts`: ticks where it jumps back to begin again instead of moving there. */
export type MovingPoint = { startTick: number; positions: Vec3[]; restarts?: number[] };

export const movingPointAt = (p: MovingPoint, tick: number): Vec3 =>
  p.positions[Math.max(0, Math.min(p.positions.length - 1, Math.floor(tick) - p.startTick))];

/** The point belonging to path `track` when several are listed; the last one serves every path beyond it. */
export const ofTrack = <T>(points: readonly T[], track: number): T => points[Math.min(track, points.length - 1)];

/** The ticks the given points move in: [first, last]. */
export function movingRange(points: readonly MovingPoint[]): [number, number] {
  return [Math.min(...points.map(p => p.startTick)), Math.max(...points.map(p => p.startTick + p.positions.length - 1))];
}
