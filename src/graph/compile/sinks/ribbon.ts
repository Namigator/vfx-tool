// RibbonRenderer (a strip along each path) and RingRenderer (one closed ring growing over its window) → path layers.
import type { ColorValue, CurveValue, Quaternion, Vec3 } from '../../../model/types.ts';
import { evaluateCurve } from '../../../runtime/curves.ts';
import type { PathData } from '../../../runtime/paths.ts';
import { rotate, transformPoint } from '../../../runtime/rotate.ts';
import type { ExpandedNode } from '../../expand.ts';
import { MAX_PREVIEW_POINTS, type PathPreviewLayer } from '../../pathPlan.ts';
import { gradeOf } from '../../recolor.ts';
import { requiredMaterial, sheetOf } from '../materials.ts';
import { anchorInto, timeDriven, type PathContext } from '../pathContext.ts';
import { pathsInto } from '../pathNodes.ts';

/** Everything is evaluated even when the ribbon is not showing, so errors do not depend on the tick. */
export function compileRibbon(c: PathContext, r: ExpandedNode, visualOrder: number): PathPreviewLayer {
  const id = r.node.id, ring = r.node.type === 'RingRenderer', { scale } = c.doc.rootTransform, duration = c.doc.durationTicks;
  c.noDrivenParams(r, [ring ? 'anchor' : 'paths', 'material', 'window']);
  const m = requiredMaterial(c, id);
  c.noDrivenParams(m, ['opacity']);
  if (c.num(m, 'refraction') > 0) c.warnings.push({ code: 'INVALID_VALUE', severity: 'warning', nodeId: m.node.id, message: `Material "${m.node.id}" refraction is an enhancement previewed on lit meshes only; this ribbon is drawn without it.` });
  const opacity = timeDriven(c, m, 'opacity'), sheet = sheetOf(c, m), window = windowOf(c, id);
  const paths = ring ? ringPaths(c, r, window ?? { startTick: 0, endTick: duration }) : pathsInto(c, id, 'paths');
  const active = window !== null && c.effectTick < duration && c.effectTick >= window.startTick && c.effectTick < window.endTick;
  if (active) spendPoints(c, id, paths);
  const shape: Pick<PathPreviewLayer, 'widthOverPath' | 'endFade' | 'uvMode' | 'uvTileLength' | 'orientation'> = ring
    ? { widthOverPath: { domain: 'normalized', interpolation: 'linear', keys: [{ x: 0, y: 1 }, { x: 1, y: 1 }] }, endFade: 0, uvMode: 'stretch', uvTileLength: scale, orientation: 'camera' }
    : { widthOverPath: structuredClone(c.param(r, 'widthOverPath') as CurveValue), endFade: c.num(r, 'endFade'), uvMode: c.param(r, 'uvMode') as PathPreviewLayer['uvMode'], uvTileLength: c.num(r, 'uvTileLength') * scale, orientation: c.param(r, 'orientation') as PathPreviewLayer['orientation'] };
  const grade = gradeOf(c.param(m, 'recolorFrom') as ColorValue, c.param(m, 'recolorTo') as ColorValue);
  const scroll = c.param(m, 'uvScroll') as [number, number], distort = c.num(m, 'uvDistort');
  return {
    nodeId: id, visualOrder, renderOrderOffset: c.num(r, 'renderOrderOffset'), window, active, ...shape, width: c.num(r, 'width') * scale,
    paths: active ? paths.map(p => ({ id: p.id, points: p.points.map(q => transformPoint(c.doc.rootTransform, q)), widthScale: p.widthScale, opacityScale: p.opacityScale })) : [],
    color: { ...(c.param(m, 'tint') as ColorValue) }, opacity, emission: c.num(m, 'emission'), blend: c.param(m, 'blend') as PathPreviewLayer['blend'], alphaCutoff: c.num(m, 'alphaCutoff'),
    liquid: c.num(m, 'liquid'), hueShift: c.num(m, 'hueShift'), ...(grade ? { grade } : {}), ...(c.param(m, 'depthTest') === false ? { depthTest: false } : {}),
    ...(sheet ? { sprite: { sheet, variant: c.num(m, 'variant') } } : {}),
    ...(sheet && (scroll[0] !== 0 || scroll[1] !== 0 || distort > 0) ? { uvAnim: { scroll: [scroll[0], scroll[1]], distort } } : {}),
  };
}

/** Unconnected: the whole effect. A disabled Schedule: never shown (null). */
function windowOf(c: PathContext, id: string): PathPreviewLayer['window'] {
  const duration = c.doc.durationTicks, s = c.only(id, 'window');
  if (!s) return { startTick: 0, endTick: duration };
  if (s.node.type !== 'Schedule') return c.fail('UNKNOWN_NODE', `RibbonRenderer "${id}" window source "${s.node.id}" (${s.node.type}) is not supported; use a Schedule.`, id);
  if (!s.effectiveEnabled) return null;
  c.noDrivenParams(s, []);
  if (c.param(s, 'mode') === 'repeat') return c.fail('INVALID_VALUE', 'A repeating Schedule window is not supported by the path preview; use mode "window" or "once".', s.node.id, 'mode');
  const startTick = Math.min(duration, c.num(s, 'startTicks'));
  return { startTick, endTick: Math.min(duration, startTick + c.num(s, 'durationTicks')) };
}

/** Paths are evaluated once, but every ribbon draws its own world-space copy. */
function spendPoints(c: PathContext, id: string, paths: PathData[]): void {
  for (const p of paths) c.spent.emitted += p.points.length;
  if (c.spent.emitted > MAX_PREVIEW_POINTS) c.fail('BUDGET_EXCEEDED', `Path preview would emit ${c.spent.emitted} world-space path points across ribbons; the limit is ${MAX_PREVIEW_POINTS}. Reduce ribbons sharing a path output, samples or branch counts.`, id);
}

/** Radius from the node's curve at the window's progress. */
function ringPaths(c: PathContext, r: ExpandedNode, window: { startTick: number; endTick: number }): PathData[] {
  const center = anchorInto(c, r, 'anchor'), progress = Math.min(1, Math.max(0, (c.effectTick - window.startTick) / Math.max(1, window.endTick - window.startTick)));
  const radius = Math.max(0, evaluateCurve(c.param(r, 'radius') as CurveValue, progress)), n = c.num(r, 'segments');
  const q = c.param(r, 'orientation') as Quaternion, l = Math.hypot(q[0], q[1], q[2], q[3]) || 1, turn: Quaternion = [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  if (!(radius > 0)) return [];
  const points = Array.from({ length: n + 1 }, (_, i): Vec3 => {
    const a = (2 * Math.PI * (i % n)) / n, p = rotate(turn, [Math.cos(a) * radius, 0, Math.sin(a) * radius]);
    return [center[0] + p[0], center[1] + p[1], center[2] + p[2]];
  });
  return [{ id: `${r.node.id}:ring`, points, widthScale: 1, opacityScale: 1 }];
}
