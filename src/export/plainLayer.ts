// Trails and mesh particles spawn and move like sprites: exporters reuse the sprite conversion through this plain layer.
import type { ParticlePreviewLayer } from '../graph/toParticles.ts';

type Look = Pick<ParticlePreviewLayer, 'nodeId' | 'systemId' | 'color' | 'opacity' | 'emission' | 'blend'>;
const WHITE = { srgb: '#FFFFFF', alpha: 1 };

/** An untextured camera-facing sprite layer with the given look, constant over life unless `over` says otherwise. */
export function plainLayer(l: Look, over: Partial<ParticlePreviewLayer> = {}): ParticlePreviewLayer {
  const flat = () => ({ domain: 'normalized' as const, interpolation: 'linear' as const, keys: [{ x: 0, y: 1 }, { x: 1, y: 1 }] });
  return {
    nodeId: l.nodeId, systemId: l.systemId, color: l.color, opacity: l.opacity, emission: l.emission, blend: l.blend, alphaCutoff: 0.5,
    renderOrderOffset: 0, visualOrder: 0, alignment: 'camera', worldAxis: [0, 1, 0], stretchRatio: 1, pivot: 0.5,
    sizeOverLife: flat(), opacityOverLife: flat(), colorOverLife: { stops: [{ position: 0, color: WHITE }, { position: 1, color: WHITE }] },
    ...over,
  };
}
