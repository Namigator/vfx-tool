// Materials of the preview's sprites, ribbons and meshes, built from compiled layers.
import * as THREE from 'three';
import type { ColorGrade } from '../graph/recolor.ts';
import type { MeshLayer, ParticlePreviewLayer } from '../graph/toParticles.ts';
import type { PreviewAssets } from './previewAssets.ts';
import { DETAIL_GLSL, FRAGMENT, VERTEX } from './previewShaders.ts';

/**
 * 09 mesh shader patch. Rim: fresnel edge emission, colour x strength x (1 - |n.v|)^power, added before tone
 * mapping (lit or unlit). Detail (lit only): object-space fBm bumps (perturbed normal), grain (albedo) and
 * patchy roughness.
 */
function patchMeshShader(material: THREE.Material, rim: { strength: number; color: { srgb: string }; power: number } | undefined, detail: number, detailScale: number): void {
  const lit = material instanceof THREE.MeshStandardMaterial, useDetail = lit && detail > 0, useRim = !!rim && rim.strength > 0;
  if (!useDetail && !useRim) return;
  const uniforms = { uRim: { value: rim?.strength ?? 0 }, uRimPower: { value: rim?.power ?? 2 }, uRimColor: { value: new THREE.Color().setStyle(rim?.color.srgb ?? '#ffffff') }, uDetail: { value: detail }, uDetailScale: { value: detailScale } };
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRimN;\nvarying vec3 vRimV;\nvarying vec3 vObjPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vObjPos = transformed;')
      .replace('#include <project_vertex>', `#include <project_vertex>
  vec3 rimObjN = normal;
  #ifdef USE_INSTANCING
    rimObjN = mat3(instanceMatrix) * rimObjN;
  #endif
  vRimN = normalize(normalMatrix * rimObjN);
  vRimV = -mvPosition.xyz;`);
    let f = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vRimN;
varying vec3 vRimV;
varying vec3 vObjPos;
uniform float uRim;
uniform float uRimPower;
uniform vec3 uRimColor;
uniform float uDetail;
uniform float uDetailScale;
${DETAIL_GLSL}`)
      .replace('#include <tonemapping_fragment>', `gl_FragColor.rgb += uRimColor * uRim * pow(1.0 - abs(dot(normalize(vRimN), normalize(vRimV))), uRimPower);
#include <tonemapping_fragment>`);
    if (useDetail) {
      f = f
        .replace('#include <color_fragment>', `#include <color_fragment>
  float vfxH = vfxFbm(vObjPos * uDetailScale);
  float vfxGrain = vfxNoise(vObjPos * uDetailScale * 9.0);
  diffuseColor.rgb *= mix(1.0, clamp(0.25 + 1.3 * vfxH + 0.6 * (vfxGrain - 0.5), 0.15, 1.6), uDetail);`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor * mix(1.0, 0.6 + 0.8 * vfxNoise(vObjPos * uDetailScale * 0.7 + 11.0), uDetail), 0.04, 1.0);`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  normal = vfxPerturb(-vViewPosition, normal, vec2(dFdx(vfxH), dFdy(vfxH)) * uDetail * 14.0, faceDirection);`);
    }
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => `mesh-patch:${useRim ? 1 : 0}:${useDetail ? 1 : 0}`;
}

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

export function meshMaterial(layer: MeshLayer, assets: PreviewAssets): THREE.Material {
  const color = new THREE.Color().setStyle(layer.color.srgb), additive = layer.blend === 'additive';
  // 09 refraction (enhancement): a lit mesh with refraction becomes a transmissive physical material (what is behind bends through it).
  const litOpts = { color, roughness: layer.roughness ?? 0.75, metalness: layer.metalness ?? 0.05, flatShading: true, emissive: color.clone().multiplyScalar(layer.emission), transparent: layer.opacity < 1, opacity: layer.opacity };
  const material: THREE.Material = !additive && layer.lit
    ? (layer.refraction ? new THREE.MeshPhysicalMaterial({ ...litOpts, transmission: 1, ior: 1 + 0.06 * layer.refraction, thickness: 0.4 }) : new THREE.MeshStandardMaterial(litOpts))
    : new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(1 + layer.emission), transparent: additive || layer.opacity < 1, opacity: layer.opacity, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: !additive });
  material.side = layer.faceMode === 'double' ? THREE.DoubleSide : layer.faceMode === 'back' ? THREE.BackSide : THREE.FrontSide;
  if (layer.depthTest === false) { material.depthTest = false; material.depthWrite = false; }
  const surface = layer.surface;
  if (material instanceof THREE.MeshStandardMaterial && surface && surface.reflection > 0) { material.envMap = assets.environment(); material.envMapIntensity = surface.reflection; }
  if (layer.normalMap && material instanceof THREE.MeshStandardMaterial) material.normalMap = assets.data(layer.normalMap, false);
  patchMeshShader(material, layer.rim, surface?.detail ?? 0, surface?.detailScale ?? 4);
  return material;
}
