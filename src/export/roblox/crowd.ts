// How many sprites of one emitter lie over one another, from its launch alone.
//   overlap(launch, t) -> sprites over a point the cloud covers, at share t of a life (1 = no overlap)
// Adding layers need it: the editor's tone curve lets twenty glowing puffs fade into a soft grey cloud, Roblox adds their
// shown colours until everything is flat white (snow puff, 2026-12-26). look.ts thinned() turns it into an opacity.
import type { Vec3 } from './types.ts';

export type CrowdLaunch = {
  from: 'direction' | 'outward' | 'inward'; flat: boolean;
  /** Studs: radius the particles start in, speed, diameter of a sprite at share t of a life. */
  radius: number; speed: [number, number]; size: (t: number) => number;
  /** Degrees; seconds; Roblox drag (halvings per second); studs per second squared. */
  spread: number; life: number; drag: number; pull: Vec3;
  bursts: { tick: number; count: number }[]; perSecond: number;
};

/** The part of its square a soft picture visibly fills, as a share of the width. */
const FILLED = 0.7;

export function overlap(l: CrowdLaunch, t: number): number {
  const brake = Math.max(1e-3, l.drag * Math.LN2), travelled = (s: number, share: number) => (s * (1 - Math.exp(-brake * share * l.life))) / brake;
  const together = new Map<number, number>();
  for (const b of l.bursts) together.set(b.tick, (together.get(b.tick) ?? 0) + b.count);
  const burst = Math.max(0, ...together.values()), steady = l.perSecond * l.life, stream = steady > burst, count = Math.max(burst, steady);
  // A burst flies as one shell; a stream lies along the whole way at any moment.
  const mean = (l.speed[0] + l.speed[1]) / 2, far = travelled(mean, stream ? 1 : t), fall = stream ? (Math.hypot(...l.pull) * l.life * l.life) / 2 : 0;
  let wide: number, long: number;
  if (l.from === 'outward') { wide = l.radius + far; long = l.flat ? wide / 2 : wide; }
  else if (l.from === 'inward') { wide = l.radius * (stream ? 2 / 3 : Math.max(0.05, 1 - t)); long = l.flat ? wide / 2 : wide; }
  else {
    wide = l.radius + far * Math.sin((Math.min(90, l.spread * (2 / 3)) * Math.PI) / 180);
    long = Math.max(l.flat ? 0 : l.radius, wide / 2, (stream ? far + fall : travelled(l.speed[1] - l.speed[0], t)) / 2);
  }
  const sprite = ((l.size(t) * FILLED) / 2) ** 2, cloud = wide * long;
  return 1 + (Math.max(0, count - 1) * sprite) / Math.max(1e-6, cloud + sprite);
}
