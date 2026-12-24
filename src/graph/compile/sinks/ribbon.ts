// RibbonRenderer (a strip along each path) and RingRenderer (one closed ring growing over its window) → path layers.
import type { ColorValue, CurveValue, Quaternion, Vec3 } from '../../../model/types.ts';
import { evaluateCurve } from '../../../runtime/curves.ts';
import type { PathData } from '../../../runtime/paths.ts';
import { rotate, transformPoint } from '../../../runtime/rotate.ts';
import { spanAt, spanProgress, spansOf, type Spanned } from '../../../runtime/spans.ts';
import type { ExpandedNode } from '../../expand.ts';
import { MAX_PREVIEW_POINTS, type PathPreviewLayer } from '../../pathPlan.ts';
import { gradeOf } from '../../recolor.ts';
import { requiredMaterial, stripPicture } from '../materials.ts';
import { anchorInto, timeDriven, windowInto, type PathContext } from '../pathContext.ts';
import { pathsInto } from '../pathNodes.ts';

/** Everything is evaluated even when the ribbon is not showing, so errors do not depend on the tick. */
export function compileRibbon(c: PathContext, r: ExpandedNode, visualOrder: number): PathPreviewLayer {
  const id = r.node.id, ring = r.node.type === 'RingRenderer', { scale } = c.doc.rootTransform, duration = c.doc.durationTicks;
  c.noDrivenParams(r, [ring ? 'anchor' : 'paths', 'material', 'window']);
  const m = requiredMaterial(c, id);
  c.noDrivenParams(m, ['opacity']);
  if (c.num(m, 'refraction') > 0) c.warnings.push({ code: 'INVALID_VALUE', severity: 'warning', nodeId: m.node.id, message: `Material "${m.node.id}" refraction is an enhancement previewed on lit meshes only; this ribbon is drawn without it.` });
  const opacity = timeDriven(c, m, 'opacity'), picture = stripPicture(c, m), window = windowInto(c, r);
  const paths = ring ? ringPaths(c, r, window ?? { startTick: 0, endTick: duration }) : pathsInto(c, id, 'paths');
  const active = window !== null && c.effectTick < duration && !!spanAt(window, c.effectTick);
  if (active) spendPoints(c, id, paths);
  const shape: Pick<PathPreviewLayer, 'widthOverPath' | 'endFade' | 'uvMode' | 'uvTileLength' | 'orientation'> = ring
    ? { widthOverPath: { domain: 'normalized', interpolation: 'linear', keys: [{ x: 0, y: 1 }, { x: 1, y: 1 }] }, endFade: 0, uvMode: 'stretch', uvTileLength: scale, orientation: 'camera' }
    : { widthOverPath: structuredClone(c.param(r, 'widthOverPath') as CurveValue), endFade: c.num(r, 'endFade'), uvMode: c.param(r, 'uvMode') as PathPreviewLayer['uvMode'], uvTileLength: c.num(r, 'uvTileLength') * scale, orientation: c.param(r, 'orientation') as PathPreviewLayer['orientation'] };
  const grade = gradeOf(c.param(m, 'recolorFrom') as ColorValue, c.param(m, 'recolorTo') as ColorValue);
  return {
    nodeId: id, visualOrder, renderOrderOffset: c.num(r, 'renderOrderOffset'), window, active, ...shape, width: c.num(r, 'width') * scale,
    paths: active ? paths.map(p => ({ id: p.id, points: p.points.map(q => transformPoint(c.doc.rootTransform, q)), widthScale: p.widthScale, opacityScale: p.opacityScale })) : [],
    color: { ...(c.param(m, 'tint') as ColorValue) }, opacity, emission: c.num(m, 'emission'), blend: c.param(m, 'blend') as PathPreviewLayer['blend'], alphaCutoff: c.num(m, 'alphaCutoff'),
    liquid: c.num(m, 'liquid'), hueShift: c.num(m, 'hueShift'), ...(grade ? { grade } : {}), ...(c.param(m, 'depthTest') === false ? { depthTest: false } : {}),
    ...picture,
  };
}

/** Paths are evaluated once, but every ribbon draws its own world-space copy. */
function spendPoints(c: PathContext, id: string, paths: PathData[]): void {
  for (const p of paths) c.spent.emitted += p.points.length;
  if (c.spent.emitted > MAX_PREVIEW_POINTS) c.fail('BUDGET_EXCEEDED', `Path preview would emit ${c.spent.emitted} world-space path points across ribbons; the limit is ${MAX_PREVIEW_POINTS}. Reduce ribbons sharing a path output, samples or branch counts.`, id);
}

/** Radius from the node's curve at the window's progress; openings that overlap each have their own ring. */
function ringPaths(c: PathContext, r: ExpandedNode, window: Spanned): PathData[] {
  const centers = anchorInto(c, r, 'anchor'), open = spansOf(window).filter(s => c.effectTick >= s.startTick && c.effectTick < s.endTick);
  return (open.length ? open : [spansOf(window)[0]]).flatMap((s, i) => ringsAt(c, r, centers, spanProgress(s, c.effectTick), i * centers.length));
}

/** One ring round each centre, numbered from `first`. */
function ringsAt(c: PathContext, r: ExpandedNode, centers: Vec3[], progress: number, first: number): PathData[] {
  const radius = Math.max(0, evaluateCurve(c.param(r, 'radius') as CurveValue, progress)), n = c.num(r, 'segments');
  const q = c.param(r, 'orientation') as Quaternion, l = Math.hypot(q[0], q[1], q[2], q[3]) || 1, turn: Quaternion = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  if (!(radius > 0)) return [];
  const around = Array.from({ length: n + 1 }, (_, i): Vec3 => { const a = (2 * Math.PI * (i % n)) / n; return rotate(turn, [Math.cos(a) * radius, 0, Math.sin(a) * radius]); });
  return centers.map((center, k) => ({ id: `${r.node.id}:ring${first + k || ''}`, points: around.map((p): Vec3 => [center[0] + p[0], center[1] + p[1], center[2] + p[2]]), widthScale: 1, opacityScale: 1 }));
}
