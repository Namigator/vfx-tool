// Puts a freshly imported file into a document and, when asked, onto the node that should use it. Shared by the project
// server (bytes on disk) and the open editor (bytes in browser storage).
import type { AssetReference, EffectDocumentV2 } from '../model/types.ts';

const rootNode = (d: EffectDocumentV2, id: string) => d.graphs.find(g => g.id === d.rootGraphId)?.nodes.find(n => n.id === id);

export function attachTexture(d: EffectDocumentV2, asset: AssetReference, materialId?: string): string {
  if (!d.assets.some(a => a.id === asset.id)) d.assets.push(asset);
  if (materialId) {
    const m = rootNode(d, materialId);
    if (!m || m.type !== 'Material') throw new Error(`"${materialId}" is not a Material in the root graph.`);
    if (asset.colorSpace === 'normal') m.params.normalAsset = asset.id;
    else if (asset.colorSpace === 'noise') m.params.noiseAsset = asset.id;
    else { m.params.template = 'SpriteTextured'; m.params.textureAsset = asset.id; }
  }
  return `Imported ${asset.provenance.originalFilename} as ${asset.kind} ${asset.width}×${asset.height} (id ${asset.id})${materialId ? `; set on ${materialId}` : ''}.`;
}

export function attachMesh(d: EffectDocumentV2, asset: AssetReference, triangles: number, rendererId?: string): string {
  if (!d.assets.some(a => a.id === asset.id)) d.assets.push(asset);
  if (rendererId) {
    const m = rootNode(d, rendererId);
    if (!m || !['MeshRenderer', 'PropMesh'].includes(m.type)) throw new Error(`"${rendererId}" is not a MeshRenderer or PropMesh in the root graph.`);
    Object.assign(m.params, { meshAsset: asset.id, modelColors: true });
  }
  return `Imported ${asset.provenance.originalFilename} (${triangles} triangles, id ${asset.id})${rendererId ? `; set on ${rendererId}` : ''}.`;
}
