// ScreenFlash and CameraImpulse → flashes and camera shakes at event ticks (preview-only, reduced-motion aware).
import type { ColorValue } from '../../model/types.ts';
import { sampleUnit } from '../../runtime/random.ts';
import type { ExpandedNode } from '../expand.ts';
import type { PresentationPlan } from '../particlePlan.ts';
import { triggersOf } from './events.ts';
import { followerTracks } from './followers.ts';
import { Fail } from './graphContext.ts';
import type { ParticleContext } from './particleContext.ts';

export function compilePresentation(c: ParticleContext): PresentationPlan {
  const out: PresentationPlan = { flashes: [], impulses: [] }, outputId = c.graph.rootOutputNodeId;
  for (const e of c.into(outputId, 'presentation')) {
    try {
      const p = c.sourceNode(e.source, outputId, 'presentation'), { id, type } = p.node;
      if (!p.effectiveEnabled) continue;
      if (type !== 'ScreenFlash' && type !== 'CameraImpulse') c.fail('UNKNOWN_NODE', `Presentation source "${id}" (${type}) is not supported; use ScreenFlash or CameraImpulse.`, id);
      c.noDrivenParams(p, ['trigger']);
      for (const tick of cueTicks(c, p)) {
        if (tick >= c.doc.durationTicks) continue;
        const cue = { nodeId: id, tick, durationTicks: c.num(p, 'durationTicks') };
        if (type === 'ScreenFlash') out.flashes.push({ ...cue, color: c.param(p, 'color') as ColorValue, alpha: c.num(p, 'alpha') });
        else out.impulses.push({ ...cue, translation: c.num(p, 'translation') * c.transform.scale, rotation: c.num(p, 'rotation'),
          seed: sampleUnit({ documentSeed: c.doc.seed, randomStreamId: p.node.randomStreamId, eventRandomKey: String(tick), entityOrdinal: 0, propertyKey: 'shake', sampleOrdinal: 0 }) * 4294967296 >>> 0 });
      }
    } catch (e) { if (!(e instanceof Fail)) throw e; }
  }
  return out;
}

function cueTicks(c: ParticleContext, p: ExpandedNode): number[] {
  const ticks: number[] = [];
  for (const { node: s, port, delay } of triggersOf(c, p.node.id)) {
    if (!s.effectiveEnabled) continue;
    if (s.node.type === 'Schedule') {
      const repeat = c.param(s, 'mode') === 'repeat', count = repeat ? c.num(s, 'repeatCount') : 1, interval = repeat ? c.num(s, 'repeatIntervalTicks') : 0;
      const end = port === 'end' ? c.num(s, 'durationTicks') : 0;
      for (const start of c.startsOf(s)) for (let k = 0; k < count; k++) ticks.push(start + k * interval + end + delay);
    } else if (s.node.type === 'PathFollower') {
      ticks.push(...new Set(followerTracks(c, s).flatMap(t => t.flights.map(f => f.arrivalTick + delay)))); // Paths arriving together are one cue.
    } else c.fail('UNKNOWN_NODE', `${p.node.type} "${p.node.id}" trigger from ${s.node.type} is not supported; use a Schedule or PathFollower arrival.`, p.node.id);
  }
  return ticks;
}
