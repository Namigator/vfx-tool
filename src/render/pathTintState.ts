// Colour by path at draw time: what a rider's own colour becomes while it turns toward its path's colour. Shared by
// sprites, trails, lights (PreviewViewport) and meshes (MeshLayers).
import type { ColorValue, GradientValue, Vec3 } from '../model/types.ts';
import { linearOf, pathTintAmount, type PathTint } from '../graph/pathColor.ts';
import { compileLifeGradient, type LifeGradientSampler } from './billboardLife.ts';

/** Colour by path / colour over window, resolved once per layer: the layer colour and each path colour in linear RGB. */
export type TintState = { base: Vec3; paths?: Vec3[]; cow?: LifeGradientSampler };

export function tintStateOf(color: { srgb: string }, pathTint?: PathTint, cow?: GradientValue): { tint?: TintState } {
  if (!pathTint && !cow) return {};
  return { tint: { base: linearOf(color as ColorValue), ...(pathTint ? { paths: pathTint.colors.map(linearOf) } : {}), ...(cow ? { cow: compileLifeGradient(cow) } : {}) } };
}

/** `own` (linear) blended toward the path colour of `track` (scaled by `bright`, the rider's own brightness). */
export function tintTarget(own: Vec3, ts: TintState, pt: PathTint | undefined, track: number, tick: number, bright = 1): Vec3 {
  if (!pt || !ts.paths?.length) return own;
  const k = pathTintAmount(pt, track, tick);
  if (k <= 0) return own;
  const p = ts.paths[Math.min(track, ts.paths.length - 1)];
  return [own[0] + (p[0] * bright - own[0]) * k, own[1] + (p[1] * bright - own[1]) * k, own[2] + (p[2] * bright - own[2]) * k];
}
