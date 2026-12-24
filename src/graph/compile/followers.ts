// PathFollower: turns the paths a follower walks into world positions per tick, for whatever rides it.
// It walks EVERY path of its input. Duration mode: each path takes the authored travel ticks. Speed mode: each path takes
// its own length / speed, so arrivals can differ. Stagger delays each path's departure. A repeating window flies again.
import type { Vec3 } from '../../model/types.ts';
import { TICKS_PER_SECOND } from '../../model/types.ts';
import type { ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { ofTrack, type MovingPoint } from '../../runtime/movingPoint.ts';
import { ease, pointAtArcFraction, type Easing } from '../../runtime/paths.ts';
import { spansOf } from '../../runtime/spans.ts';
import { followerDelays, followerTravels, TimingError } from '../eventTiming.ts';
import type { ExpandedNode } from '../expand.ts';
import type { FollowerTravel } from '../particlePlan.ts';
import { compilePathPreview, probePathLengths } from '../toPaths.ts';
import { requiredWindow, triggersOf } from './events.ts';
import { Fail } from './graphContext.ts';
import type { ParticleContext, Track } from './particleContext.ts';
import { windowOf } from './windows.ts';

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
  const schedule = requiredWindow(c, f);
  if (!schedule) return [];
  const inputs = c.into(id, 'paths');
  if (inputs.length !== 1 || inputs[0].source.kind !== 'node') return c.fail('MISSING_REFERENCE', `PathFollower "${id}" needs one connected path source.`, id);
  const source = inputs[0].source, window = windowOf(c, schedule);
  if (!window) return [];

  // A follower is one point per path, so an opening before the last flight is over cuts that flight short.
  const opens = spansOf(window), flights: Flown[] = [];
  for (const [i, o] of opens.entries()) {
    const next = opens[i + 1]?.startTick ?? Infinity, flown = fly(c, f, source, o.startTick, Math.min(o.endTick, next));
    if (!flown) return [];
    flights.push({ ...flown, until: Math.min(o.endTick, next) });
  }
  const early = flights.findIndex((fl, i) => i < flights.length - 1 && opens[i + 1].startTick - opens[i].startTick < fl.slowest);
  if (early >= 0) c.warnings.push({ code: 'INVALID_VALUE', severity: 'warning', nodeId: id, message: `PathFollower "${id}" starts over at tick ${opens[early + 1].startTick}, before its flight of ${flights[early].slowest} ticks is over. Raise the Schedule's Repeat interval to ${flights[early].slowest} or more, or use a second follower.` });

  let lengths: number[] = [];
  try { lengths = probePathLengths(c.input, source.nodeId, source.port, window.startTick); } catch (e) { if (!(e instanceof TimingError)) throw e; }
  return flights[0].riders.map((_, k): Track => {
    const positions: Vec3[] = [];
    for (const [i, { riders, until }] of flights.entries()) {
      const own = ofTrack(riders, k).positions, start = opens[i].startTick, end = opens[i + 1]?.startTick ?? until;
      for (let tick = start; tick < end; tick++) positions.push([...own[Math.min(tick - start, own.length - 1)]] as Vec3);
    }
    return {
      startTick: window.startTick, positions, ...(opens.length > 1 ? { restarts: opens.slice(1).map(o => o.startTick) } : {}),
      flights: flights.map(({ riders, delayOf, travelOf }, i) => {
        const own = ofTrack(riders, k).positions, startTick = opens[i].startTick, arrival = delayOf(k) + travelOf(k);
        return { startTick, departTick: startTick + delayOf(k), arrivalTick: startTick + arrival, arrivalPos: own[Math.min(arrival, own.length - 1)] };
      }),
      lengthMeters: lengths[k] ?? 0, speedMode: c.num(f, 'speed') > 0,
    };
  });
}

type Flown = { riders: Rider[]; delayOf: (path: number) => number; travelOf: (path: number) => number; slowest: number; until: number };

/** One flight, sampled every tick from `start` to `end` and once more, for an arrival exactly at the end; undefined (with the errors recorded) when its path does not compile. */
function fly(c: ParticleContext, f: ExpandedNode, source: { nodeId: string; port: string }, start: number, end: number): Omit<Flown, 'until'> | undefined {
  const id = f.node.id, [travels, delays] = c.timed(t => [followerTravels(t, id, start), followerDelays(t, id, start)]);
  const travelOf = (i: number) => travels[Math.min(i, travels.length - 1)], delayOf = (i: number) => delays[Math.min(i, delays.length - 1)];
  const slowest = Math.max(...Array.from({ length: Math.max(travels.length, delays.length) }, (_, i) => delayOf(i) + travelOf(i)));
  const easing = c.param(f, 'easing') as Easing, orbit = c.num(f, 'orbitSpeed');

  const riders: Rider[] = [];
  for (let tick = start; tick <= Math.min(end, c.doc.durationTicks - 1); tick++) {
    // Once the slowest rider has arrived the paths no longer matter: everyone holds (or orbits).
    if (tick - start <= slowest || !riders.length) {
      const r = compilePathPreview(c.input, tick, { audioHandled: true, probe: { nodeId: source.nodeId, port: source.port } });
      if (!r.ok) { c.errors.push(...r.errors.map(e => ({ ...e, nodeId: e.nodeId ?? id }))); return undefined; }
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
  return { riders, delayOf, travelOf, slowest };
}

type Rider = { positions: Vec3[]; at?: Vec3; orbit?: { center: Vec3; from: Vec3 } };

/** Orbit after arrival: around the path's start point, on a vertical axis, at the height it arrived. */
function orbitPosition({ center, from }: { center: Vec3; from: Vec3 }, angle: number): Vec3 {
  const dx = from[0] - center[0], dz = from[2] - center[2], cos = Math.cos(angle), sin = Math.sin(angle);
  return [center[0] + dx * cos - dz * sin, from[1], center[2] + dx * sin + dz * cos];
}

export const trackData = (t: MovingPoint): MovingPoint => ({ startTick: t.startTick, positions: t.positions.map(p => [...p] as Vec3), ...(t.restarts ? { restarts: [...t.restarts] } : {}) });

/** Descriptor fields of a moving source. */
export const trackFields = ([first, ...rest]: readonly MovingPoint[]): Pick<ParticleEmitterDescriptor, 'sourceTrack' | 'extraSourceTracks'> =>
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
    const first = tracks[0], travelOf = (t: Track) => t.flights[0].arrivalTick - t.startTick;
    if (first) out.push({ nodeId: n.node.id, startTick: first.startTick, travelTicks: travelOf(first), lengthMeters: first.lengthMeters, speedMode: first.speedMode, pathCount: tracks.length, travels: tracks.map(travelOf), lengths: tracks.map(t => t.lengthMeters), flights: first.flights.map(x => x.startTick) });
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
        const arrivals = followerTracks(c, f).map(t => t.flights[0].arrivalTick);
        if (new Set(arrivals).size > 1) c.warnings.push({ code: 'INVALID_VALUE', severity: 'warning', nodeId: f.node.id, message: `PathFollower "${f.node.id}" has ${arrivals.length} arrivals at different ticks; the triggered schedule "${s.node.id}" starts at the first (tick ${Math.min(...arrivals)}).` });
      }
    } catch (e) { if (!(e instanceof Fail)) throw e; }
  }
}
