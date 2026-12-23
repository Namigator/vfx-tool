// Value nodes (Constant, RandomRange, ScalarMath, PublicParameter) evaluated once per cast when they feed a numeric
// parameter. In: a compiler's lookups; out: which value node feeds a port, and the number it gives.
import type { EffectDocumentV2, ErrorCode, ParameterValue } from '../../model/types.ts';
import { sampleUnit } from '../../runtime/random.ts';
import type { ExpandedConnection, ExpandedGraph, ExpandedNode } from '../expand.ts';
import { scalarMath, SignalError } from '../signals.ts';

const VALUE_NODES = new Set(['RandomRange', 'Constant', 'ScalarMath', 'PublicParameter']);
export const isValueNode = (type: string) => VALUE_NODES.has(type);

/** Longest chain of ScalarMath nodes feeding one parameter. */
const MAX_VALUE_CHAIN = 32;

export type ValueNodeReader = {
  /** The enabled value node feeding a port, if any. */
  source(nodeId: string, port: string): ExpandedNode | undefined;
  valueOf(n: ExpandedNode): number;
};

type Lookups = {
  doc: EffectDocumentV2; graph: ExpandedGraph; nodes: ReadonlyMap<string, ExpandedNode>;
  /** Connections by the node they end at. */
  incoming: ReadonlyMap<string, ExpandedConnection[]>;
  param(n: ExpandedNode, id: string): ParameterValue;
  fail(code: ErrorCode, message: string, nodeId?: string, param?: string): never;
};

export function valueNodeReader({ doc, graph, nodes, incoming, param, fail }: Lookups): ValueNodeReader {
  const source = (nodeId: string, port: string): ExpandedNode | undefined => {
    const c = incoming.get(nodeId)?.find(e => e.target.port === port && e.source.kind === 'node');
    const src = c && c.source.kind === 'node' ? nodes.get(c.source.nodeId) : undefined;
    return src && VALUE_NODES.has(src.node.type) && src.effectiveEnabled ? src : undefined;
  };
  /** 06 precedence: the enclosing Group instance's value for this control wins over the control's own stored value. */
  const controlValue = (n: ExpandedNode): number => {
    const id = param(n, 'controlId') as string, owner = n.groupPath.at(-1);
    const viaGroup = owner !== undefined ? graph.groupControls.find(p => p.nodeId === owner && p.parameter === id)?.value : undefined;
    if (typeof viaGroup === 'number') return viaGroup;
    const c = doc.controls.find(k => k.id === id);
    return typeof c?.value === 'number' ? c.value : fail('MISSING_REFERENCE', `PublicParameter "${n.node.id}" reads no numeric control.`, n.node.id, 'controlId');
  };
  const randomValue = (n: ExpandedNode): number => {
    const lo = param(n, 'min') as number, hi = param(n, 'max') as number;
    const u = sampleUnit({ documentSeed: doc.seed, randomStreamId: n.node.randomStreamId, eventRandomKey: 'value', entityOrdinal: 0, propertyKey: 'value', sampleOrdinal: 0 });
    return Math.min(lo, hi) + u * Math.abs(hi - lo);
  };
  const valueOf = (n: ExpandedNode, depth: number): number => {
    if (depth > MAX_VALUE_CHAIN) return fail('INVALID_VALUE', `Value chain through "${n.node.id}" is too deep.`, n.node.id);
    if (n.node.type === 'Constant') return param(n, 'value') as number;
    if (n.node.type === 'PublicParameter') return controlValue(n);
    if (n.node.type === 'RandomRange') return randomValue(n);
    const operand = (id: string) => { const s = source(n.node.id, id); return s ? valueOf(s, depth + 1) : param(n, id) as number; };
    try { return scalarMath(param(n, 'operation') as string, operand('a'), operand('b'), n.node.id); } catch (e) {
      if (e instanceof SignalError) return fail('INVALID_VALUE', e.message, e.nodeId, e.parameter);
      throw e;
    }
  };
  return { source, valueOf: n => valueOf(n, 0) };
}
