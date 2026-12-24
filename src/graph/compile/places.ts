// Where a renderer, emitter or force hangs: a still point, or the points it moves along (a PathFollower, or an
// OffsetAnchor hung on one). World space, per tick, so nothing downstream needs to know what carries it.
import type { GradientValue, Vec3 } from '../../model/types.ts';
import { movingPointAt, movingRange, ofTrack, type MovingPoint } from '../../runtime/movingPoint.ts';
import { inverseTransformPoint, transformPoint, unit } from '../../runtime/rotate.ts';
import type { ExpandedNode } from '../expand.ts';
import { pathColors, type PathColorMode, type PathTint } from '../pathColor.ts';
import { followerTracks } from './followers.ts';
import type { ParticleContext, Track } from './particleContext.ts';

/** The tracks an anchor input rides, one per path; [] for a still anchor. */
export function tracksOf(c: ParticleContext, anchor: ExpandedNode | undefined): Track[] {
  if (!anchor) return [];
  if (anchor.node.type === 'PathFollower') return followerTracks(c, anchor);
  const known = c.tracks.get(anchor.node.id);
  if (known) return known;
  const out = offsetTracks(c, anchor);
  c.tracks.set(anchor.node.id, out);
  return out;
}

function offsetTracks(c: ParticleContext, anchor: ExpandedNode): Track[] {
  const riders = c.anchors.riders(anchor), own = new Map(riders.map(f => [f, followerTracks(c, f)]));
  const lead = riders.length ? own.get(riders[0])! : [];
  if (!lead.length || [...own.values()].some(t => !t.length)) return [];
  const local = new Map([...own].map(([f, tracks]) => [f, tracks.map((t): MovingPoint => ({ startTick: t.startTick, positions: t.positions.map(p => inverseTransformPoint(c.transform, p)) }))]));
  const [first, last] = movingRange([...own.values()].flat()), out: Vec3[][] = [];
  for (let tick = first; tick <= last; tick++) {
    c.anchors.points(anchor, f => local.get(f)!.map(t => movingPointAt(t, tick))).forEach((p, k) => (out[k] ??= []).push(transformPoint(c.transform, p)));
  }
  const restarts = [...new Set([...own.values()].flat().flatMap(t => t.restarts ?? []))].sort((a, b) => a - b);
  return out.map((positions, k): Track => {
    const t = ofTrack(lead, k), moved = { startTick: first, positions, ...(restarts.length ? { restarts } : {}) };
    return { ...t, ...moved, flights: t.flights.map(f => ({ ...f, arrivalPos: movingPointAt(moved, f.arrivalTick) })) };
  });
}

/** Colour by path of the follower carrying an anchor input. */
export function pathTintOf(c: ParticleContext, anchor: ExpandedNode | undefined): { pathTint?: PathTint } {
  const carrier = anchor && c.anchors.riders(anchor)[0];
  if (!carrier?.effectiveEnabled) return {};
  const tracks = tracksOf(c, anchor);
  const colors = pathColors(c.param(carrier, 'pathColor') as PathColorMode, c.param(carrier, 'pathGradient') as GradientValue, tracks.length);
  if (!colors || !tracks.length) return {};
  const flights = tracks[0].flights.map(f => f.startTick);
  return { pathTint: { colors, from: tracks.map(t => t.flights[0].departTick), ticks: c.num(carrier, 'pathColorTicks'), ...(flights.length > 1 ? { flights } : {}) } };
}

/** An anchor input in world space: `tracks` when it moves, else `still`; neither when it does not resolve. */
export type Place = { still?: Vec3; tracks: MovingPoint[] };

export function placeOf(c: ParticleContext, anchor: ExpandedNode | undefined): Place | undefined {
  if (!anchor) return undefined;
  const tracks = tracksOf(c, anchor);
  if (tracks.length) return { tracks };
  const still = c.anchors.still(anchor);
  return still && { still: transformPoint(c.transform, still), tracks: [] };
}

/** Something computed from two places on every tick either of them moves, one list per path; undefined when both are still. */
export function overPlaces(a: Place, b: Place, value: (a: Vec3, b: Vec3) => Vec3 | undefined, fallback: Vec3): MovingPoint[] | undefined {
  const moving = [...a.tracks, ...b.tracks];
  if (!moving.length) return undefined;
  const [first, last] = movingRange(moving), at = (p: Place, k: number, tick: number) => (p.tracks.length ? movingPointAt(ofTrack(p.tracks, k), tick) : p.still!);
  return Array.from({ length: Math.max(a.tracks.length, b.tracks.length) }, (_, k) => {
    const values = Array.from({ length: last - first + 1 }, (_, i) => value(at(a, k, first + i), at(b, k, first + i)));
    let held = values.find(v => v) ?? fallback;
    return { startTick: first, positions: values.map((v): Vec3 => { held = v ?? held; return [held[0], held[1], held[2]]; }) };
  });
}

/** The unit direction from one place to another, per tick; undefined when both are still. */
export const aimsBetween = (from: Place, to: Place, fallback: Vec3): MovingPoint[] | undefined =>
  overPlaces(from, to, (a, b) => unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]), fallback);
