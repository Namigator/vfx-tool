// Walks a renderer's `particles` input back to its Emitter, and reads the over-life settings along the way.
import type { CurveValue, ParameterValue } from '../../model/types.ts';
import type { ExpandedNode } from '../expand.ts';
import type { Chain, ParticleContext } from './particleContext.ts';

const FORCE_TYPES = ['Gravity', 'Drag', 'NoiseForce', 'Attract', 'Vortex', 'PathFlow', 'GroundCollision'];

/** undefined: nothing is connected or the Emitter is disabled, so there is nothing to draw. */
export function chainInto(c: ParticleContext, rendererId: string): Chain | undefined {
  const sources = c.into(rendererId, 'particles');
  if (sources.length === 0) return undefined;
  if (sources.length > 1) return c.fail('MULTIPLE_DRIVERS', `BillboardRenderer "${rendererId}" resolves to ${sources.length} particle sources; connect one.`, rendererId);
  return chainFrom(c, c.sourceNode(sources[0].source, rendererId, 'particles'), rendererId);
}

/** Starts at a modifier or at the Emitter itself. */
export function chainFrom(c: ParticleContext, start: ExpandedNode, owner: string): Chain | undefined {
  const enabledInitials: ExpandedNode[] = [], forces: ExpandedNode[] = [];
  let terminalId: string | undefined, overLife: ExpandedNode | undefined, cur = start;
  for (let guard = 0; guard <= c.nodes.size; guard++) {
    const { id, type } = cur.node;
    if (type === 'Emitter') {
      if (!cur.effectiveEnabled) return undefined;
      return { emitter: cur, initial: enabledInitials[0], enabledInitials, forces: forces.reverse(), terminalId: terminalId ?? id, ...(overLife ? { overLife } : {}) };
    }
    if (type !== 'OverLife' && type !== 'InitialProperties' && !FORCE_TYPES.includes(type)) {
      return c.fail('UNKNOWN_NODE', `Node "${id}" (${type}) is not supported in a particle chain by the point preview.`, id);
    }
    if (cur.effectiveEnabled) {
      if (type === 'OverLife') overLife ??= cur;
      else { terminalId ??= id; (type === 'InitialProperties' ? enabledInitials : forces).push(cur); }
    }
    const up = c.into(id, 'particles');
    if (up.length === 0) return undefined;
    if (up.length > 1) return c.fail('MULTIPLE_DRIVERS', `${type} "${id}" resolves to ${up.length} particle sources.`, id);
    cur = c.sourceNode(up[0].source, id, 'particles');
  }
  return c.fail('GRAPH_CYCLE', `Particle chain of "${owner}" does not terminate at an Emitter.`, owner);
}

/** A renderer's over-life setting, or the chain's OverLife one when the renderer leaves it at its default. */
export function lifeSetting(c: ParticleContext, renderer: ExpandedNode, chain: Chain, id: 'sizeOverLife' | 'opacityOverLife' | 'colorOverLife'): ParameterValue {
  const untouched = !Object.hasOwn(renderer.node.params, id) && c.into(renderer.node.id, id).length === 0;
  return chain.overLife && untouched ? c.param(chain.overLife, id) : c.param(renderer, id);
}

/** OverLife's spin-speed curve, only when it is not flat 1. */
export function spinOverLife(c: ParticleContext, chain: Chain): { spinOverLife?: CurveValue } {
  if (!chain.overLife) return {};
  const curve = c.param(chain.overLife, 'spinOverLife') as CurveValue;
  return curve.keys.every(k => k.y === 1) ? {} : { spinOverLife: structuredClone(curve) };
}
