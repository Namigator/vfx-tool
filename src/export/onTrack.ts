// Engines give every path of a PathFollower its own emitter. This is the part of a particle system that rides path k:
// its own source, and the force centres and aims that belong to that path.
import { ofTrack, type MovingPoint } from '../runtime/movingPoint.ts';
import type { ParticleEmitterDescriptor } from '../runtime/particles.ts';

export const pathCount = (d: ParticleEmitterDescriptor): number => 1 + (d.extraSourceTracks?.length ?? 0);

export function onTrack(d: ParticleEmitterDescriptor, k: number): ParticleEmitterDescriptor {
  const own = (points: MovingPoint[] | undefined) => points && [ofTrack(points, k)];
  return {
    ...d, sourceTrack: k > 0 ? d.extraSourceTracks![k - 1] : d.sourceTrack, extraSourceTracks: undefined,
    ...(d.emission?.axes ? { emission: { ...d.emission, axes: own(d.emission.axes) } } : {}),
    operators: d.operators.map(o => (o.kind === 'attract' ? { ...o, centers: own(o.centers) } : o.kind === 'vortex' ? { ...o, centers: own(o.centers), axes: own(o.axes) }
      : o.kind === 'flow' && d.extraSourceTracks ? { ...o, paths: [o.paths[k % o.paths.length]] } : o)),
  };
}

/** A moving point as [tick, value] keys for players that glide from key to key: changed ticks only, and the end of each rest. */
export function changedTicks<T extends readonly number[]>(p: MovingPoint, value: (v: readonly number[]) => T): [number, T][] {
  const out: [number, T][] = [];
  let last = '';
  p.positions.forEach((v, i) => {
    const q = value(v), key = q.join(), tick = p.startTick + i, before = out.at(-1);
    if (key === last) return;
    if (before && before[0] < tick - 1) out.push([tick - 1, before[1]]);
    out.push([tick, q]);
    last = key;
  });
  return out;
}
