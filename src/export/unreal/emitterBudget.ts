// Keeps one Niagara system small enough to import. Every sprite emitter, light, particle trail and every held ribbon shape
// (a baked mesh slice) becomes its own Niagara emitter, and all of them compile together: a slash crescent asked for 207
// and its shader compiler passed 37 GB of memory (2026-12-23). Effects inside the budget are left exactly as they are.
import type { UeParticleTrail, UeRibbon, UeRibbonStyle, UnrealEffect } from './types.ts';
import { headTrailRibbon } from '../headTrail.ts';
import { softEdge } from '../softEdge.ts';
import { holdShapes, pathsOf, shapeStarts } from './heldShapes.ts';

/** Most Niagara emitters one exported effect may ask for. Measured: 48 import in 1.2 min and 5.3 GB, 74 in 3.5 min and
 *  9.2 GB; 50 is the Arcane helix, approved as it is. */
export const UE_MAX_EMITTERS = 50;
/** The importer's own limit of baked shapes per ribbon layer (MaxRibbonSlices). */
export const UE_MAX_SLICES = 24;
/** The same for a layer with `styles` (MaxMergedSlices). */
export const UE_MAX_MERGED_SLICES = 48;
/** Fewer held shapes than this no longer read as movement; a layer keeps them even when that passes the budget. */
const MIN_SLICES = 4;

type Frame = UeRibbon['frames'][number];

/** Baked shapes the importer makes of a layer: one per shape it takes, up to its limit (BuildRibbonSlices). */
export function ribbonSlices(r: UeRibbon): number {
  const most = r.styles ? UE_MAX_MERGED_SLICES : UE_MAX_SLICES;
  return Math.min(most, r.maxSlices ?? most, shapeStarts(r).length);
}

/** Drawn with its picture; a sheet with a crossSection is drawn as that line instead (as the importer does). */
const showsPicture = (r: UeRibbon): boolean => !!r.textureFile && !r.crossSection;
const layersOf = (e: UnrealEffect): UeRibbon[] => [...e.ribbons, ...(e.trailRibbons ?? [])];
const singles = (e: UnrealEffect): number => e.emitters.length + (e.flashEmitters?.length ?? 0) + e.lights.length + (e.trails?.length ?? 0) + (e.bodies?.length ?? 0);
export const ueEmitterCount = (e: UnrealEffect): number => singles(e) + layersOf(e).reduce((n, r) => n + ribbonSlices(r), 0);

/** All layers of one blend mode in one: one mesh per moment, each path in its own style. A mesh draws its strips in the
 *  order they are written, so the editor's draw order holds inside it. */
function mergeLayers(layers: UeRibbon[]): UeRibbon {
  if (layers.length === 1) return layers[0];
  const g = [...layers].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const styles: UeRibbonStyle[] = [], index = new Map<string, number>();
  const styleOf = g.map(({ color, emission, crossSection, endFade }) => {
    const style: UeRibbonStyle = { color, ...(emission ? { emission } : {}), ...(crossSection ? { crossSection } : {}), ...(endFade ? { endFade } : {}) }, key = JSON.stringify(style);
    if (!index.has(key)) index.set(key, styles.push(style) - 1);
    return index.get(key)!;
  });
  const ticks = [...new Set(g.flatMap(r => r.frames.map(f => f.tick)))].sort((a, b) => a - b), next = g.map(() => 0);
  const frames = ticks.map((tick): Frame => {
    const paths = g.flatMap((r, i) => {
      while (next[i] < r.frames.length && r.frames[next[i]].tick <= tick) next[i]++;
      return next[i] ? pathsOf(r.frames[next[i] - 1]).map(({ points, alpha }) => ({ points, alpha, style: styleOf[i] })) : [];
    });
    return { tick, points: paths[0]?.points ?? [], paths };
  });
  return {
    name: `${g[0].name}_all`, ...(g.some(r => r.order !== undefined) ? { order: g[g.length - 1].order ?? 0 } : {}),
    color: styles[0].color, blend: g[0].blend, widthCm: Math.max(...g.map(r => r.widthCm)), styles, frames,
  };
}

/** Trails behind one moving head (the blades of a slash) as ribbon layers, which then merge; the rest stay native. */
function bakeTrails(e: UnrealEffect): { trails: UeParticleTrail[]; baked: UeRibbon[] } {
  const trails: UeParticleTrail[] = [], baked: UeRibbon[] = [];
  for (const t of e.trails ?? []) {
    const r = !t.textureFile ? headTrailRibbon(t, e.durationTicks) : null;
    if (!r) { trails.push(t); continue; }
    // The importer fades both ends of a strip and knows no keepHead; the tail's taper is already in the point widths.
    const { keepHead: _k, ...rest } = r;
    baked.push({ ...rest, endFade: 0, ...(r.softness ? { crossSection: softEdge(r.softness) } : {}) });
  }
  return { trails, baked };
}

export function fitEmitterBudget(e: UnrealEffect, budget = UE_MAX_EMITTERS): UnrealEffect {
  const before = ueEmitterCount(e);
  if (before <= budget) return e;
  const { trails, baked } = bakeTrails(e);
  const { trails: _t, trailRibbons: _r, ...rest } = e;
  const layers = [...layersOf(e), ...baked], pictures = layers.filter(showsPicture), plain = layers.filter(r => !showsPicture(r)), blends = [...new Set(plain.map(r => r.blend))];
  const fitted: UnrealEffect = { ...rest, ribbons: [...blends.map(b => mergeLayers(plain.filter(r => r.blend === b))), ...pictures], ...(trails.length ? { trails } : {}) };
  const shapes = fitted.ribbons.map(ribbonSlices), room = budget - singles(fitted);
  let each = UE_MAX_MERGED_SLICES;
  while (each > MIN_SLICES && shapes.reduce((n, s) => n + Math.min(s, each), 0) > room) each--;
  fitted.ribbons = fitted.ribbons.map((r, i) => (shapes[i] > each ? { ...holdShapes(r, each), maxSlices: each } : r));
  return {
    ...fitted, report: [...e.report, {
      level: 'approximated', item: 'ribbons', only: 'unreal',
      message: `This effect would need ${before} Niagara emitters, more than Unreal can compile in reasonable memory: beams and trails share one layer per blend mode, which steps through up to ${each} held shapes (${ueEmitterCount(fitted)} emitters). Needs the importer plugin of this version or newer.`,
    }],
  };
}
