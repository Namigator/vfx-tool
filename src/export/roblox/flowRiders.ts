// Roblox cannot steer a ParticleEmitter's particles along a path. A swarm carried by a path becomes emitters that ride
// it: each takes the particles born in one short slot of time along (LockedToPart), then goes back for a later slot.
//   flowRiders(e, flow, lifeTicks, duration)   the riding emitters for `e`; flow offsets in studs
import { TICKS_PER_SECOND } from '../../model/types.ts';
import { flowAt, type FlowKeys } from '../flowKeys.ts';
import { r3 } from './convert.ts';
import type { RbxEmitter, Vec3 } from './types.ts';

/** Slots per lifetime: more make a smoother stream out of more emitters. */
const SLOTS_PER_LIFE = 8;
/** Ticks between path keys. */
const STEP = 2;

type Trip = { from: number; /** End of the slot, exclusive. */ to: number };

export function flowRiders(e: RbxEmitter, flow: FlowKeys, lifeTicks: { min: number; max: number }, duration: number): RbxEmitter[] {
  const mean = (lifeTicks.min + lifeTicks.max) / 2, travel = flow.seconds ? flow.seconds * TICKS_PER_SECOND : mean, slot = Math.max(1, Math.round(Math.min(mean, travel) / SLOTS_PER_LIFE));
  const rateAt = (t: number) => { let v = 0; for (const [k, x] of e.rate) if (k <= t) v = x; return v; };
  const rates = Array.from({ length: duration }, (_, t) => rateAt(t)), burstTicks = new Set(e.bursts.map(b => b.tick));
  const riders: { free: number; trips: Trip[] }[] = [];
  for (let t = 0; t < duration; t++) {
    if (!rates[t] && !burstTicks.has(t)) continue;
    const trip = { from: t, to: Math.min(duration, t + slot) };
    let r = riders.find(x => x.free <= t);
    if (!r) riders.push(r = { free: 0, trips: [] });
    r.trips.push(trip);
    r.free = trip.to + Math.ceil(lifeTicks.max) + 1;
    t = trip.to - 1;
  }
  const home = (t: number): Vec3 => (e.path?.length ? (e.path.length > 1 ? flowAt(e.path, t) : e.path[0][1]) : e.position);
  return riders.map(({ trips }, i) => {
    const path: [number, Vec3][] = [], rate: [number, number][] = [];
    const setRate = (t: number, v: number) => { if (v !== (rate.at(-1)?.[1] ?? 0)) rate.push([t, v]); };
    for (const { from, to } of trips) {
      const at = home(from), last = Math.min(duration, to + lifeTicks.max);
      // Half the slot late: a particle is then at most half a slot ahead of or behind its place on the path.
      const lead = rates.slice(from, to).some(v => v > 0) ? (to - from) / 2 : 0;
      for (let t = from; ; t = Math.min(last, t + STEP)) {
        const p = flowAt(flow.keys, Math.min(1, Math.max(0, (t - from - lead) / travel)));
        path.push([t, at.map((v, k) => r3(v + p[k])) as Vec3]);
        if (t >= last) break;
      }
      for (let t = from; t < to; t++) setRate(t, rates[t]);
      if (to < duration) setRate(to, 0);
    }
    const bursts = e.bursts.filter(b => trips.some(t => b.tick >= t.from && b.tick < t.to));
    return { ...e, name: i ? `${e.name}_rider${i + 1}` : e.name, position: path[0][1], path, rate, bursts, lockedToPart: true };
  });
}
