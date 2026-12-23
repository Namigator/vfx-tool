// BillboardRenderer (a sprite per particle) and SpriteRenderer (one sprite shown for a window) → particle layers.
import type { FlipbookMode } from '../../../assets/spriteLibrary.ts';
import type { ColorValue, GradientValue, Vec3 } from '../../../model/types.ts';
import { OPACITY_OVER_LIFE_BOUNDS, SIZE_OVER_LIFE_BOUNDS } from '../../../render/billboardLife.ts';
import { rotate, transformPoint, unit } from '../../../runtime/rotate.ts';
import type { ExpandedNode } from '../../expand.ts';
import type { ParticlePreviewLayer } from '../../particlePlan.ts';
import { chainInto, lifeSetting, spinOverLife } from '../chain.ts';
import { pathTintOf, tracksOf } from '../followers.ts';
import { inkOf, requiredMaterial, sheetOf, spriteOps } from '../materials.ts';
import type { ParticleContext } from '../particleContext.ts';
import { addSystem, ensureSystem, heldParticle, shownWindow } from '../systems.ts';
import { checkedCurve, WHITE } from './shared.ts';

export function compileBillboard(c: ParticleContext, b: ExpandedNode, visualOrder: number): void {
  const id = b.node.id;
  c.noDrivenParams(b, ['particles', 'material']);
  const alignment = c.param(b, 'alignment') as string, axis = unit(c.param(b, 'worldAxis') as Vec3);
  if (alignment === 'worldAxis' && !axis) c.report('INVALID_VALUE', 'Billboard worldAxis must be nonzero.', id, 'worldAxis');
  if (c.param(b, 'softIntersection') !== false) c.report('INVALID_VALUE', 'Soft intersection is not supported by the point preview; turn it off.', id, 'softIntersection');
  const m = requiredMaterial(c, id);
  c.noDrivenParams(m, []);
  const sheet = sheetOf(c, m), chain = chainInto(c, id);
  if (!chain) return;
  ensureSystem(c, chain);
  const initial = chain.initial;
  c.plan.layers.push({
    nodeId: id, systemId: chain.terminalId, renderOrderOffset: c.num(b, 'renderOrderOffset'), visualOrder,
    sizeOverLife: checkedCurve(c, b, 'sizeOverLife', lifeSetting(c, b, chain, 'sizeOverLife'), SIZE_OVER_LIFE_BOUNDS),
    opacityOverLife: checkedCurve(c, b, 'opacityOverLife', lifeSetting(c, b, chain, 'opacityOverLife'), OPACITY_OVER_LIFE_BOUNDS),
    colorOverLife: structuredClone(lifeSetting(c, b, chain, 'colorOverLife') as GradientValue), ...spinOverLife(c, chain),
    ...inkOf(c, m, initial ? c.param(initial, 'color') as ColorValue : WHITE), ...spriteOps(c, m), groundFade: c.num(m, 'groundFade') * c.transform.scale,
    alignment: alignment === 'velocity' || alignment === 'worldAxis' ? alignment : 'camera', worldAxis: axis ? rotate(c.transform.rotation, axis) : [0, 1, 0],
    stretchRatio: c.num(b, 'stretchRatio'), pivot: c.num(b, 'pivot'),
    ...(sheet ? { sprite: {
      sheet, mode: c.param(b, 'flipbookMode') as FlipbookMode, fps: c.num(b, 'flipbookFps'), randomStart: !!initial && c.param(initial, 'randomFrameStart') === true, variant: c.num(m, 'variant'),
      ...(c.param(b, 'flipbookLoop') === false ? { loop: false as const } : {}), ...(c.param(b, 'flipbookCrossfade') === true ? { crossfade: true as const } : {}),
    } } : {}),
    ...pathTintOf(c, c.only(chain.emitter.node.id, 'anchor')),
  });
}

export function compileSprite(c: ParticleContext, b: ExpandedNode, visualOrder: number): void {
  const id = b.node.id;
  c.noDrivenParams(b, ['anchor', 'material', 'window']);
  const m = requiredMaterial(c, id), anchor = c.only(id, 'anchor'), tracks = tracksOf(c, anchor), at = anchor && c.staticAnchor(anchor);
  if (!at && !tracks.length) c.fail('MISSING_REFERENCE', `SpriteRenderer "${id}" needs an enabled Anchor (or PathFollower) referencing an existing document anchor.`, id);
  const shown = shownWindow(c, b);
  if (!shown) return;
  if (c.param(shown.schedule, 'mode') === 'repeat') c.report('INVALID_VALUE', 'A repeating Schedule window is not supported for SpriteRenderer yet; use mode "window" or "once".', shown.schedule.node.id, 'mode');
  if (shown.start >= c.doc.durationTicks) return;
  const rotation = c.num(b, 'rotation'), spin = c.num(b, 'spin');
  const d = heldParticle(c, b, shown, transformPoint(c.transform, at ?? [0, 0, 0]), c.num(b, 'size') * c.transform.scale, tracks);
  if (rotation !== 0 || spin !== 0) d.spin = { rotation: { min: rotation, max: rotation }, angularVelocity: { min: spin, max: spin } };
  if (!addSystem(c, id, d, id)) return;
  const sheet = sheetOf(c, m), axis = c.param(b, 'alignment') === 'worldAxis' ? unit(c.param(b, 'worldAxis') as Vec3) : undefined;
  c.plan.layers.push({
    nodeId: id, systemId: id, renderOrderOffset: c.num(b, 'renderOrderOffset'), visualOrder,
    sizeOverLife: checkedCurve(c, b, 'sizeOverWindow', c.param(b, 'sizeOverWindow'), SIZE_OVER_LIFE_BOUNDS),
    opacityOverLife: checkedCurve(c, b, 'opacityOverWindow', c.param(b, 'opacityOverWindow'), OPACITY_OVER_LIFE_BOUNDS),
    colorOverLife: structuredClone(c.param(b, 'colorOverWindow') as GradientValue),
    ...inkOf(c, m), ...spriteOps(c, m), groundFade: c.num(m, 'groundFade') * c.transform.scale,
    ...(axis ? { alignment: 'worldAxis', worldAxis: rotate(c.transform.rotation, axis) } : { alignment: 'camera', worldAxis: [0, 1, 0] }) satisfies Pick<ParticlePreviewLayer, 'alignment' | 'worldAxis'>,
    stretchRatio: 1, pivot: 0.5,
    ...(sheet ? { sprite: { sheet, mode: 'overLife', fps: 24, randomStart: false, variant: c.num(m, 'variant') } } : {}),
    ...pathTintOf(c, anchor),
  });
}
