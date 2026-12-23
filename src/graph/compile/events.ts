// Where a trigger or window input's timing comes from: Schedules, through any EventDelay and MergeEvents on the way.
import type { ExpandedConnection, ExpandedNode } from '../expand.ts';
import type { ParticleContext } from './particleContext.ts';

/** Deepest EventDelay/MergeEvents nesting. */
const MAX_ROUTE_DEPTH = 16;

/** An event producer reaching an input: `consumer` is the node it is directly connected to, `delay` the ticks added on the way. */
export type RoutedEvent = { node: ExpandedNode; port: string; delay: number; consumer: string };

export function triggersOf(c: ParticleContext, nodeId: string): RoutedEvent[] {
  return c.into(nodeId, 'trigger').flatMap(e => route(c, e, nodeId, 'trigger', 0, 0));
}

function route(c: ParticleContext, e: ExpandedConnection, consumer: string, port: string, delay: number, depth: number): RoutedEvent[] {
  const node = c.sourceNode(e.source, consumer, port), { id, type } = node.node;
  if (type !== 'EventDelay' && type !== 'MergeEvents') return [{ node, port: e.source.kind === 'node' ? e.source.port : '', delay, consumer }];
  if (depth > MAX_ROUTE_DEPTH) return c.fail('GRAPH_CYCLE', `Event routing into "${consumer}" is nested deeper than 16 levels.`, id);
  if (type === 'MergeEvents' && !node.effectiveEnabled) return [];
  c.noDrivenParams(node, ['events']);
  const own = type === 'EventDelay' && node.effectiveEnabled ? c.num(node, 'delayTicks') : 0;
  return c.into(id, 'events').flatMap(u => route(c, u, id, 'events', delay + own, depth + 1));
}

/** undefined when the Schedule is disabled: it emits no events and opens no window. */
export function enabledSchedule(c: ParticleContext, s: ExpandedNode, consumer: string, port: string): ExpandedNode | undefined {
  if (s.node.type !== 'Schedule') return c.fail('UNKNOWN_NODE', `Emitter "${consumer}" ${port} source "${s.node.id}" (${s.node.type}) is not supported; use a Schedule.`, consumer);
  c.noDrivenParams(s, []);
  return s.effectiveEnabled ? s : undefined;
}

/** The Schedule on an input that must have one; undefined when it is disabled. */
export function requiredWindow(c: ParticleContext, n: ExpandedNode): ExpandedNode | undefined {
  const id = n.node.id, s = c.into(id, 'window');
  if (s.length !== 1) return c.fail('MISSING_REFERENCE', `${n.node.type} "${id}" needs a Schedule window.`, id);
  return enabledSchedule(c, c.sourceNode(s[0].source, id, 'window'), id, 'window');
}
