// Small readings the renderer modules have in common.
import type { ColorValue, CurveValue, GradientValue, ParameterValue } from '../../../model/types.ts';
import { lifeCurveError } from '../../../render/billboardLife.ts';
import type { ExpandedNode } from '../../expand.ts';
import type { ParticleContext } from '../particleContext.ts';

export const WHITE: Readonly<ColorValue> = { srgb: '#FFFFFF', alpha: 1 };

export const isFlat = (curve: CurveValue) => curve.keys.every(k => k.y === 1);

/** A copy of a life curve; out-of-range or unsupported keys are recorded at `param`. */
export function checkedCurve(c: ParticleContext, n: ExpandedNode, param: string, value: ParameterValue, bounds: { min: number; max: number }): CurveValue {
  const error = lifeCurveError(value as CurveValue, bounds);
  if (error !== undefined) c.report('INVALID_VALUE', `${n.node.type} "${n.node.id}" ${param}: ${error}`, n.node.id, param);
  return structuredClone(value as CurveValue);
}

/** The node's Colour over window, or undefined while it is plain white. */
export function colorOverWindow(c: ParticleContext, n: ExpandedNode): GradientValue | undefined {
  const g = c.param(n, 'colorOverWindow') as GradientValue;
  return g.stops.some(s => s.color.srgb.toUpperCase() !== WHITE.srgb || s.color.alpha !== 1) ? structuredClone(g) : undefined;
}
