// Spawn rate over the effect, shared by every engine exporter.
import type { ParticleEmitterDescriptor } from '../runtime/particles.ts';
import { trackValue } from '../graph/keyframes.ts';
import { spanAt, spanProgress } from '../runtime/spans.ts';

/** perSecond x window curve x a keyframed perSecond, as a sparse step track [tick, particles per second]; [] = no rate. */
export function rateTrack(d: ParticleEmitterDescriptor, duration: number): [tick: number, value: number][] {
  const r = d.rate;
  const keyed = d.animation?.find(t => t.path.length === 2 && t.path[0] === 'rate' && t.path[1] === 'perSecond');
  if (!r || (r.perSecond <= 0 && !keyed)) return [];
  const curve = r.curve, out: [number, number][] = [];
  let last = -1;
  for (let t = r.startTick; t < Math.min(r.endTick, duration); t++) {
    const open = spanAt(r, t), u = open ? spanProgress(open, t) : 0;
    let k = open ? 1 : 0;
    if (open && curve?.length) { let i = 1; while (i < curve.length - 1 && curve[i].x < u) i++; const a = curve[i - 1], b = curve[i]; k = u <= a.x ? a.y : u >= b.x ? b.y : a.y + ((b.y - a.y) * (u - a.x)) / (b.x - a.x); }
    const v = Math.round((keyed ? trackValue(keyed.keys, t) : r.perSecond) * k * 10) / 10;
    if (v !== last) { out.push([t, v]); last = v; }
  }
  out.push([Math.min(r.endTick, duration), 0]);
  return out;
}
