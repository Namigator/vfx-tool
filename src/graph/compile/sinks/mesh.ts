// MeshRenderer (a mesh per particle) and PropMesh (one mesh per path or anchor, shown for a window) → mesh layers.
import type { ColorValue, CurveValue, GradientValue, Vec3 } from '../../../model/types.ts';
import { BEND_OVER_LIFE_BOUNDS, OPACITY_OVER_LIFE_BOUNDS, SIZE_OVER_LIFE_BOUNDS } from '../../../render/billboardLife.ts';
import { isBent, type MeshBend } from '../../../render/meshBend.ts';
import { rotate, unit } from '../../../runtime/rotate.ts';
import type { ExpandedNode } from '../../expand.ts';
import type { MeshLayer } from '../../particlePlan.ts';
import { chainInto, lifeSetting, spinOverLife } from '../chain.ts';
import { trackData } from '../followers.ts';
import { meshMaterial, requiredMaterial } from '../materials.ts';
import type { ParticleContext } from '../particleContext.ts';
import { pathTintOf, placeOf } from '../places.ts';
import { addSystem, ensureSystem, heldParticle, shownWindow } from '../systems.ts';
import { checkedCurve, isFlat, WHITE } from './shared.ts';

export function compileMesh(c: ParticleContext, b: ExpandedNode, visualOrder: number): void {
  const id = b.node.id;
  c.noDrivenParams(b, ['particles', 'material']);
  const m = requiredMaterial(c, id), chain = chainInto(c, id);
  if (!chain) return;
  ensureSystem(c, chain);
  c.plan.meshes.push({
    nodeId: id, systemId: chain.terminalId, renderOrderOffset: c.num(b, 'renderOrderOffset'), visualOrder,
    sizeOverLife: checkedCurve(c, b, 'sizeOverLife', lifeSetting(c, b, chain, 'sizeOverLife'), SIZE_OVER_LIFE_BOUNDS),
    ...shapeOf(c, b), scale: c.num(b, 'scale'), scaleY: c.num(b, 'scaleY'), orientation: c.param(b, 'orientation') as MeshLayer['orientation'],
    pivot: c.param(b, 'pivot') as MeshLayer['pivot'], tilt: c.num(b, 'tilt'),
    ...meshMaterial(c, m, b, lifeSetting(c, b, chain, 'colorOverLife') as GradientValue, chain.initial ? c.param(chain.initial, 'color') as ColorValue : WHITE),
    ...opacityOf(checkedCurve(c, b, 'opacityOverLife', lifeSetting(c, b, chain, 'opacityOverLife'), OPACITY_OVER_LIFE_BOUNDS)),
    ...bendOf(c, b, 'bendOverLife'), ...spinOverLife(c, chain), ...pathTintOf(c, c.only(chain.emitter.node.id, 'anchor')),
  });
}

export function compileProp(c: ParticleContext, b: ExpandedNode, visualOrder: number): void {
  const id = b.node.id, { rotation, scale } = c.transform;
  c.noDrivenParams(b, ['anchor', 'aim', 'material', 'window']);
  const m = requiredMaterial(c, id), anchor = c.only(id, 'anchor'), base = placeOf(c, anchor) ?? c.fail('MISSING_REFERENCE', `PropMesh "${id}" needs an enabled Anchor (or PathFollower) referencing an existing document anchor.`, id);
  const aim = placeOf(c, c.only(id, 'aim')), shown = shownWindow(c, b);
  if (!shown) return;

  const offset = c.param(b, 'offset') as Vec3, facing = c.param(b, 'facing') as 'aim' | 'path' | 'tumble';
  const shifted = rotate(rotation, [offset[0] * scale, offset[1] * scale, offset[2] * scale]), to = aim?.still;
  const at = base.still && add(base.still, shifted), watched = facing === 'aim' && aim?.tracks.length ? aim.tracks : undefined;
  const width = c.num(b, 'size') * scale, length = c.num(b, 'length') * scale;
  // Fraction of its length the mesh sits ahead of its point. A tumbling mesh turns about its own middle.
  const shift = facing === 'tumble' || c.param(b, 'pivot') === 'center' ? 0 : c.param(b, 'pivot') === 'end' ? -0.5 : 0.5;
  const along = rotate(rotation, unit(c.param(b, 'direction') as Vec3) ?? [0, 1, 0]);
  // Standing still but watching something that moves, it turns every tick, so it counts as riding a path that goes nowhere.
  const riding = at ? (watched ?? []).map(t => ({ startTick: t.startTick, positions: t.positions.map(() => at) })) : base.tracks.map(t => ({ ...trackData(t), positions: t.positions.map(p => add(p, shifted)) }));

  // Standing still, its place and direction are settled here; on a path they change every tick (runtime/meshPose.ts).
  const still = at && facing === 'aim' && !watched ? (to && unit([to[0] - at[0], to[1] - at[1], to[2] - at[2]])) ?? along : undefined;
  const turn: Pick<MeshLayer, 'orientation' | 'direction' | 'aimAt' | 'shiftY'> = facing === 'tumble' ? { orientation: 'tumble' }
    : still ? { orientation: 'fixed', direction: still }
      : { orientation: facing === 'path' ? 'path' : 'fixed', direction: along, ...(watched ? { aimAt: watched.map(trackData) } : facing === 'aim' && to ? { aimAt: to } : {}), ...(shift ? { shiftY: shift } : {}) };
  const place: Vec3 = at ? [at[0] + (still?.[0] ?? 0) * shift * length, at[1] + (still?.[1] ?? 0) * shift * length, at[2] + (still?.[2] ?? 0) * shift * length] : [0, 0, 0];

  const d = heldParticle(c, b, shown, { still: place, tracks: riding }, width), roll = c.num(b, 'roll'), spin = c.num(b, 'spin');
  if (roll !== 0 || spin !== 0) d.spin = { rotation: facing === 'tumble' ? { min: 0, max: Math.PI * 2 } : { min: roll, max: roll }, angularVelocity: { min: spin, max: spin } };
  if (!addSystem(c, id, d, id)) return;
  c.plan.meshes.push({
    nodeId: id, systemId: id, renderOrderOffset: c.num(b, 'renderOrderOffset'), visualOrder,
    ...shapeOf(c, b), scale: 1, scaleY: length / width, ...turn, pivot: 'center', tilt: 0,
    ...meshMaterial(c, m, b, c.param(b, 'colorOverWindow') as GradientValue),
    sizeOverLife: checkedCurve(c, b, 'sizeOverWindow', c.param(b, 'sizeOverWindow'), SIZE_OVER_LIFE_BOUNDS),
    ...opacityOf(checkedCurve(c, b, 'opacityOverWindow', c.param(b, 'opacityOverWindow'), OPACITY_OVER_LIFE_BOUNDS)),
    ...bendOf(c, b, 'bendOverWindow'), ...pathTintOf(c, anchor),
  });
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

const opacityOf = (curve: CurveValue): Pick<MeshLayer, 'opacityOverLife'> => (isFlat(curve) ? {} : { opacityOverLife: curve });

/** Paper / cloth settings, only when they do something. */
function bendOf(c: ParticleContext, b: ExpandedNode, over: 'bendOverLife' | 'bendOverWindow'): Pick<MeshLayer, 'bend' | 'bendOverLife'> {
  const bend: MeshBend = {
    flutter: c.num(b, 'flutter'), speed: c.num(b, 'flutterSpeed'), waves: c.num(b, 'flutterWaves'), curl: c.num(b, 'curl'),
    angle: c.num(b, 'bendAngle'), softness: c.num(b, 'softness'), hold: c.param(b, 'heldEdge') as MeshBend['hold'],
  };
  const amount = checkedCurve(c, b, over, c.param(b, over), BEND_OVER_LIFE_BOUNDS);
  return isBent(bend) ? { bend, ...(isFlat(amount) ? {} : { bendOverLife: amount }) } : {};
}

/** The built-in mesh, and the imported one that replaces it. */
function shapeOf(c: ParticleContext, b: ExpandedNode): Pick<MeshLayer, 'mesh' | 'meshAsset' | 'meshAssetSize' | 'modelColors'> {
  const mesh = c.param(b, 'mesh') as MeshLayer['mesh'], assetId = c.param(b, 'meshAsset') as string;
  if (!assetId) return { mesh };
  const asset = c.doc.assets.find(a => a.id === assetId);
  if (asset?.kind === 'mesh') return {
    mesh, meshAsset: asset.sha256, meshAssetSize: { mode: c.param(b, 'importedSize') as 'fit' | 'real', importScale: asset.interpretation.mesh?.importScale ?? 1 },
    ...(c.param(b, 'modelColors') === true ? { modelColors: true as const } : {}),
  };
  c.report('MISSING_REFERENCE', asset ? `Asset "${asset.provenance.originalFilename}" is a ${asset.kind}, not a mesh.` : `Mesh asset "${assetId}" is not listed in this document's assets.`, b.node.id, 'meshAsset');
  return { mesh };
}
