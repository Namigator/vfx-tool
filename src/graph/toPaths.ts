// Graph-to-path compiler (WP03-PATH-ADAPTER.md): document + tick → the ribbon layers showing then, with world-space
// geometry (pathPlan.ts). Pure: no DOM, React or Three, and the input is never changed.
//
// It draws the RibbonRenderer and RingRenderer sinks of the root EffectOutput; compileParticlePreview draws the rest. Paths
// come from compile/pathNodes.ts, layers from compile/sinks/ribbon.ts, lookups from compile/graphContext.ts.
// What cannot be compiled is an error at its node, and errors never depend on the tick.
import type { ValidationResult } from '../model/types.ts';
import type { PathData } from '../runtime/paths.ts';
import { transformPoint } from '../runtime/rotate.ts';
import { Fail, openGraph, rejectAudio } from './compile/graphContext.ts';
import { pathContext, type PathContext } from './compile/pathContext.ts';
import { pathOutputs } from './compile/pathNodes.ts';
import { compileRibbon } from './compile/sinks/ribbon.ts';
import { TimingError } from './eventTiming.ts';
import { docAtTick } from './keyframes.ts';
import { PARTICLE_SINKS } from './particlePlan.ts';
import type { PathPreviewLayer, PathPreviewOptions, PathPreviewPlan } from './pathPlan.ts';
export * from './pathPlan.ts';

let lengthProbeDepth = 0;
/**
 * World-space arc length of the first path of `nodeId.port` at `tick` (PathFollower speed mode). Throws
 * TimingError when the path cannot be evaluated or depends on its own follower (probe nesting > 4).
 */
export function probePathLength(input: unknown, nodeId: string, port: string, tick: number): number {
  return probePathLengths(input, nodeId, port, tick)[0] ?? 0;
}

/** World-space arc length of every path of `nodeId.port` at `tick`, in path order (see probePathLength). */
export function probePathLengths(input: unknown, nodeId: string, port: string, tick: number): number[] {
  if (lengthProbeDepth > 4) throw new TimingError(`Path "${nodeId}" depends on its own follower's timing.`, nodeId);
  lengthProbeDepth++;
  try {
    const r = compilePathPreview(input, tick, { audioHandled: true, probe: { nodeId, port } });
    if (!r.ok) throw new TimingError(r.errors[0]?.message ?? `Path "${nodeId}" could not be evaluated.`, r.errors[0]?.nodeId ?? nodeId);
    return (r.value.probe ?? []).map(path => {
      const pts = path.points;
      let len = 0;
      for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
      return len;
    });
  } finally { lengthProbeDepth--; }
}

export function compilePathPreview(input: unknown, effectTick: number, options: PathPreviewOptions = {}): ValidationResult<PathPreviewPlan> {
  if (typeof effectTick !== 'number' || !Number.isInteger(effectTick) || effectTick < 0) {
    return { ok: false, errors: [{ code: 'INVALID_VALUE', severity: 'error', message: `effectTick must be a nonnegative integer; got ${String(effectTick)}.` }] };
  }
  // Keyframed knobs: paths are compiled per tick, so they read every keyed knob's value at this tick.
  const opened = openGraph(docAtTick(input, effectTick), { name: 'path preview', shapeNodes: true, valueNodes: false, stopOnDriven: true });
  if (!opened.ok) return opened;
  if (options.audioHandled !== true) rejectAudio(opened.value, 'path preview');
  const c = pathContext(opened.value, effectTick, input), plan: PathPreviewPlan = { durationTicks: c.doc.durationTicks, effectTick, layers: [] };
  if (options.probe) plan.probe = probeOutput(c, options.probe);
  else plan.layers = compileRibbons(c);
  return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, value: plan, warnings: c.warnings };
}

/** Every ribbon and ring connected to EffectOutput.visual, once, in connection order. */
function compileRibbons(c: PathContext): PathPreviewLayer[] {
  const layers: PathPreviewLayer[] = [], done = new Set<string>(), outputId = c.graph.rootOutputNodeId;
  for (const [visualOrder, e] of c.into(outputId, 'visual').entries()) {
    try {
      const n = c.sourceNode(e.source, outputId, 'visual'), { id, type } = n.node;
      if ((PARTICLE_SINKS as readonly string[]).includes(type) || done.has(id) || !n.effectiveEnabled) continue;
      if (type !== 'RibbonRenderer' && type !== 'RingRenderer') c.fail('UNKNOWN_NODE', `Visual source "${id}" (${type}) is not supported by the path preview.`, id);
      done.add(id);
      layers.push(compileRibbon(c, n, visualOrder));
    } catch (e) { if (!(e instanceof Fail)) throw e; }
  }
  return layers;
}

/** One node output in world space (followers, path-shaped emitters and labels read paths this way). */
function probeOutput(c: PathContext, { nodeId, port }: { nodeId: string; port: string }): PathData[] {
  try {
    const n = c.nodes.get(nodeId) ?? c.fail('MISSING_REFERENCE', `Probe node "${nodeId}" is not in the expanded graph.`, nodeId);
    const paths = pathOutputs(c, n).get(port) ?? c.fail('UNKNOWN_NODE', `Output "${port}" of "${nodeId}" is not a path output.`, nodeId);
    return paths.map(p => ({ id: p.id, points: p.points.map(q => transformPoint(c.doc.rootTransform, q)), widthScale: p.widthScale, opacityScale: p.opacityScale }));
  } catch (e) {
    if (!(e instanceof Fail)) throw e;
    return [];
  }
}
