// ParticleTrail (ribbons behind particles) and MotionTrail (a ribbon behind a moving anchor) → trail layers.
import type { ColorValue, CurveValue } from '../../../model/types.ts';
import { TICKS_PER_SECOND } from '../../../model/types.ts';
import type { ExpandedNode } from '../../expand.ts';
import type { ParticleTrailLayer } from '../../particlePlan.ts';
import { chainInto } from '../chain.ts';
import { inkOf, requiredMaterial, stripPicture } from '../materials.ts';
import type { ParticleContext } from '../particleContext.ts';
import { pathTintOf, placeOf } from '../places.ts';
import { addSystem, ensureSystem, heldParticle, shownWindow } from '../systems.ts';
import { colorOverWindow, isFlat, WHITE } from './shared.ts';

export function compileParticleTrail(c: ParticleContext, b: ExpandedNode, visualOrder: number): void {
  const id = b.node.id;
  c.noDrivenParams(b, ['particles', 'material']);
  const m = requiredMaterial(c, id);
  const chain = chainInto(c, id);
  if (!chain) return;
  ensureSystem(c, chain);
  c.plan.trails.push({
    ...ribbonOf(c, b), systemId: chain.terminalId, visualOrder, ...inkOf(c, m, chain.initial ? c.param(chain.initial, 'color') as ColorValue : WHITE), ...stripPicture(c, m),
    ...pathTintOf(c, c.only(chain.emitter.node.id, 'anchor')),
  });
}

export function compileMotionTrail(c: ParticleContext, b: ExpandedNode, visualOrder: number): void {
  const id = b.node.id;
  c.noDrivenParams(b, ['anchor', 'material', 'window']);
  const m = requiredMaterial(c, id), anchor = c.only(id, 'anchor'), place = placeOf(c, anchor) ?? c.fail('MISSING_REFERENCE', `MotionTrail "${id}" needs an enabled Anchor or PathFollower.`, id);
  const shown = shownWindow(c, b);
  if (!shown) return;
  if (!addSystem(c, id, heldParticle(c, b, shown, place, 0), id)) return;
  const colors = colorOverWindow(c, b), widths = c.param(b, 'widthOverTrail') as CurveValue | undefined;
  c.plan.trails.push({
    ...ribbonOf(c, b), systemId: id, visualOrder, ...inkOf(c, m), ...stripPicture(c, m), ...pathTintOf(c, anchor),
    ...(colors ? { colorOverWindow: colors, window: shown.window } : {}),
    ...(widths && !isFlat(widths) ? { widthOverTrail: structuredClone(widths) } : {}), ...spiralOf(c, b),
  });
}

function ribbonOf(c: ParticleContext, b: ExpandedNode): Pick<ParticleTrailLayer, 'nodeId' | 'historyTicks' | 'maxPoints' | 'width' | 'endFade' | 'renderOrderOffset'> {
  return {
    nodeId: b.node.id, historyTicks: Math.max(1, Math.round(c.num(b, 'history') * TICKS_PER_SECOND)), maxPoints: c.num(b, 'maxPoints'),
    width: c.num(b, 'width') * c.transform.scale, endFade: c.num(b, 'endFade'), renderOrderOffset: c.num(b, 'renderOrderOffset'),
  };
}

function spiralOf(c: ParticleContext, b: ExpandedNode): Pick<ParticleTrailLayer, 'spiral'> {
  const radius = c.num(b, 'spiralRadius');
  if (!(radius > 0)) return {};
  const over = c.param(b, 'spiralRadiusOverTrail') as CurveValue;
  return { spiral: { radius: radius * c.transform.scale, turns: c.num(b, 'spiralTurns'), spin: c.num(b, 'spiralSpin'), phase: c.num(b, 'spiralPhase'), ...(isFlat(over) ? {} : { radiusOverTrail: structuredClone(over) }) } };
}
