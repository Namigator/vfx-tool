// The material of a strip (ribbon, ring or trail) with its picture. Interface: stripMaterial(look, assets, time, fadeHead).
import * as THREE from 'three';
import type { ParticleTrailLayer } from '../graph/toParticles.ts';
import type { PathPreviewLayer } from '../graph/toPaths.ts';
import type { PreviewAssets } from './previewAssets.ts';
import { materialFor } from './previewMaterials.ts';
import { RIBBON_FRAGMENT, RIBBON_VERTEX } from './previewShaders.ts';
import { DEFAULT_RIBBON_END_FADE, ribbonSoftness } from './RibbonGeometry.ts';

type StripLook = Pick<ParticleTrailLayer, 'color' | 'opacity' | 'emission' | 'blend' | 'alphaCutoff' | 'hueShift' | 'grade' | 'depthTest' | 'sprite' | 'uvAnim'>
  & Partial<Pick<PathPreviewLayer, 'uvMode' | 'uvTileLength' | 'liquid' | 'endFade'>>;

/** `time`: effect seconds, shared. `fadeHead`: false on trails, whose newest end stays full. */
export function stripMaterial(look: StripLook, assets: PreviewAssets, time: { value: number }, fadeHead: boolean): THREE.ShaderMaterial {
  const material = materialFor(RIBBON_VERTEX, RIBBON_FRAGMENT, look), sheet = look.sprite?.sheet, move = look.uvAnim;
  material.side = THREE.DoubleSide; // Camera-facing strips can wind either way.
  Object.assign(material.uniforms, {
    uSoftness: { value: ribbonSoftness(look.blend) }, uEndFade: { value: look.endFade ?? DEFAULT_RIBBON_END_FADE }, uFadeHead: { value: fadeHead ? 1 : 0 },
    uUseTex: { value: sheet ? 1 : 0 }, uTex: { value: sheet ? assets.sprite(sheet.file) : null }, uGrid: { value: new THREE.Vector2(sheet?.columns ?? 1, sheet?.rows ?? 1) }, uVariant: { value: look.sprite?.variant ?? -1 },
    uTile: { value: look.uvMode === 'tile' ? look.uvTileLength : 0 }, uScroll: { value: new THREE.Vector2(...(move?.scroll ?? [0, 0])) }, uDistort: { value: move?.distort ?? 0 },
    uTime: time, uNoise: { value: move?.distort ? assets.noise() : null }, uLiquid: { value: look.liquid ?? 0 },
  });
  return material;
}
