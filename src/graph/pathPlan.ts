// What compilePathPreview (toPaths.ts) hands to the preview, the exporters and the MCP tools: ribbon layers with their
// geometry at one tick. Types and limits only.
import type { SpriteSheet } from '../assets/spriteLibrary.ts';
import type { ColorValue, CurveValue } from '../model/types.ts';
import type { PathData } from '../runtime/paths.ts';
import type { Spanned } from '../runtime/spans.ts';
import type { ColorGrade } from './recolor.ts';

/** A picture on a strip (SpriteTextured material): u along it, v across; one cell per strip, picked by its id when variant < 0. */
export type StripPicture = {
  sprite?: { sheet: SpriteSheet; variant: number };
  /** 09 UV animation: scroll (UV/s) and noise distortion amplitude. */
  uvAnim?: { scroll: [number, number]; distort: number };
};

export type PathPreviewLayer = StripPicture & {
  /** RibbonRenderer node ID. */
  nodeId: string;
  /** When it is visible; null when the window Schedule is disabled. */
  window: Spanned | null;
  active: boolean;
  /** World-space paths at effectTick; empty when inactive. Consumers skip paths with < 2 points. */
  paths: PathData[];
  /** Meters, root scale applied. Per-path PathData.widthScale multiplies it. */
  width: number;
  widthOverPath: CurveValue;
  /** Fraction (0..0.5) of each path's arc length over which both ends taper and fade. */
  endFade: number;
  uvMode: 'stretch' | 'tile';
  uvTileLength: number;
  orientation: 'camera' | 'parallelTransport';
  renderOrderOffset: number;
  /** Index of this sink's first connection among root EffectOutput.visual connections (shared with particle layers). */
  visualOrder: number;
  /** Material.tint as encoded sRGB. */
  color: ColorValue;
  opacity: number;
  emission: number;
  blend: 'normal' | 'additive' | 'cutout';
  alphaCutoff: number;
  /** 09 liquid (0..1): clear core, lit edges and flowing highlights; 0 = solid. */
  liquid: number;
  /** Material Colour shift in degrees (0 = unchanged). */
  hueShift: number;
  /** Material per-part colour grade (recolorFrom → recolorTo); absent = off. */
  grade?: ColorGrade;
  /** Material depth test off: drawn over solid objects. Absent = on. */
  depthTest?: false;
};
export type PathPreviewPlan = {
  durationTicks: number;
  effectTick: number;
  /** Set only for a `probe` compile. */
  probe?: PathData[];
  /** In root EffectOutput.visual connection order. */
  layers: PathPreviewLayer[];
};

/**
 * Work budget of one compile (plan15-style caps). Paths/points are counted over evaluated path node
 * outputs; points are also counted separately over the world-space copies emitted by active layers.
 */
export const MAX_PREVIEW_PATHS = 256; // 15 hard limit: individual paths per tick (vertices per path are capped by MAX_PATH_SAMPLES = 128).
export const MAX_PREVIEW_POINTS = 262144;

export type PathPreviewOptions = {
  /**
   * Set only when the caller has separately compiled and validated the root EffectOutput.audio graph
   * (e.g. with the audio compiler) and will act on its result. The visual compile then ignores the
   * root audio edge instead of reporting it; it never validates audio itself. Default false.
   * Presentation connections are errors regardless.
   */
  audioHandled?: boolean;
  /** Evaluate only this node output (world space) and return it as `probe`; sinks are not compiled. */
  probe?: { nodeId: string; port: string };
};
