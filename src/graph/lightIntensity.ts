// One formula for a PointLight's brightness, for the preview and the engine exports.
import type { PointLightLayer } from './toParticles.ts';
import { trackValue } from './keyframes.ts';
import type { LayerTint } from './pathColor.ts';
import { sampleLifeCurve, type LifeCurveSampler } from '../render/billboardLife.ts';
import { valueNoise4 } from '../runtime/noise.ts';
import { PARTICLE_DT } from '../runtime/particles.ts';
import { spanAt, spanProgress } from '../runtime/spans.ts';

/** Peak (keyframed or constant) x window curve x (1 - flicker noise); zero outside the window. `tick` may be fractional. */
export function lightIntensityAt(l: PointLightLayer, curve: LifeCurveSampler, tick: number): number {
  const on = spanAt(l, tick);
  if (!on) return 0;
  const keyed = l.animation?.numbers.find(t => t.path.join('.') === 'intensity');
  const flicker = l.flicker > 0 ? 1 - l.flicker * (0.5 + 0.5 * valueNoise4(l.seed, tick * PARTICLE_DT * l.flickerRate, 0.5, 0.5, 0)) : 1;
  return (keyed ? trackValue(keyed.keys, tick) : l.intensity) * sampleLifeCurve(curve, spanProgress(on, tick)) * flicker;
}

/** Ticks between samples of a flickering light: 30 a second, over twice the default flicker rate. */
const FLICKER_STEP = 2;
/** The light's brightness as a sparse step track, times `gain` (layerTint), `convert`ed to engine units (rounding there keeps it sparse). */
export function lightTrack(l: PointLightLayer, curve: LifeCurveSampler, duration: number, convert: (v: number) => number, gain?: LayerTint['gain']): [tick: number, value: number][] {
  const out: [number, number][] = [], end = Math.min(duration, l.endTick);
  let last = -1;
  for (let t = 0; t <= end; t++) {
    const on = l.flicker > 0 && spanAt(l, t);
    if (on && (t - on.startTick) % FLICKER_STEP) continue;
    const v = convert(lightIntensityAt(l, curve, t) * (gain ? trackValue(gain, t) : 1));
    if (v !== last) { out.push([t, v]); last = v; }
  }
  return out;
}
