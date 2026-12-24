// The material of one mesh layer: three.js' lit or unlit material with the effect's own steps patched into its shader
// (bending, the picture and its cells, an imported model's colours, grade, fade, dissolve, rim, surface detail).
// Per-piece data comes in as instanced attributes, filled by MeshLayers.ts: vfxLife = opacity, age 0..1, seed 0..1,
// wave phase 0..1 · vfxCell = sheet cell, next cell, blend toward it · vfxBent = share of the bend, 0..1.
import * as THREE from 'three';
import { meshIsTransparent, type MeshLayer } from '../graph/particlePlan.ts';
import { BEND_GLSL } from './meshBend.ts';
import type { ModelColours, PreviewAssets } from './previewAssets.ts';
import { COLOUR_GLSL, DETAIL_GLSL } from './previewShaders.ts';

type Uniforms = Record<string, { value: unknown }>;
/** Kept on material.userData.vfx: what changes while playing. */
type MeshMaterialState = { uniforms: Uniforms };

const VERTEX_HEAD = /* glsl */ `
attribute vec4 vfxLife;
attribute vec3 vfxCell;
attribute float vfxBent;
attribute vec4 modelColor;
varying vec4 vLife;
varying vec3 vCells;
varying vec4 vModelColor;
varying vec2 vMeshUv;
varying vec3 vRimN;
varying vec3 vRimV;
varying vec3 vObjPos;
`;

const FRAGMENT_HEAD = /* glsl */ `
varying vec4 vLife;
varying vec3 vCells;
varying vec4 vModelColor;
varying vec2 vMeshUv;
varying vec3 vRimN;
varying vec3 vRimV;
varying vec3 vObjPos;
uniform float uTime;
uniform float uMeshEmission;
uniform float uCutoff;
uniform sampler2D uTex;
uniform vec2 uGrid;
uniform vec4 uUvTileOffset;
uniform vec3 uUvRotScroll;
uniform sampler2D uModelTex;
uniform float uModelGrid;
uniform float uModel;
uniform vec4 uDissolve; // amount, start, softness, edge width
uniform vec3 uDissolveEdgeColor;
uniform float uRim;
uniform float uRimPower;
uniform vec3 uRimColor;
uniform float uDetail;
uniform float uDetailScale;
${COLOUR_GLSL}
${DETAIL_GLSL}
// Interpolated whole numbers arrive as 1.9999: round, or floor() picks a neighbouring cell in random pixels.
vec4 vfxSheetCell(float raw, vec2 at, vec2 dx, vec2 dy) {
  float cell = floor(raw + 0.5);
  vec2 origin = vec2(mod(cell, uGrid.x), uGrid.y - 1.0 - floor(cell / uGrid.x));
  return textureGrad(uTex, (origin + clamp(fract(at), 0.002, 0.998)) / uGrid, dx / uGrid, dy / uGrid);
}`;

/** Runs after three's own vertex colours: everything that decides the piece's colour and opacity. */
const SURFACE = /* glsl */ `
  vec3 vfxEdge = vec3(0.0);
  #ifdef VFX_MODEL
  if (uModel > 0.5) {
    diffuseColor.rgb *= vModelColor.rgb;
    if (vModelColor.a > -0.5) {
      vec2 mu = vec2(vMeshUv.x, 1.0 - vMeshUv.y), mc = vec2(floor(vModelColor.a + 0.5)), cell = vec2(mod(mc.x, uModelGrid), floor(mc.y / uModelGrid));
      vec4 mt = textureGrad(uModelTex, (cell + clamp(fract(mu), 0.002, 0.998)) / uModelGrid, dFdx(mu) / uModelGrid, dFdy(mu) / uModelGrid);
      diffuseColor *= mt;
    }
  }
  #endif
  #ifdef VFX_PICTURE
  {
    vec2 q = vMeshUv - 0.5;
    float c = cos(uUvRotScroll.x), s = sin(uUvRotScroll.x);
    vec2 g = vec2(c * q.x - s * q.y, s * q.x + c * q.y) * uUvTileOffset.xy + 0.5 + uUvTileOffset.zw + uUvRotScroll.yz * uTime;
    vec4 t = vfxSheetCell(vCells.x, g, dFdx(g), dFdy(g));
    if (vCells.z > 0.0) t = mix(t, vfxSheetCell(vCells.y, g, dFdx(g), dFdy(g)), vCells.z);
    diffuseColor *= t;
    diffuseColor.rgb = vfxHue(vfxGrade(diffuseColor.rgb), uHue);
  }
  #endif
  diffuseColor.a *= vLife.x;
  #ifdef VFX_DISSOLVE
  {
    // The noise is fixed to the object, so any shape burns away without needing a picture layout.
    float d = uDissolve.x * clamp((vLife.y - uDissolve.y) / max(1e-3, 1.0 - uDissolve.y), 0.0, 1.0);
    float m = clamp((vfxFbm(vObjPos * 5.0 + vLife.z * 19.0) - 0.2) / 0.6, 0.0, 1.0);
    float keep = d >= 0.999 ? 0.0 : d <= 0.0 ? 1.0 : smoothstep(d - uDissolve.z, d + uDissolve.z, m);
    if (uDissolve.w > 0.0 && d > 0.0) vfxEdge = uDissolveEdgeColor * (keep - smoothstep(d + uDissolve.w - uDissolve.z, d + uDissolve.w + uDissolve.z, m)) * 4.0;
    if (keep < 0.5) discard;
  }
  #endif
  #ifdef VFX_CUTOUT
  if (diffuseColor.a < uCutoff) discard;
  diffuseColor.a = 1.0;
  #endif
  if (diffuseColor.a < 0.004) discard;
`;

const DETAIL = /* glsl */ `
  float vfxH = vfxFbm(vObjPos * uDetailScale);
  float vfxGrain = vfxNoise(vObjPos * uDetailScale * 9.0);
  diffuseColor.rgb *= mix(1.0, clamp(0.25 + 1.3 * vfxH + 0.6 * (vfxGrain - 0.5), 0.15, 1.6), uDetail);`;

function patchShader(material: THREE.Material, uniforms: Uniforms, defines: string[], detail: boolean): void {
  const head = defines.map(d => `#define ${d}\n`).join('');
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = head + shader.vertexShader
      .replace('#include <common>', `#include <common>${VERTEX_HEAD}${defines.includes('VFX_BEND') ? BEND_GLSL : ''}`)
      .replace('void main() {', `void main() {
  vec3 vfxP = position, vfxN = normal;
  vObjPos = position; vMeshUv = uv; vLife = vfxLife; vCells = vfxCell; vModelColor = modelColor;
  #ifdef VFX_BEND
    // Bent at the proportions it is drawn at, then back to mesh units (normals scale the other way round).
    vfxP.y *= uBendShape.w; vfxN = normalize(vec3(vfxN.x, vfxN.y / uBendShape.w, vfxN.z));
    vfxBend(vfxP, vfxN, vfxLife.w, vfxBent);
    vfxP.y /= uBendShape.w; vfxN = normalize(vec3(vfxN.x, vfxN.y * uBendShape.w, vfxN.z));
  #endif`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n  objectNormal = vfxN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed = vfxP;')
      .replace('#include <project_vertex>', `#include <project_vertex>
  vec3 rimObjN = vfxN;
  #ifdef USE_INSTANCING
    rimObjN = mat3(instanceMatrix) * rimObjN;
  #endif
  vRimN = normalize(normalMatrix * rimObjN);
  vRimV = -mvPosition.xyz;`);
    // Rim: fresnel edge emission, colour x strength x (1 - |n.v|)^power, added before tone mapping (lit or unlit).
    let f = head + shader.fragmentShader
      .replace('#include <common>', `#include <common>${FRAGMENT_HEAD}`)
      .replace('#include <color_fragment>', `#include <color_fragment>${detail ? DETAIL : ''}${SURFACE}`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  #if defined(VFX_PICTURE) || defined(VFX_MODEL)\n    totalEmissiveRadiance = diffuseColor.rgb * uMeshEmission; // The picture itself glows, not a flat colour over it.\n  #endif')
      .replace('#include <tonemapping_fragment>', `gl_FragColor.rgb += vfxEdge;
  if (uRim > 0.0) gl_FragColor.rgb += uRimColor * uRim * pow(1.0 - abs(dot(normalize(vRimN), normalize(vRimV))), uRimPower);
#include <tonemapping_fragment>`);
    // Detail (lit only): object-space fBm bumps (perturbed normal), grain (albedo, above) and patchy roughness.
    if (detail) f = f
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = clamp(roughnessFactor * mix(1.0, 0.6 + 0.8 * vfxNoise(vObjPos * uDetailScale * 0.7 + 11.0), uDetail), 0.04, 1.0);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  normal = vfxPerturb(-vViewPosition, normal, vec2(dFdx(vfxH), dFdy(vfxH)) * uDetail * 14.0, faceDirection);`);
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => `mesh:${defines.join()}:${detail ? 1 : 0}`;
}

/** `time`: effect seconds, shared by every material that animates with the effect. */
export function meshMaterial(layer: MeshLayer, assets: PreviewAssets, time: { value: number }): THREE.Material {
  const color = new THREE.Color().setStyle(layer.color.srgb), additive = layer.blend === 'additive', surface = layer.surface, grade = layer.grade, uv = layer.uv, dissolve = layer.dissolve;
  const transparent = meshIsTransparent(layer), sheet = layer.sprite?.sheet, bend = layer.bend;
  // The included meshes are drawn with facets; a sheet and an imported model keep their own normals.
  const litOpts = { color, emissive: color.clone().multiplyScalar(layer.emission), roughness: layer.roughness ?? 0.75, metalness: layer.metalness ?? 0.05, flatShading: layer.mesh !== 'sheet' && !layer.meshAsset, transparent, opacity: layer.opacity };
  // 09 refraction (enhancement): a lit mesh with refraction becomes a transmissive physical material (what is behind bends through it).
  const material: THREE.Material = !additive && layer.lit
    ? (layer.refraction ? new THREE.MeshPhysicalMaterial({ ...litOpts, transmission: 1, ior: 1 + 0.06 * layer.refraction, thickness: 0.4 }) : new THREE.MeshStandardMaterial(litOpts))
    : new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(1 + layer.emission), transparent, opacity: layer.opacity, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: !additive });
  material.side = layer.faceMode === 'double' ? THREE.DoubleSide : layer.faceMode === 'back' ? THREE.BackSide : THREE.FrontSide;
  if (layer.depthTest === false) { material.depthTest = false; material.depthWrite = false; }
  if (material instanceof THREE.MeshStandardMaterial) {
    if (surface && surface.reflection > 0) { material.envMap = assets.environment(); material.envMapIntensity = surface.reflection; }
    if (layer.normalMap) material.normalMap = assets.data(layer.normalMap, false);
  }
  const uniforms: Uniforms = {
    uTime: time, uMeshEmission: { value: layer.emission }, uCutoff: { value: layer.alphaCutoff ?? 0.5 },
    uTex: { value: sheet ? assets.sprite(sheet.file) : null }, uGrid: { value: new THREE.Vector2(sheet?.columns ?? 1, sheet?.rows ?? 1) },
    uUvTileOffset: { value: new THREE.Vector4(...(uv?.tiling ?? [1, 1]), ...(uv?.offset ?? [0, 0])) }, uUvRotScroll: { value: new THREE.Vector3(uv?.rotation ?? 0, ...(uv?.scroll ?? [0, 0])) },
    uModel: { value: 0 }, uModelTex: { value: null }, uModelGrid: { value: 1 },
    uHue: { value: ((layer.hueShift ?? 0) * Math.PI) / 180 }, uDim: { value: 1 }, uGradeMode: { value: grade ? (grade.setHue ? 2 : 1) : 0 },
    uGrade: { value: new THREE.Vector4(grade ? (((grade.hue / 360) % 1) + 1) % 1 : 0, grade?.sGain ?? 1, grade?.sAdd ?? 0, grade?.vGain ?? 1) },
    uDissolve: { value: new THREE.Vector4(dissolve?.amount ?? 0, dissolve?.start ?? 0, dissolve?.softness ?? 0.08, dissolve?.edge ?? 0) }, uDissolveEdgeColor: { value: new THREE.Color().setStyle(dissolve?.edgeColor.srgb ?? '#ffb040') },
    uRim: { value: layer.rim?.strength ?? 0 }, uRimPower: { value: layer.rim?.power ?? 2 }, uRimColor: { value: new THREE.Color().setStyle(layer.rim?.color.srgb ?? '#ffffff') },
    uDetail: { value: surface?.detail ?? 0 }, uDetailScale: { value: surface?.detailScale ?? 4 },
    uBend: { value: new THREE.Vector4(bend?.flutter ?? 0, bend?.speed ?? 0, bend?.waves ?? 1, bend?.curl ?? 0) },
    uBendShape: { value: new THREE.Vector4(bend?.angle ?? 0, bend?.softness ?? 0, bend?.hold === 'front' ? 1 : 0, layer.scaleY ?? 1) }, uBendTime: time,
  };
  const defines = [...(bend ? ['VFX_BEND'] : []), ...(sheet ? ['VFX_PICTURE'] : []), ...(layer.modelColors ? ['VFX_MODEL'] : []), ...(dissolve ? ['VFX_DISSOLVE'] : []), ...(layer.blend === 'cutout' ? ['VFX_CUTOUT'] : [])];
  material.userData.vfx = { uniforms } satisfies MeshMaterialState;
  patchShader(material, uniforms, defines, material instanceof THREE.MeshStandardMaterial && (surface?.detail ?? 0) > 0);
  return material;
}

/** An imported model's pictures, once its file has been read. */
export function showModelColours(material: THREE.Material, model: ModelColours | undefined): void {
  const u = (material.userData.vfx as MeshMaterialState).uniforms;
  u.uModel.value = model ? 1 : 0;
  if (model) { u.uModelTex.value = model.atlas; u.uModelGrid.value = model.grid; }
}

/** Colour, emission and opacity while they are keyframed. */
export function setMeshColour(material: THREE.Material, srgb: string, emission: number): void {
  const m = material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial;
  m.color.setStyle(srgb);
  if (m instanceof THREE.MeshStandardMaterial) m.emissive.copy(m.color).multiplyScalar(emission);
  else m.color.multiplyScalar(1 + emission);
  (material.userData.vfx as MeshMaterialState).uniforms.uMeshEmission.value = emission;
}
