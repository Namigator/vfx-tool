// MeshRenderer (a mesh per particle) and PropMesh (one fixed mesh shown for a window) → mesh layers.
import type { ColorValue, GradientValue, Vec3 } from '../../../model/types.ts';
import { SIZE_OVER_LIFE_BOUNDS } from '../../../render/billboardLife.ts';
import { rotate, transformPoint, unit } from '../../../runtime/rotate.ts';
import type { ExpandedNode } from '../../expand.ts';
import type { MeshLayer } from '../../particlePlan.ts';
import { chainInto, lifeSetting, spinOverLife } from '../chain.ts';
import { bakedGradient, meshMaterial, requiredMaterial } from '../materials.ts';
import type { ParticleContext } from '../particleContext.ts';
import { addSystem, ensureSystem, flatCurve, heldParticle, shownWindow } from '../systems.ts';
import { checkedCurve, WHITE } from './shared.ts';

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
    ...meshMaterial(c, m, b, chain.initial ? c.param(chain.initial, 'color') as ColorValue : WHITE),
    colorOverLife: bakedGradient(c, m, lifeSetting(c, b, chain, 'colorOverLife') as GradientValue), ...spinOverLife(c, chain),
  });
}

export function compileProp(c: ParticleContext, b: ExpandedNode, visualOrder: number): void {
  const id = b.node.id, { rotation, scale } = c.transform;
  c.noDrivenParams(b, ['anchor', 'aim', 'material', 'window']);
  const m = requiredMaterial(c, id), anchor = c.only(id, 'anchor');
  const base = (anchor && c.staticAnchor(anchor)) ?? c.fail('MISSING_REFERENCE', `PropMesh "${id}" needs an enabled Anchor referencing an existing document anchor.`, id);
  const aim = c.only(id, 'aim'), toward = aim && c.staticAnchor(aim), shown = shownWindow(c, b);
  if (!shown || shown.start >= c.doc.durationTicks) return;

  const offset = c.param(b, 'offset') as Vec3, at = transformPoint(c.transform, [base[0] + offset[0], base[1] + offset[1], base[2] + offset[2]]);
  const to = toward && transformPoint(c.transform, toward);
  // Points at the aim anchor; with none (or one right on it) along its own Direction, up when that is zero.
  const direction = (to && unit([to[0] - at[0], to[1] - at[1], to[2] - at[2]])) ?? rotate(rotation, unit(c.param(b, 'direction') as Vec3) ?? [0, 1, 0]);
  const width = c.num(b, 'size') * scale, length = c.num(b, 'length') * scale, pivot = c.param(b, 'pivot');
  const back = pivot === 'end' ? length / 2 : pivot === 'start' ? -length / 2 : 0;
  const center: Vec3 = [at[0] - direction[0] * back, at[1] - direction[1] * back, at[2] - direction[2] * back];
  if (!addSystem(c, id, heldParticle(c, b, shown, center, width), id)) return;
  c.plan.meshes.push({
    nodeId: id, systemId: id, renderOrderOffset: c.num(b, 'renderOrderOffset'), visualOrder,
    ...shapeOf(c, b), scale: 1, scaleY: length / width, orientation: 'fixed', direction, pivot: 'center', tilt: 0,
    ...meshMaterial(c, m, b), sizeOverLife: flatCurve(), colorOverLife: { stops: [{ position: 0, color: { ...WHITE } }, { position: 1, color: { ...WHITE } }] },
  });
}

/** The built-in mesh, and the imported one that replaces it. */
function shapeOf(c: ParticleContext, b: ExpandedNode): Pick<MeshLayer, 'mesh' | 'meshAsset' | 'meshAssetSize'> {
  const mesh = c.param(b, 'mesh') as MeshLayer['mesh'], assetId = c.param(b, 'meshAsset') as string;
  if (!assetId) return { mesh };
  const asset = c.doc.assets.find(a => a.id === assetId);
  if (asset?.kind === 'mesh') return { mesh, meshAsset: asset.sha256, meshAssetSize: { mode: c.param(b, 'importedSize') as 'fit' | 'real', importScale: asset.interpretation.mesh?.importScale ?? 1 } };
  c.report('MISSING_REFERENCE', asset ? `Asset "${asset.provenance.originalFilename}" is a ${asset.kind}, not a mesh.` : `Mesh asset "${assetId}" is not listed in this document's assets.`, b.node.id, 'meshAsset');
  return { mesh };
}
