// A Schedule's window as stretches of the effect: one, or one per opening when it repeats or is started again and again.
import { spanned, type Spanned } from '../../runtime/spans.ts';
import type { ExpandedNode } from '../expand.ts';
import type { GraphContext } from './graphContext.ts';

/** undefined when it never opens before the effect ends. */
export function windowOf(c: GraphContext, schedule: ExpandedNode): Spanned | undefined {
  const length = c.num(schedule, 'durationTicks'), end = c.doc.durationTicks;
  return spanned(c.openings(schedule).filter(t => t < end).map(t => ({ startTick: t, endTick: Math.min(end, t + length) })));
}
