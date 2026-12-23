// The path compiler's working state at one tick, and the two readings its modules share: anchors and time-driven numbers.
import type { CurveValue, Vec3 } from '../../model/types.ts';
import { TICKS_PER_SECOND } from '../../model/types.ts';
import type { PathData } from '../../runtime/paths.ts';
import { anchorResolver } from '../anchorResolve.ts';
import { EFFECT_TIME_NODES } from '../effectTime.ts';
import type { ExpandedNode } from '../expand.ts';
import { evalSignal, isTimeVarying, SignalError, type SignalContext } from '../signals.ts';
import { signalView, type GraphContext } from './graphContext.ts';

/** Output port → paths. */
export type NodeOutputs = Map<string, PathData[]>;

export type PathContext = GraphContext & {
  effectTick: number;
  /** effectTick in seconds: the clock of every time-driven value. */
  seconds: number;
  signals: SignalContext;
  staticAnchor(n: ExpandedNode): Vec3 | undefined;
  /** Each node is evaluated once per compile, however many ribbons share it. */
  outputs: Map<string, NodeOutputs>;
  /** Nodes that already recorded their error; a second consumer gives up silently. */
  failed: Set<string>;
  /** Work done so far, against MAX_PREVIEW_PATHS and MAX_PREVIEW_POINTS (`emitted`: the world-space copies ribbons draw). */
  spent: { paths: number; points: number; emitted: number };
};

export function pathContext(g: GraphContext, effectTick: number): PathContext {
  return {
    ...g, effectTick, seconds: effectTick / TICKS_PER_SECOND, outputs: new Map(), failed: new Set(), spent: { paths: 0, points: 0, emitted: 0 },
    staticAnchor: anchorResolver({ ...g, anchors: g.doc.anchors }),
    signals: signalView(g, nodeId => {
      const n = g.nodes.get(nodeId);
      if (n?.node.type === 'Constant') return g.num(n, 'value');
      throw new SignalError(`${n?.node.type ?? 'Node'} "${nodeId}" cannot feed a time signal in the path preview; use Constant or a literal.`, nodeId);
    }),
  };
}

export function anchorInto(c: PathContext, n: ExpandedNode, port: string): Vec3 {
  const id = n.node.id, a = c.only(id, port);
  if (!a || (a.node.type !== 'Anchor' && a.node.type !== 'OffsetAnchor') || (a.node.type === 'Anchor' && !a.effectiveEnabled)) {
    return c.fail('MISSING_REFERENCE', `Required input "${port}" of "${id}" needs an enabled Anchor or OffsetAnchor (a disabled Anchor acts absent).`, id);
  }
  return c.staticAnchor(a) ?? c.fail('MISSING_REFERENCE', `Anchor chain into "${id}.${port}" does not resolve to an existing document anchor.`, a.node.id);
}

/**
 * A parameter that may move over effect time (RevealPath.fraction, RingPath.radiusScale, Material.opacity): its literal, or
 * the time signal driving it at this tick (a disabled driver falls back to the literal).
 */
export function timeDriven(c: PathContext, n: ExpandedNode, param: string): number {
  const id = n.node.id, links = c.into(id, param);
  if (links.length === 0) return c.num(n, param);
  if (links.length > 1) return c.fail('MULTIPLE_DRIVERS', `Input "${param}" of "${id}" has ${links.length} drivers; connect one.`, id, param);
  const s = links[0].source, d = c.sourceNode(s, id, param);
  if (s.kind !== 'node' || (!EFFECT_TIME_NODES.has(d.node.type) && !isTimeVarying(c.signals, d.node.id))) {
    return c.fail('DOMAIN_MISMATCH', `Input "${param}" of "${id}" is driven by "${d.node.id}" (${d.node.type}); the path preview accepts time signals (EffectTimeCurve, Oscillator, Time, ScalarMath on them).`, id, param);
  }
  if (!d.effectiveEnabled) return c.num(n, param);
  const isCurve = d.node.type === 'EffectTimeCurve';
  if (isCurve && (c.param(d, 'curve') as CurveValue)?.domain !== 'effectSeconds') return c.fail('DOMAIN_MISMATCH', `EffectTimeCurve "${d.node.id}" curve must use domain "effectSeconds".`, d.node.id, 'curve');
  try {
    const v = evalSignal(c.signals, d.node.id, s.port, c.seconds), spec = c.spec(n, param);
    if (isCurve && (v < 0 || v > 1)) return c.fail('INVALID_VALUE', `EffectTimeCurve "${d.node.id}" value ${v} is outside 0..1.`, d.node.id, 'curve');
    return Math.min(spec?.max ?? Infinity, Math.max(spec?.min ?? -Infinity, v));
  } catch (e) {
    if (e instanceof SignalError) return c.fail('INVALID_VALUE', e.message, e.nodeId, e.parameter);
    throw e;
  }
}
