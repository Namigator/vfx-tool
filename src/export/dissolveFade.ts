// The editor's dissolve eats holes into a sprite with a noise mask; no engine's stock particle material does that. The
// exports fade the sprite instead by the share of it the editor still draws, so it is gone when the editor's is.
import type { ParticlePreviewLayer } from '../graph/toParticles.ts';

/** Share of a sprite left at each dissolve threshold: mean of the shader's smoothstep over assets/sprites/dissolve-noise.png
 *  (softness 0.08-0.2 changes it by under 0.05). */
const LEFT: [threshold: number, share: number][] = [[0, 1], [0.2, 0.99], [0.3, 0.95], [0.4, 0.79], [0.5, 0.485], [0.6, 0.19], [0.7, 0.045], [0.85, 0.002], [1, 0]];
const STEPS = 6;

/** Opacity multiplier at life fraction `t` (PreviewViewport BILLBOARD_FRAGMENT: threshold = amount x progress since start). */
export function dissolveFade(d: ParticlePreviewLayer['dissolve'], t: number): number {
  if (!d) return 1;
  const x = d.amount * Math.min(1, Math.max(0, (t - d.start) / Math.max(1e-3, 1 - d.start)));
  let i = 1;
  while (i < LEFT.length - 1 && LEFT[i][0] < x) i++;
  const [a, va] = LEFT[i - 1], [b, vb] = LEFT[i];
  return va + (vb - va) * Math.min(1, (x - a) / (b - a));
}
/** Life fractions a sampled opacity curve needs so the fade keeps its shape. */
export const dissolveTimes = (d: ParticlePreviewLayer['dissolve']): number[] =>
  d ? Array.from({ length: STEPS + 1 }, (_, i) => d.start + ((1 - d.start) * i) / STEPS) : [];
export const DISSOLVE_MESSAGE = 'Dissolve (burning holes with a glowing edge) becomes a plain fade that ends at the same moment.';
