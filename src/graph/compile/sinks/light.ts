// PointLight → light layers: one, or one per path when it rides a PathFollower that walks several.
import type { ColorValue, Vec3 } from '../../../model/types.ts';
import { sampleUnit } from '../../../runtime/random.ts';
import type { ExpandedNode } from '../../expand.ts';
import { requiredWindow } from '../events.ts';
import { trackData } from '../followers.ts';
import { bakedColor } from '../materials.ts';
import type { ParticleContext } from '../particleContext.ts';
import { pathTintOf, placeOf } from '../places.ts';
import { windowOf } from '../windows.ts';
import { checkedCurve, colorOverWindow } from './shared.ts';

export function compileLight(c: ParticleContext, b: ExpandedNode): void {
  const id = b.node.id;
  c.noDrivenParams(b, ['anchor', 'window']);
  const anchor = c.only(id, 'anchor'), { still, tracks } = placeOf(c, anchor) ?? c.fail('MISSING_REFERENCE', `PointLight "${id}" needs an enabled Anchor (or PathFollower) referencing an existing document anchor.`, id);
  const s = requiredWindow(c, b), on = s && windowOf(c, s);
  if (!on) return;
  const colors = colorOverWindow(c, b), tint = pathTintOf(c, anchor);
  const light = {
    nodeId: id, position: still ?? [...tracks[0].positions[0]] as Vec3, color: bakedColor(c, b, c.param(b, 'color') as ColorValue),
    intensity: c.num(b, 'intensity'), range: c.num(b, 'range') * c.transform.scale, ...on,
    intensityOverWindow: checkedCurve(c, b, 'intensityOverWindow', c.param(b, 'intensityOverWindow'), { min: 0, max: 1 }),
    flicker: c.num(b, 'flicker'), flickerRate: c.num(b, 'flickerRate'), ...(colors ? { colorOverWindow: colors } : {}),
  };
  const seedOf = (i: number) => sampleUnit({ documentSeed: c.doc.seed, randomStreamId: b.node.randomStreamId, eventRandomKey: i > 0 ? `light@t${i}` : 'light', entityOrdinal: 0, propertyKey: 'flicker', sampleOrdinal: 0 }) * 4294967296 >>> 0;
  if (!tracks.length) c.plan.lights.push({ ...light, seed: seedOf(0) });
  tracks.forEach((t, i) => c.plan.lights.push({ ...structuredClone(light), seed: seedOf(i), track: trackData(t), ...(tint.pathTint ? { ...tint, pathTrack: i } : {}) }));
}
