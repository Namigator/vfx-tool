// Path nodes → the paths they output at one tick, in effect-local space (the root transform is applied to finished ribbons).
//
// Path IDs name the pattern, not the node: a generator's paths are "p<index>", modifiers keep them, branches add
// "/b<ordinal>", merged inputs prefix "m<input>-". Node IDs never enter an ID or a random key, so a renamed or copied node
// draws the same pattern and only randomStreamId changes it.
import type { Quaternion, Vec3 } from '../../model/types.ts';
import type { ParticleState } from '../../runtime/particles.ts';
import { branchPaths, type BranchCountMode } from '../../runtime/branches.ts';
import { ofTrack } from '../../runtime/movingPoint.ts';
import { aimOffset, bezierPath, helixPath, jaggedPath, joinPaths, linePath, revealPath, transformPath, type HelixTaper, type PathData } from '../../runtime/paths.ts';
import { splitPaths, type SplitMode } from '../../runtime/pathSplit.ts';
import { radialPaths, type RadialMode } from '../../runtime/radial.ts';
import { fnv1a32Utf8 } from '../../runtime/random.ts';
import { ringPath } from '../../runtime/ring.ts';
import { inverseTransformPoint } from '../../runtime/rotate.ts';
import { spanAt, spansOf } from '../../runtime/spans.ts';
import type { ExpandedNode } from '../expand.ts';
import { MAX_PREVIEW_PATHS, MAX_PREVIEW_POINTS } from '../pathPlan.ts';
import { Fail } from './graphContext.ts';
import { particlesAt, particleSystemOf } from './particleProbe.ts';
import { anchorInto, timeDriven, windowInto, type NodeOutputs, type PathContext } from './pathContext.ts';

/** Makes paths; a disabled one makes none. */
type Generator = (c: PathContext, n: ExpandedNode) => PathData[];
/** Changes the paths of its `paths` input into `out` (and `side`); a disabled one passes them through `out`. */
type Modifier = { out: string; side?: string; run(c: PathContext, n: ExpandedNode, input: PathData[]): { main: PathData[]; side?: PathData[] } };

export function pathsInto(c: PathContext, consumerId: string, port: string): PathData[] {
  const links = c.into(consumerId, port);
  if (links.length === 0) return [];
  if (links.length > 1) return c.fail('MULTIPLE_DRIVERS', `Input "${port}" of "${consumerId}" resolves to ${links.length} path sources; connect one.`, consumerId);
  const s = links[0].source, src = c.sourceNode(s, consumerId, port), out = s.kind === 'node' ? s.port : '';
  return pathOutputs(c, src).get(out) ?? c.fail('UNKNOWN_NODE', `Output "${out}" of "${src.node.id}" is not a path output.`, src.node.id);
}

export function pathOutputs(c: PathContext, n: ExpandedNode): NodeOutputs {
  const id = n.node.id, known = c.outputs.get(id);
  if (known) return known;
  if (c.failed.has(id)) throw new Fail('already reported');
  try {
    const out = evaluate(c, n);
    c.outputs.set(id, out);
    return out;
  } catch (e) {
    if (e instanceof Fail) c.failed.add(id);
    throw e;
  }
}

function evaluate(c: PathContext, n: ExpandedNode): NodeOutputs {
  const { id, type } = n.node, on = n.effectiveEnabled, generate = GENERATORS[type], modify = MODIFIERS[type];
  const out: NodeOutputs = new Map();
  if (generate) out.set('paths', on ? generate(c, n) : []);
  else if (modify) {
    const input = pathsInto(c, id, 'paths'), r = on ? modify.run(c, n, input) : { main: input };
    out.set(modify.out, r.main);
    if (modify.side) out.set(modify.side, r.side ?? []);
  } else return c.fail('UNKNOWN_NODE', `Node "${id}" (${type}) is not supported in a path chain by the path preview.`, id);
  if (on) for (const paths of out.values()) spend(c, id, paths); // Passed-through sets were counted upstream.
  return out;
}

function spend(c: PathContext, id: string, paths: PathData[]): void {
  c.spent.paths += paths.length;
  for (const p of paths) c.spent.points += p.points.length;
  if (c.spent.paths > MAX_PREVIEW_PATHS) c.fail('BUDGET_EXCEEDED', `Path preview would evaluate ${c.spent.paths} paths; the limit is ${MAX_PREVIEW_PATHS}. Reduce branch counts.`, id);
  if (c.spent.points > MAX_PREVIEW_POINTS) c.fail('BUDGET_EXCEEDED', `Path preview would evaluate ${c.spent.points} path points; the limit is ${MAX_PREVIEW_POINTS}. Reduce samples or branch counts.`, id);
}

const seedOf = (c: PathContext, n: ExpandedNode) => ({ documentSeed: c.doc.seed, randomStreamId: n.node.randomStreamId });

const GENERATORS: Partial<Record<string, Generator>> = {
  LinePath(c, n) {
    c.noDrivenParams(n, ['start', 'end']);
    return betweenAnchors(c, n, (id, start, end) => linePath(id, start, end, c.num(n, 'samples')));
  },
  BezierPath(c, n) {
    c.noDrivenParams(n, ['start', 'end']);
    const turn = c.param(n, 'turnWithTarget') === true;
    return betweenAnchors(c, n, (id, start, end) => {
      const reach = Math.hypot(end[0] - start[0], end[2] - start[2]);
      const control = (from: Vec3, handle: string): Vec3 => {
        let h = c.param(n, handle) as Vec3;
        // Handles longer than the shot would fold the curve back on itself.
        if (turn) h = aimOffset([Math.sign(h[0]) * Math.min(Math.abs(h[0]), reach), h[1], h[2]], start, end, false);
        return [from[0] + h[0], from[1] + h[1], from[2] + h[2]];
      };
      return bezierPath(id, start, control(start, 'startHandle'), control(end, 'endHandle'), end, c.num(n, 'samples'));
    });
  },
  HelixPath(c, n) {
    c.noDrivenParams(n, ['start', 'end']);
    const options = { radius: c.num(n, 'radius'), turns: c.num(n, 'turns'), phase: c.num(n, 'phase') + c.num(n, 'spin') * c.seconds, taper: c.param(n, 'taper') as HelixTaper, samples: c.num(n, 'samples') };
    return betweenAnchors(c, n, (id, start, end) => helixPath(id, start, end, options));
  },
  MergePaths(c, n) {
    const id = n.node.id, inputs = c.into(id, 'paths').map((link, i) => ({ link, i }));
    if (c.param(n, 'reverse') === true) inputs.reverse();
    const merged = inputs.flatMap(({ link, i }) => {
      const src = c.sourceNode(link.source, id, 'paths');
      const set = pathOutputs(c, src).get(link.source.kind === 'node' ? link.source.port : '') ?? c.fail('UNKNOWN_NODE', `Output of "${src.node.id}" feeding MergePaths "${id}" is not a path output.`, src.node.id);
      return set.map(p => ({ ...p, id: `m${i}-${p.id}` }));
    });
    return c.param(n, 'mode') === 'join' ? joinPaths(merged) : merged;
  },
  ParticlePaths(c, n) {
    const id = n.node.id;
    c.noDrivenParams(n, ['particles', 'anchor']);
    const links = c.into(id, 'particles'), source = links.length === 1 && links[0].source.kind === 'node' ? links[0].source.nodeId : c.fail('MISSING_REFERENCE', `ParticlePaths "${id}" needs exactly one particle source.`, id);
    const anchors = anchorInto(c, n, 'anchor');
    const particles = liveParticles(c, id, source).map(p => ({ p, order: fnv1a32Utf8(`${n.node.randomStreamId}:${p.id}`) }))
      .sort((a, b) => a.order - b.order || (a.p.id < b.p.id ? -1 : 1)).slice(0, c.num(n, 'maxCount'));
    const toAnchor = c.param(n, 'direction') === 'particleToAnchor', samples = c.num(n, 'samples');
    return particles.map(({ p }) => c.guard(id, () => {
      const at = inverseTransformPoint(c.doc.rootTransform, p.position), anchor = ofTrack(anchors, p.track ?? 0);
      return toAnchor ? linePath(p.id, at, anchor, samples) : linePath(p.id, anchor, at, samples);
    }));
  },
  RadialPath(c, n) {
    const id = n.node.id;
    c.noDrivenParams(n, ['center', 'window']);
    // The rays exist while the window is open, and every opening throws a new star.
    const window = windowInto(c, n), open = window && spanAt(window, c.effectTick), again = open ? spansOf(window).indexOf(open) : 0;
    if (!open && c.into(id, 'window').length) return [];
    return aroundAnchor(c, n, (center, k) => radialPaths(center, {
      documentSeed: c.doc.seed, randomStreamId: n.node.randomStreamId, ...(again || k ? { event: `star@${again}@t${k}` } : {}), mode: c.param(n, 'mode') as RadialMode, count: c.num(n, 'count'), lengthMin: c.num(n, 'lengthMin'), lengthMax: c.num(n, 'lengthMax'),
      coneAngle: c.num(n, 'coneAngle'), orientation: c.param(n, 'orientation') as Quaternion,
    }));
  },
  RingPath(c, n) {
    c.noDrivenParams(n, ['center', 'radiusScale']);
    const radiusScale = timeDriven(c, n, 'radiusScale');
    return aroundAnchor(c, n, center => [ringPath(center, { radius: c.num(n, 'radius'), minRadius: c.num(n, 'minRadius'), radiusScale, samples: c.num(n, 'samples'), orientation: c.param(n, 'orientation') as Quaternion })]);
  },
};

/** One path from `start` to `end`, or one per path when a PathFollower carries either. */
function betweenAnchors(c: PathContext, n: ExpandedNode, make: (id: string, start: Vec3, end: Vec3) => PathData): PathData[] {
  const starts = anchorInto(c, n, 'start'), ends = anchorInto(c, n, 'end');
  return c.guard(n.node.id, () => Array.from({ length: Math.max(starts.length, ends.length) }, (_, k) => make(`p${k}`, ofTrack(starts, k), ofTrack(ends, k))));
}

/** The paths around `center`, repeated around each point when a PathFollower with several paths carries it. */
function aroundAnchor(c: PathContext, n: ExpandedNode, make: (center: Vec3, k: number) => PathData[]): PathData[] {
  const centers = anchorInto(c, n, 'center');
  return c.guard(n.node.id, () => centers.flatMap((center, k) => make(center, k).map(p => (centers.length > 1 ? { ...p, id: `m${k}-${p.id}` } : p))));
}

const MODIFIERS: Partial<Record<string, Modifier>> = {
  PathTransform: { out: 'paths', run(c, n, input) {
    c.noDrivenParams(n, ['paths']);
    const q = c.param(n, 'rotation') as Quaternion, l = Math.hypot(q[0], q[1], q[2], q[3]) || 1, unitQ: Quaternion = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
    return { main: c.guard(n.node.id, () => input.map(p => transformPath(p, c.param(n, 'offset') as Vec3, unitQ, c.num(n, 'scale')))) };
  } },
  PathSplitter: { out: 'paths', side: 'rest', run(c, n, input) {
    c.noDrivenParams(n, ['paths']);
    const r = c.guard(n.node.id, () => splitPaths(input, { ...seedOf(c, n), mode: c.param(n, 'mode') as SplitMode, from: c.num(n, 'from'), count: c.num(n, 'count'), step: c.num(n, 'step'), offset: c.num(n, 'offset') }));
    return { main: r.chosen, side: r.rest };
  } },
  JaggedPath: { out: 'paths', run(c, n, input) {
    c.noDrivenParams(n, ['paths']);
    const options = { ...seedOf(c, n), amplitude: c.num(n, 'amplitude'), samples: c.num(n, 'samples'), regenerationHz: c.num(n, 'regenerationHz'), effectLocalSeconds: c.seconds, pinned: c.param(n, 'pinned') as boolean };
    return { main: c.guard(n.node.id, () => input.map((p, i) => jaggedPath(p, { ...options, pathOrdinal: i }))) };
  } },
  RevealPath: { out: 'paths', run(c, n, input) {
    c.noDrivenParams(n, ['paths', 'fraction']);
    const fraction = timeDriven(c, n, 'fraction');
    return { main: c.guard(n.node.id, () => input.map(p => revealPath(p, fraction))) };
  } },
  BranchPath: { out: 'trunk', side: 'branches', run(c, n, input) {
    const id = n.node.id, num = (p: string) => c.num(n, p);
    c.noDrivenParams(n, ['paths']);
    const count = num('count'), countMode = c.param(n, 'countMode') as BranchCountMode, most = countMode === 'perParent' ? count * input.length : count;
    if (c.spent.paths + input.length + most > MAX_PREVIEW_PATHS) c.fail('BUDGET_EXCEEDED', `BranchPath "${id}" would create up to ${most} branches, exceeding the ${MAX_PREVIEW_PATHS}-path preview limit.`, id, 'count');
    const r = c.guard(id, () => branchPaths(input, {
      ...seedOf(c, n), count, countMode, attachmentMin: num('attachmentMin'), attachmentMax: num('attachmentMax'), lengthMin: num('lengthMin'), lengthMax: num('lengthMax'), spread: num('spread'),
      widthMin: num('widthMin'), widthMax: num('widthMax'), opacityMin: num('opacityMin'), opacityMax: num('opacityMax'), groundEndClamp: c.param(n, 'groundEndClamp') as boolean, groundY: num('groundY'),
    }));
    return { main: r.trunks, side: r.branches };
  } },
};

let probeDepth = 0;
/** The particles alive now in the system a ParticlePaths node reads. */
function liveParticles(c: PathContext, id: string, sourceId: string): ParticleState[] {
  if (probeDepth > 2) c.fail('GRAPH_CYCLE', `ParticlePaths "${id}" feeds the motion of its own particle source.`, id);
  probeDepth++;
  let r;
  try { r = particleSystemOf(c.input, sourceId); } finally { probeDepth--; }
  if (!r.ok) { c.errors.push(...r.errors); throw new Fail('particle source'); }
  const d = r.value.systems[0]?.descriptor, alive = d ? particlesAt(d, c.effectTick) : [];
  return typeof alive === 'string' ? c.fail('INVALID_VALUE', `ParticlePaths "${id}" particle source failed: ${alive}`, id) : alive;
}
