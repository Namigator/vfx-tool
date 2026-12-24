// Materials of the preview's sprites and ribbons, built from compiled layers (meshes: meshMaterial.ts).
import * as THREE from 'three';
import type { ColorGrade } from '../graph/recolor.ts';
import type { ParticlePreviewLayer } from '../graph/toParticles.ts';
import type { PreviewAssets } from './previewAssets.ts';
import { FRAGMENT, VERTEX } from './previewShaders.ts';

/** Blend/colour/opacity/emission uniforms and state shared by point and ribbon materials. */
export function materialFor(
  vertexShader: string, fragmentShader: string,
  m: { color: { srgb: string; alpha: number }; opacity: number; emission: number; blend: 'normal' | 'additive' | 'cutout'; alphaCutoff: number; hueShift?: number; grade?: ColorGrade; depthTest?: false },
): THREE.ShaderMaterial {
  const g = m.grade;
  const cutout = m.blend === 'cutout';
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uColor: { value: new THREE.Color().setStyle(m.color.srgb) }, // sRGB → linear working space.
      uAlpha: { value: m.color.alpha * m.opacity },
      uEmission: { value: m.emission },
      uCutoff: { value: m.alphaCutoff },
      uCutout: { value: cutout ? 1 : 0 },
      uHue: { value: ((m.hueShift ?? 0) * Math.PI) / 180 },
      uGrade: { value: new THREE.Vector4(g ? (((g.hue / 360) % 1) + 1) % 1 : 0, g?.sGain ?? 1, g?.sAdd ?? 0, g?.vGain ?? 1) },
      uGradeMode: { value: g ? (g.setHue ? 2 : 1) : 0 },
      uDim: { value: 1 },
    },
    transparent: !cutout,
    depthWrite: cutout && m.depthTest !== false,
    depthTest: m.depthTest !== false,
    blending: m.blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
}

/** `time`: effect seconds, shared by every material that animates its texture. */
export function spriteMaterial(layer: ParticlePreviewLayer, assets: PreviewAssets, time: { value: number }): THREE.ShaderMaterial {
  const material = materialFor(VERTEX, FRAGMENT, layer);
  material.uniforms.uAlign = { value: layer.alignment === 'velocity' ? 1 : layer.alignment === 'worldAxis' ? 2 : 0 };
  material.uniforms.uGroundFade = { value: layer.groundFade ?? 0 };
  const dv = layer.dissolve;
  material.uniforms.uDissolve = { value: dv?.amount ?? 0 };
  material.uniforms.uDissolveShape = { value: new THREE.Vector4(dv?.start ?? 0, dv?.softness ?? 0.08, dv?.edge ?? 0, 0) };
  material.uniforms.uDissolveEdgeColor = { value: new THREE.Color().setStyle(dv?.edgeColor.srgb ?? '#ffb040') };
  material.uniforms.uDissolveTex = { value: dv ? (layer.noiseTexture ? assets.data(layer.noiseTexture, true) : assets.noise()) : null };
  const uvo = layer.uv;
  material.uniforms.uUvOps = { value: uvo ? 1 : 0 };
  material.uniforms.uUvTileOffset = { value: new THREE.Vector4(uvo?.tiling[0] ?? 1, uvo?.tiling[1] ?? 1, uvo?.offset[0] ?? 0, uvo?.offset[1] ?? 0) };
  material.uniforms.uUvRotScroll = { value: new THREE.Vector3(uvo?.rotation ?? 0, uvo?.scroll[0] ?? 0, uvo?.scroll[1] ?? 0) };
  material.uniforms.uTime = time;
  material.uniforms.uRim = { value: new THREE.Vector3(layer.rim?.strength ?? 0, layer.rim?.power ?? 3, 0) };
  material.uniforms.uRimColor = { value: new THREE.Color().setStyle(layer.rim?.color.srgb ?? '#ffffff') };
  {
    // In-plane basis for worldAxis quads: U, V perpendicular to the axis (right-handed, V toward +Y/-Z).
    const n = new THREE.Vector3(...(layer.worldAxis ?? [0, 1, 0])).normalize();
    const helper = Math.abs(n.y) > 0.9 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
    const u = new THREE.Vector3().crossVectors(helper, n).normalize(), v = new THREE.Vector3().crossVectors(n, u);
    material.uniforms.uAxisU = { value: u };
    material.uniforms.uAxisV = { value: v };
  }
  material.uniforms.uStretch = { value: layer.stretchRatio };
  material.uniforms.uPivot = { value: layer.pivot };
  const sheet = layer.sprite?.sheet;
  material.uniforms.uUseTex = { value: sheet ? 1 : 0 };
  material.uniforms.uGrid = { value: new THREE.Vector2(sheet?.columns ?? 1, sheet?.rows ?? 1) };
  material.uniforms.uInset = { value: new THREE.Vector2(0.5 / (sheet?.cell[0] ?? 1), 0.5 / (sheet?.cell[1] ?? 1)) };
  material.uniforms.uTex = { value: sheet ? assets.sprite(sheet.file) : null };
  return material;
}
