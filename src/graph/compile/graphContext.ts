// What every graph compiler (particles, paths, audio) asks of a document: its expanded nodes, who feeds which input,
// parameter values, event timing, and errors that point at a node. One copy, so the three compilers cannot disagree.
// In: the raw document + what this compiler allows to drive a parameter. Out: a GraphContext, or the analysis errors.
// The document is shared and read-only (prepare.ts).
import type { Diagnostic, EffectDocumentV2, ErrorCode, ParameterSpec, ParameterValue, ValidationResult } from '../../model/types.ts';
import { registryKey } from '../../model/controls.ts';
import { scheduleStart, scheduleStarts, windowStarts, TimingError, type TimingContext } from '../eventTiming.ts';
import type { ExpandedConnection, ExpandedGraph, ExpandedNode, ExpandedSource } from '../expand.ts';
import { templateParam } from '../materialSprite.ts';
import { prepareDocument } from '../prepare.ts';
import type { SignalContext } from '../signals.ts';
import { probePathLength, probePathLengths } from '../toPaths.ts';
import { isValueNode, valueNodeReader, type ValueNodeReader } from './valueNodes.ts';

/** Thrown once an error has been recorded: whoever compiles the current node gives up on it and moves to the next. */
export class Fail extends Error {}

export type GraphRules = {
  /** Named in messages: "… is not supported by the <name> yet". */
  name: 'point preview' | 'path preview' | 'audio compiler';
  /** Curve and Gradient nodes may supply curve and gradient parameters. */
  shapeNodes: boolean;
  /** Constant, RandomRange, ScalarMath and PublicParameter nodes may supply numeric parameters. */
  valueNodes: boolean;
  /** A parameter driven by something unsupported stops its node (true), or is recorded and compiling goes on (false). */
  stopOnDriven: boolean;
};

export type GraphContext = {
  input: unknown;
  doc: EffectDocumentV2;
  graph: ExpandedGraph;
  nodes: ReadonlyMap<string, ExpandedNode>;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  /** Records an error at a node (and parameter). */
  report(code: ErrorCode, message: string, nodeId?: string, param?: string): void;
  /** Records an error and throws Fail. */
  fail(code: ErrorCode, message: string, nodeId?: string, param?: string): never;
  /** `graphs[i].nodes[j]` of an authored node. */
  fieldPath(nodeId: string): string | undefined;
  /** Non-empty connections into an input, in edge order. */
  into(nodeId: string, port: string): ExpandedConnection[];
  sourceNode(s: ExpandedSource, consumer: string, port: string): ExpandedNode;
  /** The node on an input that has exactly one connection. */
  only(nodeId: string, port: string): ExpandedNode | undefined;
  /** A parameter's value after controls, connected value/curve nodes, material template and event timing. */
  param(n: ExpandedNode, id: string): ParameterValue;
  num(n: ExpandedNode, id: string): number;
  spec(n: ExpandedNode, id: string): ParameterSpec | undefined;
  /** Rejects connections into parameters this compiler cannot drive; `structural` are the node's real inputs. */
  noDrivenParams(n: ExpandedNode, structural: string[]): void;
  /** Runs `run`, turning what it throws for bad arguments into an error at `nodeId`. */
  guard<T>(nodeId: string, run: () => T): T;
  /** Runs an event-timing question, turning a TimingError into an error at its node. */
  timed<T>(run: (timing: TimingContext) => T): T;
  /** Every start of a Schedule (several when its trigger event happens several times). */
  startsOf(schedule: ExpandedNode): number[];
  /** Every tick a Schedule's window opens: per repeat, after every event that starts it (eventTiming windowStarts). */
  openings: (s: ExpandedNode) => number[];
  values: ValueNodeReader;
};

export function openGraph(input: unknown, rules: GraphRules): ValidationResult<GraphContext> {
  const { registry, analysis, expansion } = prepareDocument(input);
  if (!analysis.ok) return analysis;
  if (!expansion!.ok) return expansion!;
  const doc = analysis.value.document, graph = expansion!.value;
  const errors: Diagnostic[] = [], warnings = [...analysis.warnings, ...expansion!.warnings];
  const paths = new Map<string, string>();
  doc.graphs.forEach((g, gi) => g.nodes.forEach((n, ni) => paths.set(n.id, `graphs[${gi}].nodes[${ni}]`)));

  const report: GraphContext['report'] = (code, message, nodeId, param) => {
    const d: Diagnostic = { code, message, severity: 'error' };
    if (nodeId !== undefined) {
      d.nodeId = nodeId;
      const p = paths.get(nodeId);
      if (p !== undefined) d.fieldPath = param === undefined ? p : `${p}.params.${param}`;
    }
    errors.push(d);
  };
  const fail = (code: ErrorCode, message: string, nodeId?: string, param?: string): never => {
    report(code, message, nodeId, param);
    throw new Fail(message);
  };

  const nodes = new Map<string, ExpandedNode>(graph.nodes.map(n => [n.node.id, n]));
  const stored = new Map<string, ParameterValue>(graph.parameters.map(p => [`${p.nodeId}\u0000${p.parameter}`, p.value]));
  // Indexed by target: every parameter read looks here, and a big effect has over 500 connections.
  const incoming = new Map<string, ExpandedConnection[]>();
  for (const c of graph.connections) {
    const list = incoming.get(c.target.nodeId);
    if (list) list.push(c); else incoming.set(c.target.nodeId, [c]);
  }
  const into = (nodeId: string, port: string): ExpandedConnection[] =>
    incoming.get(nodeId)?.filter(c => c.target.port === port && c.source.kind !== 'empty') ?? [];
  const sourceNode = (s: ExpandedSource, consumer: string, port: string): ExpandedNode => {
    if (s.kind !== 'node') return fail('INVALID_VALUE', `Input "${port}" of "${consumer}" receives a literal group default; only node connections are supported here.`, consumer);
    const n = nodes.get(s.nodeId);
    if (!n) return fail('MISSING_REFERENCE', `Source node "${s.nodeId}" of "${consumer}.${port}" is not in the expanded graph.`, consumer);
    return n;
  };
  const only = (nodeId: string, port: string): ExpandedNode | undefined => {
    const c = into(nodeId, port);
    return c.length === 1 ? sourceNode(c[0].source, nodeId, port) : undefined;
  };

  const specOf = (n: ExpandedNode, id: string) => registry.get(registryKey(n.node.type, n.node.definitionVersion))?.parameters.find(p => p.id === id);
  const authored = (n: ExpandedNode, id: string): ParameterValue => {
    const src = rules.valueNodes ? values.source(n.node.id, id) : undefined;
    if (src) { const v = values.valueOf(src); return specOf(n, id)?.type === 'integer' ? Math.round(v) : v; }
    const v = stored.get(`${n.node.id}\u0000${id}`);
    if (v !== undefined) return v;
    const spec = specOf(n, id);
    return spec ? spec.default : fail('MISSING_REFERENCE', `Parameter "${id}" of "${n.node.id}" is not registered.`, n.node.id, id);
  };
  /** 09: a material template fixes some Material fields. */
  const untimed = (n: ExpandedNode, id: string): ParameterValue => {
    const v = authored(n, id);
    return n.node.type === 'Material' && id !== 'template' ? templateParam(authored(n, 'template'), id, v) : v;
  };
  /** 05: a connected, enabled Curve/Gradient node supplies the parameter (disabled = the literal). */
  const shapeNode = (n: ExpandedNode, id: string): ParameterValue | undefined => {
    const c = into(n.node.id, id).find(e => e.source.kind === 'node');
    const src = c && c.source.kind === 'node' ? nodes.get(c.source.nodeId) : undefined;
    if (!src?.effectiveEnabled) return undefined;
    return src.node.type === 'Curve' ? untimed(src, 'curve') : src.node.type === 'Gradient' ? untimed(src, 'gradient') : undefined;
  };
  const param = (n: ExpandedNode, id: string): ParameterValue => {
    const shaped = rules.shapeNodes ? shapeNode(n, id) : undefined;
    if (shaped !== undefined) return shaped;
    // A triggered Schedule starts relative to its trigger event.
    if (n.node.type === 'Schedule' && id === 'startTicks' && into(n.node.id, 'trigger').length) return timed(t => scheduleStart(t, n.node.id));
    return untimed(n, id);
  };
  const num = (n: ExpandedNode, id: string) => param(n, id) as number;
  const values = valueNodeReader({ doc, graph, nodes, incoming, param, fail });

  const timing: TimingContext = {
    type: id => nodes.get(id)?.node.type,
    raw: (id, p) => { const n = nodes.get(id); return n ? untimed(n, p) as number : fail('MISSING_REFERENCE', `Node "${id}" is not in the expanded graph.`, id); },
    source: (nodeId, port) => { const c = into(nodeId, port)[0]; return c && c.source.kind === 'node' ? { nodeId: c.source.nodeId, port: c.source.port } : undefined; },
    pathLength: (nodeId, port, tick) => probePathLength(input, nodeId, port, tick),
    pathLengths: (nodeId, port, tick) => probePathLengths(input, nodeId, port, tick),
    mode: id => { const n = nodes.get(id); return n ? String(untimed(n, 'mode')) : ''; },
  };
  const timed = <T>(run: (timing: TimingContext) => T): T => {
    try { return run(timing); } catch (e) {
      if (e instanceof TimingError) return fail('INVALID_VALUE', e.message, e.nodeId);
      throw e;
    }
  };

  const noDrivenParams = (n: ExpandedNode, structural: string[]) => {
    const before = errors.length;
    for (const c of incoming.get(n.node.id) ?? []) {
      if (structural.includes(c.target.port) || c.source.kind === 'empty') continue;
      if (n.node.type === 'Schedule' && c.target.port === 'trigger') continue; // Resolved by param().
      const type = c.source.kind === 'node' ? nodes.get(c.source.nodeId)?.node.type ?? '' : '';
      if (rules.shapeNodes && (type === 'Curve' || type === 'Gradient')) continue;
      if (rules.valueNodes && isValueNode(type)) continue;
      report('DOMAIN_MISMATCH', `Input "${c.target.port}" of "${n.node.id}" is driven by a connection; connected/animated parameters are not supported by the ${rules.name} yet. Disconnect it and set a literal.`, n.node.id, c.target.port);
    }
    if (rules.stopOnDriven && errors.length !== before) throw new Fail('driven parameter');
  };

  for (const d of graph.controlDrivers) {
    report('INVALID_VALUE', `Exposed control "${d.controlId}" of Group "${d.groupNodeId}" is driven by a connection; control expressions are not supported by the ${rules.name} yet.`, d.groupNodeId);
  }
  return {
    ok: true, warnings,
    value: {
      input, doc, graph, nodes, errors, warnings, report, fail, fieldPath: id => paths.get(id), into, sourceNode, only, param, num, spec: specOf, noDrivenParams, timed, values,
      guard: (nodeId, run) => {
        try { return run(); } catch (e) {
          if (e instanceof RangeError || e instanceof TypeError) return fail('INVALID_VALUE', e.message, nodeId);
          throw e;
        }
      },
      startsOf: s => (into(s.node.id, 'trigger').length ? timed(t => scheduleStarts(t, s.node.id)) : [num(s, 'startTicks')]),
      openings: s => (into(s.node.id, 'trigger').length || param(s, 'mode') === 'repeat' ? timed(t => windowStarts(t, s.node.id)) : [num(s, 'startTicks')]),
    },
  };
}

/** The visual compilers do not render sound: a connected EffectOutput.audio is an error unless the caller handles it. */
export function rejectAudio(g: GraphContext, name: GraphRules['name']): void {
  const output = g.graph.rootOutputNodeId;
  if (g.into(output, 'audio').length) g.report('INVALID_VALUE', `EffectOutput.audio is connected, but audio output is not supported by the ${name} yet.`, output);
}

/** Effect-time signal view of the graph (signals.ts); `constant` reads a once-per-cast value node. */
export function signalView(g: GraphContext, constant: SignalContext['constant']): SignalContext {
  return {
    node: id => { const n = g.nodes.get(id); return n ? { id, type: n.node.type, enabled: n.effectiveEnabled } : undefined; },
    param: (id, p) => g.param(g.nodes.get(id)!, p),
    source: (nodeId, port) => { const c = g.into(nodeId, port)[0]; return c && c.source.kind === 'node' ? { nodeId: c.source.nodeId, port: c.source.port } : undefined; },
    window: (nodeId, tick) => {
      const c = g.into(nodeId, 'window')[0], s = c && c.source.kind === 'node' ? g.nodes.get(c.source.nodeId) : undefined;
      if (s?.node.type !== 'Schedule') return undefined;
      const starts = g.openings(s);
      return { startTicks: starts.filter(t => t <= tick).at(-1) ?? starts[0], durationTicks: g.num(s, 'durationTicks') };
    },
    constant,
  };
}
