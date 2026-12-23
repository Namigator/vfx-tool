// ParticleTrail (ribbons behind particles) and MotionTrail (a ribbon behind a moving anchor) → trail layers.
import type { ColorValue, CurveValue } from '../../../model/types.ts';
import { TICKS_PER_SECOND } from '../../../model/types.ts';
import { transformPoint } from '../../../runtime/rotate.ts';
import type { ExpandedNode } from '../../expand.ts';
import type { ParticleTrailLayer } from '../../particlePlan.ts';
import { chainInto } from '../chain.ts';
import { pathTintOf, tracksOf } from '../followers.ts';
import { inkOf, isTextured, requiredMaterial } from '../materials.ts';
import type { ParticleContext } from '../particleContext.ts';
import { addSystem, ensureSystem, heldParticle, shownWindow } from '../systems.ts';
import { colorOverWindow, isFlat, WHITE } from './shared.ts';

export function compileParticleTrail(c: ParticleContext, b: ExpandedNode, visualOrder: number): void {
  const id = b.node.id;
  c.noDrivenParams(b, ['particles', 'material']);
  const m = requiredMaterial(c, id);
  if (isTextured(c, m)) c.report('INVALID_VALUE', 'ParticleTrail draws untextured ribbons in the preview; use a SpriteUnlit material.', m.node.id, 'template');
  const chain = chainInto(c, id);
  if (!chain) return;
  ensureSystem(c, chain);
  c.plan.trails.push({
    ...ribbonOf(c, b), systemId: chain.terminalId, visualOrder, ...inkOf(c, m, chain.initial ? c.param(chain.initial, 'color') as ColorValue : WHITE),
    ...pathTintOf(c, c.only(chain.emitter.node.id, 'anchor')),
  });
}

export function compileMotionTrail(c: ParticleContext, b: ExpandedNode, visualOrder: number): void {
  const id = b.node.id;
  c.noDrivenParams(b, ['anchor', 'material', 'window']);
  const m = requiredMaterial(c, id), anchor = c.only(id, 'anchor'), tracks = tracksOf(c, anchor), at = anchor && c.staticAnchor(anchor);
  if (!at && !tracks.length) c.fail('MISSING_REFERENCE', `MotionTrail "${id}" needs an enabled Anchor or PathFollower.`, id);
  const shown = shownWindow(c, b);
  if (!shown || shown.start >= c.doc.durationTicks) return;
  if (!addSystem(c, id, heldParticle(c, b, shown, transformPoint(c.transform, at ?? [0, 0, 0]), 0, tracks), id)) return;
  const colors = colorOverWindow(c, b), widths = c.param(b, 'widthOverTrail') as CurveValue | undefined;
  c.plan.trails.push({
    ...ribbonOf(c, b), systemId: id, visualOrder, ...inkOf(c, m), ...pathTintOf(c, anchor),
    ...(colors ? { colorOverWindow: colors, window: [shown.start, shown.start + shown.ticks] } : {}),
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
