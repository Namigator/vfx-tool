// PathFollower: turns the paths a follower walks into world positions per tick, for whatever rides it.
// It walks EVERY path of its input. Duration mode: each path takes the authored travel ticks. Speed mode: each path takes
// its own length / speed, so arrivals can differ. Stagger delays each path's departure.
import type { GradientValue, Vec3 } from '../../model/types.ts';
import { TICKS_PER_SECOND } from '../../model/types.ts';
import type { ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { ease, pointAtArcFraction, type Easing } from '../../runtime/paths.ts';
import { followerDelays, followerTravels, TimingError } from '../eventTiming.ts';
import type { ExpandedNode } from '../expand.ts';
import type { FollowerTravel } from '../particlePlan.ts';
import { pathColors, type PathColorMode, type PathTint } from '../pathColor.ts';
import { compilePathPreview, probePathLengths } from '../toPaths.ts';
import { requiredWindow, triggersOf } from './events.ts';
import { Fail } from './graphContext.ts';
import type { ParticleContext, Track } from './particleContext.ts';

/** One Track per path; [] when the follower or its window is disabled. */
export function followerTracks(c: ParticleContext, f: ExpandedNode): Track[] {
  const id = f.node.id, known = c.tracks.get(id);
  if (known) return known;
  c.tracks.set(id, []);
  const out = f.effectiveEnabled ? sampleTracks(c, f) : [];
  c.tracks.set(id, out);
  return out;
}

function sampleTracks(c: ParticleContext, f: ExpandedNode): Track[] {
  const id = f.node.id;
  c.noDrivenParams(f, ['paths', 'window']);
  const window = requiredWindow(c, f);
  if (!window) return [];
  const start = c.num(window, 'startTicks'), end = Math.min(c.doc.durationTicks, start + c.num(window, 'durationTicks'));
  const inputs = c.into(id, 'paths');
  if (inputs.length !== 1 || inputs[0].source.kind !== 'node') return c.fail('MISSING_REFERENCE', `PathFollower "${id}" needs one connected path source.`, id);
  const source = inputs[0].source;
  const [travels, delays] = c.timed(t => [followerTravels(t, id, start), followerDelays(t, id, start)]);
  const travelOf = (i: number) => travels[Math.min(i, travels.length - 1)], delayOf = (i: number) => delays[Math.min(i, delays.length - 1)];
  const slowest = Math.max(...Array.from({ length: Math.max(travels.length, delays.length) }, (_, i) => delayOf(i) + travelOf(i)));
  const easing = c.param(f, 'easing') as Easing, orbit = c.num(f, 'orbitSpeed');

  const riders: Rider[] = [];
  for (let tick = start; tick < end; tick++) {
    // Once the slowest rider has arrived the paths no longer matter: everyone holds (or orbits).
    if (tick - start <= slowest || !riders.length) {
      const r = compilePathPreview(c.input, tick, { audioHandled: true, probe: { nodeId: source.nodeId, port: source.port } });
      if (!r.ok) { c.errors.push(...r.errors.map(e => ({ ...e, nodeId: e.nodeId ?? id }))); return []; }
      const paths = r.value.probe ?? [];
      if (!riders.length) {
        if (!paths.length || paths.some(p => p.points.length === 0)) return c.fail('MISSING_REFERENCE', `PathFollower "${id}" path source produced no path at tick ${tick}.`, id);
        riders.push(...paths.map(() => ({ positions: [] })));
      }
      riders.forEach((rider, i) => {
        const points = paths[i]?.points;
        if (!points?.length) return;
        const u = (tick - start - delayOf(i)) / travelOf(i);
        if (u <= 1 || !rider.at) rider.at = pointAtArcFraction(points, ease(easing, Math.max(0, Math.min(1, u))));
        if (orbit !== 0 && u >= 1) rider.orbit ??= { center: [...points[0]] as Vec3, from: [...points[points.length - 1]] as Vec3 };
      });
    }
    riders.forEach((rider, i) => {
      if (!rider.at) return;
      const since = tick - start - delayOf(i) - travelOf(i);
      rider.positions.push(rider.orbit && since > 0 ? orbitPosition(rider.orbit, (orbit * since) / TICKS_PER_SECOND) : [...rider.at] as Vec3);
    });
  }
  if (!riders[0]?.positions.length) return [];

  let lengths: number[] = [];
  try { lengths = probePathLengths(c.input, source.nodeId, source.port, start); } catch (e) { if (!(e instanceof TimingError)) throw e; }
  return riders.map(({ positions }, i): Track => {
    const arrival = delayOf(i) + travelOf(i);
    return { startTick: start, positions, arrivalTick: start + arrival, arrivalPos: positions[Math.min(arrival, positions.length - 1)], lengthMeters: lengths[i] ?? 0, speedMode: c.num(f, 'speed') > 0, departTick: start + delayOf(i) };
  });
}

type Rider = { positions: Vec3[]; at?: Vec3; orbit?: { center: Vec3; from: Vec3 } };

/** Orbit after arrival: around the path's start point, on a vertical axis, at the height it arrived. */
function orbitPosition({ center, from }: { center: Vec3; from: Vec3 }, angle: number): Vec3 {
  const dx = from[0] - center[0], dz = from[2] - center[2], cos = Math.cos(angle), sin = Math.sin(angle);
  return [center[0] + dx * cos - dz * sin, from[1], center[2] + dx * sin + dz * cos];
}

/** The tracks an anchor input rides: a PathFollower's, or none for a still anchor. */
export const tracksOf = (c: ParticleContext, anchor: ExpandedNode | undefined): Track[] => (anchor?.node.type === 'PathFollower' ? followerTracks(c, anchor) : []);

/** Colour by path of the follower an anchor input rides. */
export function pathTintOf(c: ParticleContext, anchor: ExpandedNode | undefined): { pathTint?: PathTint } {
  if (anchor?.node.type !== 'PathFollower' || !anchor.effectiveEnabled) return {};
  const tracks = followerTracks(c, anchor);
  const colors = pathColors(c.param(anchor, 'pathColor') as PathColorMode, c.param(anchor, 'pathGradient') as GradientValue, tracks.length);
  return colors && tracks.length ? { pathTint: { colors, from: tracks.map(t => t.departTick), ticks: c.num(anchor, 'pathColorTicks') } } : {};
}

export const trackData = (t: Track) => ({ startTick: t.startTick, positions: t.positions.map(p => [...p] as Vec3) });

/** Descriptor fields of a moving source. */
export const trackFields = ([first, ...rest]: Track[]): Pick<ParticleEmitterDescriptor, 'sourceTrack' | 'extraSourceTracks'> =>
  first ? { sourceTrack: trackData(first), ...(rest.length ? { extraSourceTracks: rest.map(trackData) } : {}) } : {};

/**
 * Every enabled follower's resolved travel, shown next to its knobs. Runs after the renderers: a follower not sampled by
 * then plays no part yet, so one still missing its path or window is a draft and must not stop the effect.
 */
export function followerTravelList(c: ParticleContext): FollowerTravel[] {
  const out: FollowerTravel[] = [];
  for (const n of c.nodes.values()) {
    if (n.node.type !== 'PathFollower' || !n.effectiveEnabled) continue;
    const errors = c.errors.length;
    let tracks: Track[] = [];
    try { tracks = followerTracks(c, n); } catch (e) { if (!(e instanceof Fail)) throw e; }
    c.errors.length = errors;
    const first = tracks[0];
    if (first) out.push({ nodeId: n.node.id, startTick: first.startTick, travelTicks: first.arrivalTick - first.startTick, lengthMeters: first.lengthMeters, speedMode: first.speedMode, pathCount: tracks.length, travels: tracks.map(t => t.arrivalTick - t.startTick), lengths: tracks.map(t => t.lengthMeters) });
  }
  return out;
}

/** A Schedule started by an arrival starts at the FIRST one; say so when the paths arrive at different ticks. */
export function warnUnevenArrivals(c: ParticleContext): void {
  for (const s of c.nodes.values()) {
    if (s.node.type !== 'Schedule' || !s.effectiveEnabled) continue;
    try {
      for (const { node: f, port } of triggersOf(c, s.node.id)) {
        if (f.node.type !== 'PathFollower' || !f.effectiveEnabled || port !== 'arrival') continue;
        const arrivals = followerTracks(c, f).map(t => t.arrivalTick);
        if (new Set(arrivals).size > 1) c.warnings.push({ code: 'INVALID_VALUE', severity: 'warning', nodeId: f.node.id, message: `PathFollower "${f.node.id}" has ${arrivals.length} arrivals at different ticks; the triggered schedule "${s.node.id}" starts at the first (tick ${Math.min(...arrivals)}).` });
      }
    } catch (e) { if (!(e instanceof Fail)) throw e; }
  }
}
