// The effect-wide limits: point lights on at once, particles born in total, particles alive at once.
import type { Diagnostic } from '../../model/types.ts';
import { TICKS_PER_SECOND } from '../../model/types.ts';
import { DEFAULT_MAX_TOTAL_BIRTHS, type ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { spanAt, spansOf } from '../../runtime/spans.ts';
import { MAX_ACTIVE_LIGHTS, type PointLightLayer } from '../particlePlan.ts';

/** The busiest moment is always one where some light comes on, so only those ticks are checked. */
export function lightBudgetError(lights: readonly PointLightLayer[]): { message: string; nodeId: string } | undefined {
  for (const l of lights) for (const { startTick } of spansOf(l)) {
    const on = lights.filter(o => spanAt(o, startTick)).length;
    if (on > MAX_ACTIVE_LIGHTS) return { nodeId: l.nodeId, message: `${on} point lights are active at tick ${startTick}; the limit is ${MAX_ACTIVE_LIGHTS}. Shorten or merge light windows.` };
  }
  return undefined;
}

/** Worst case over all systems: every particle is taken to live its longest lifetime. */
export function particleBudgetError(descriptors: readonly ParticleEmitterDescriptor[], duration: number, particleBudget: number): Diagnostic | undefined {
  const live = new Array<number>(duration).fill(0);
  let total = 0;
  for (const d of descriptors) {
    const births = birthsPerTick(d, duration), span = d.lifetimeTicks.max;
    for (let t = 0; t < duration; t++) {
      total += births[t];
      for (let u = t; u < Math.min(duration, t + span); u++) live[u] += births[t];
    }
  }
  if (total > DEFAULT_MAX_TOTAL_BIRTHS) {
    return { code: 'BUDGET_EXCEEDED', severity: 'error', message: `Preview would birth up to ${total} particles in total; the limit is ${DEFAULT_MAX_TOTAL_BIRTHS}. Reduce burst, rate or repeats.` };
  }
  const peak = Math.max(0, ...live);
  if (peak > particleBudget) {
    return { code: 'BUDGET_EXCEEDED', severity: 'error', message: `Preview could keep up to ${peak} particles alive at once; the limit is ${particleBudget}. Increase Live particle budget in Effect settings, or reduce burst, rate or lifetime.` };
  }
  return undefined;
}

function birthsPerTick(d: ParticleEmitterDescriptor, duration: number): number[] {
  const births = new Array<number>(duration).fill(0);
  const sources = 1 + (d.extraSourceTracks?.length ?? 0); // Each path of a follower emits the full amount.
  for (const b of d.bursts) births[b.tick] += b.count * (b.position || b.track !== undefined ? 1 : sources);
  if (d.rate) {
    let emitted = 0, eligible = 0;
    for (let t = d.rate.startTick; t < d.rate.endTick; t++) {
      if (!spanAt(d.rate, t)) continue;
      const due = Math.floor((++eligible * d.rate.perSecond) / TICKS_PER_SECOND);
      births[t] += (due - emitted) * sources;
      emitted = due;
    }
  }
  return births;
}
