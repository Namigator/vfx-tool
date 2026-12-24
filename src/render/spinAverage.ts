// OverLife spin speed: the angle after age t with angular velocity w scaled by curve s(u) is w·t·mean(s over [0,u]);
// the mean is integrated with 8 trapezoids (a flat curve returns exactly 1).
import type { CurveValue } from '../model/types.ts';
import { compileLifeCurve, sampleLifeCurve, type LifeCurveSampler } from './billboardLife.ts';

const samplers = new WeakMap<object, LifeCurveSampler>();
export function spinAverage(curve: CurveValue | undefined, u: number): number {
  if (!curve) return 1;
  let s = samplers.get(curve);
  if (!s) { s = compileLifeCurve(curve); samplers.set(curve, s); }
  if (u <= 1e-6) return sampleLifeCurve(s, 0);
  let acc = 0;
  for (let i = 0; i < 8; i++) acc += (sampleLifeCurve(s, (u * i) / 8) + sampleLifeCurve(s, (u * (i + 1)) / 8)) / 2;
  return acc / 8;
}
