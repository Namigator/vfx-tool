// What compileParticlePreview (toParticles.ts) hands to the preview, the exporters and the MCP tools: particle systems plus
// the layers that draw them. Types and limits only.
import type { FlipbookMode, SpriteSheet } from '../assets/spriteLibrary.ts';
import type { ColorValue, CurveValue, GradientValue, Vec3 } from '../model/types.ts';
import type { MovingPoint } from '../runtime/movingPoint.ts';
import type { Spanned } from '../runtime/spans.ts';
import type { DescriptorTrack, ParticleEmitterDescriptor } from '../runtime/particles.ts';
import type { MeshBend } from '../render/meshBend.ts';
import type { MeshOrientation } from '../runtime/meshPose.ts';
import type { LayerAnimation } from './keyframes.ts';
import type { BuiltinMesh } from './meshKinds.ts';
import type { PathTint } from './pathColor.ts';
import type { StripPicture } from './pathPlan.ts';
import type { ColorGrade } from './recolor.ts';

export type ParticlePreviewSystem = { id: string; descriptor: ParticleEmitterDescriptor };
export type ParticlePreviewLayer = {
  /** BillboardRenderer node ID. */
  nodeId: string;
  /** Material Colour shift in degrees (0 = unchanged); the shader rotates the final colour. */
  hueShift?: number;
  /** Material per-part colour grade (recolorFrom → recolorTo), applied by the shader before hueShift. */
  grade?: ColorGrade;
  /** Keyframed knobs: per-tick values of opacity/emission/hueShift/colour (keyframes.ts). */
  animation?: LayerAnimation;
  /** Material depthTest off: drawn over solid objects. Absent = on. */
  depthTest?: false;
  /** Material ground fade height in world meters (0 = off). */
  groundFade?: number;
  /** 09 dissolve over life (amount 0 = off). */
  dissolve?: { amount: number; start: number; softness: number; edge: number; edgeColor: ColorValue };
  /** 10 imported noise-role texture replacing the included dissolve noise (viewport file). */
  noiseTexture?: string;
  /** 09 UV ops on textured billboards (tiling, offset, rotation, scroll per second); absent = identity. */
  uv?: { tiling: [number, number]; offset: [number, number]; rotation: number; scroll: [number, number] };
  /** 09 radial sprite rim (strength 0 = off). */
  rim?: { strength: number; color: ColorValue; power: number };
  systemId: string;
  /** InitialProperties.color × Material.tint, multiplied in linear RGB, returned as encoded sRGB; alpha multiplied. */
  color: ColorValue;
  opacity: number;
  emission: number;
  blend: 'normal' | 'additive' | 'cutout';
  alphaCutoff: number;
  renderOrderOffset: number;
  /** Index of this sink's first connection among root EffectOutput.visual connections (shared with ribbon layers). */
  visualOrder: number;
  /** Validated normalized-age size multiplier, y in [0,20]; sample with render/billboardLife.ts. */
  sizeOverLife: CurveValue;
  /** Validated normalized-age opacity multiplier, y in [0,1]. */
  opacityOverLife: CurveValue;
  /** Colour × alpha multiplier over normalized age; document validation owns stop rules. */
  colorOverLife: GradientValue;
  /** OverLife spin-speed multiplier across the life (absent = constant angular velocity). */
  spinOverLife?: CurveValue;
  alignment: 'camera' | 'velocity' | 'worldAxis';
  /** Unit normal the quad faces for worldAxis alignment. */
  worldAxis: Vec3;
  /** Quad length multiplier along its local up axis (velocity direction when velocity-aligned). */
  stretchRatio: number;
  /** Particle position along the stretch axis: 0 trailing end, 1 leading tip. */
  pivot: number;
  /** Present for SpriteTextured materials: the library sheet and how cells are chosen. */
  sprite?: { sheet: SpriteSheet; mode: FlipbookMode; fps: number; randomStart: boolean; variant: number; loop?: false; crossfade?: true };
  /** Riding a PathFollower with Colour by path: each particle turns toward its path's colour (particle.track). */
  pathTint?: PathTint;
};
/** 05 ParticleTrail sink: ribbon trails behind one particle system's particles. */
export type ParticleTrailLayer = StripPicture & {
  nodeId: string; systemId: string; historyTicks: number; maxPoints: number; width: number; endFade: number;
  color: ColorValue; opacity: number; emission: number; blend: 'normal' | 'additive' | 'cutout'; alphaCutoff: number; hueShift?: number; grade?: ColorGrade; depthTest?: false; animation?: LayerAnimation;
  renderOrderOffset: number; visualOrder: number;
  /** Riding a PathFollower with Colour by path: each trail turns toward its path's colour. */
  pathTint?: PathTint;
  /** MotionTrail Colour over window (multiplies the colour; absent = white), over each stretch of `window`. */
  colorOverWindow?: GradientValue; window?: Spanned;
  /** MotionTrail Width over trail (absent = constant), 0 = tail to 1 = head. */
  widthOverTrail?: CurveValue;
  /** MotionTrail Spiral (render/trailSpiral.ts); absent when Spiral radius is 0. */
  spiral?: { radius: number; turns: number; spin: number; phase: number; radiusOverTrail?: CurveValue };
};
/** 05 PointLight: lights the preview ground over its window. */
export type PointLightLayer = Spanned & {
  /** Keyframed knobs: per-tick intensity/range/colour (keyframes.ts). */
  animation?: LayerAnimation;
  nodeId: string; position: Vec3; color: ColorValue; intensity: number; range: number;
  /** Moving light (PathFollower anchor): world position per tick from startTick, clamped. */
  track?: { startTick: number; positions: Vec3[] };
  intensityOverWindow: CurveValue; flicker: number; flickerRate: number; seed: number;
  /** Colour over window (multiplies the colour; absent = white). */
  colorOverWindow?: GradientValue;
  /** Riding path `pathTrack` of a PathFollower with Colour by path. */
  pathTint?: PathTint; pathTrack?: number;
};
/** 05 MeshRenderer: instanced built-in mesh per particle. */
export type MeshLayer = {
  /** Keyframed knobs: per-tick opacity/emission/colour (keyframes.ts). */
  animation?: LayerAnimation;
  nodeId: string; systemId: string; mesh: BuiltinMesh; scale: number;
  /** Imported GLB (byte SHA-256) replacing `mesh` when present. */
  meshAsset?: string;
  /** Imported GLB sizing: fitted to ≈1 m, or its real size = file units × importScale meters. */
  meshAssetSize?: { mode: 'fit' | 'real'; importScale: number };
  /** Draw an imported GLB with its own colours and pictures (multiplied by the material's). */
  modelColors?: true;
  /** runtime/meshPose.ts. fixed: +Y along `direction`, or at `aimAt` while riding a path or aiming at something that moves (PropMesh; one point, or one moving point per path). path: turned with the path it rides. */
  orientation: MeshOrientation; direction?: Vec3; aimAt?: Vec3 | MovingPoint[]; lit: boolean;
  /** Riding props: the mesh sits this fraction of its length ahead (+) or behind (-) of the path point. */
  shiftY?: number;
  /** Paper / cloth bending (render/meshBend.ts); absent = rigid. */
  bend?: MeshBend;
  /** How much of the bend shows over life, 0..1; absent = all of it. */
  bendOverLife?: CurveValue;
  /** The material's picture on the mesh UVs, how its cells play, and its UV settings. Colours are then graded in the shader (grade, hueShift), not baked. */
  sprite?: ParticlePreviewLayer['sprite']; uv?: ParticlePreviewLayer['uv']; grade?: ColorGrade; hueShift?: number; alphaCutoff?: number;
  /** Burns away through a noise fixed to the object (09 dissolve). */
  dissolve?: ParticlePreviewLayer['dissolve'];
  /** Opacity multiplier over life, on top of the alpha of colorOverLife; absent = 1. */
  opacityOverLife?: CurveValue;
  /** Riding a PathFollower with Colour by path. */
  pathTint?: PathTint;
  /** Height stretch, pivot and upright lean; lit-material roughness/metalness. */
  scaleY?: number; pivot?: 'center' | 'base'; tilt?: number; roughness?: number; metalness?: number;
  /** 09 rim: fresnel edge emission (strength 0 = off). */
  rim?: { strength: number; color: ColorValue; power: number };
  /** 09 surface: environment reflection, procedural bump/grain detail and per-piece colour variation (all 0 = off). */
  surface?: { reflection: number; detail: number; detailScale: number; variation: number };
  /** 10 imported normal-role texture on lit meshes (viewport file). */
  normalMap?: string;
  color: ColorValue; opacity: number; emission: number; blend: 'normal' | 'additive' | 'cutout';
  sizeOverLife: CurveValue; colorOverLife: GradientValue; renderOrderOffset: number; visualOrder: number; spinOverLife?: CurveValue;
  /** 09 Material faces / depth test / refraction (enhancement, lit meshes); absent = front, on, none. */
  faceMode?: 'back' | 'double'; depthTest?: false; refraction?: number;
};
/** Whether a mesh layer can be see-through at some moment, so it must be blended (and drawn far to near). */
export function meshIsTransparent(l: MeshLayer): boolean {
  if (l.blend === 'cutout') return false;
  return l.blend === 'additive' || l.opacity < 1 || l.color.alpha < 1 || !!l.sprite || !!l.opacityOverLife || l.colorOverLife.stops.some(s => s.color.alpha < 1)
    || !!l.animation?.numbers.some(t => t.path[0] === 'opacity' || t.path.includes('alpha'));
}
/** 05 presentation: screen flashes and camera impulses at event ticks (preview-only, reduced-motion aware). */
export type PresentationPlan = {
  flashes: { nodeId: string; tick: number; durationTicks: number; color: ColorValue; alpha: number }[];
  impulses: { nodeId: string; tick: number; durationTicks: number; translation: number; rotation: number; seed: number }[];
};
export type ParticlePreviewPlan = {
  durationTicks: number;
  /** One per distinct particle chain, in first-use order of layers. */
  systems: ParticlePreviewSystem[];
  /** In root EffectOutput.visual connection order. */
  layers: ParticlePreviewLayer[];
  /** ParticleTrail sinks, in root EffectOutput.visual connection order. */
  trails: ParticleTrailLayer[];
  lights: PointLightLayer[];
  meshes: MeshLayer[];
  presentation: PresentationPlan;
  particleBudget?: number;
  /** Every enabled PathFollower's resolved travel (shown next to the knobs: distance, ticks, actual speed). */
  followers: FollowerTravel[];
};

export type FollowerTravel = {
  nodeId: string; startTick: number; travelTicks: number; lengthMeters: number; speedMode: boolean;
  /** How many paths it walks (travelTicks / lengthMeters describe the first). */
  pathCount: number;
  /** Per path, in path order: travel ticks and length in metres. */
  travels: number[]; lengths: number[];
  /** The tick each flight starts: one, or one per opening of a repeating window. */
  flights: number[];
};

/** The renderers compileParticlePreview draws; ribbons and rings belong to compilePathPreview. */
export const PARTICLE_SINKS = ['BillboardRenderer', 'SpriteRenderer', 'MeshRenderer', 'PropMesh', 'ParticleTrail', 'MotionTrail', 'PointLight'] as const;
export type ParticleSink = typeof PARTICLE_SINKS[number];

export const MAX_ACTIVE_LIGHTS = 8;
export const DEFAULT_PREVIEW_SIZE = { min: 0.08, max: 0.16 } as const;

export type ParticlePreviewOptions = {
  /**
   * Set only when the caller has separately compiled and validated the root EffectOutput.audio graph
   * (e.g. with the audio compiler) and will act on its result. The visual compile then ignores the
   * root audio edge instead of reporting it; it never validates audio itself. Default false.
   * Presentation connections are errors regardless.
   */
  audioHandled?: boolean;
  /**
   * Set only when the caller also compiles RibbonRenderer sinks (compilePathPreview) and draws them. The
   * point compile then skips root RibbonRenderer sinks instead of reporting them. Default false.
   */
  ribbonsHandled?: boolean;
  /** Compile only the particle chain ending at this node (ParticlePaths input) and return it as the single system; no layers. */
  probeParticles?: string;
  /** Keyframed knobs (set by keyframes.ts): tracks attached to the descriptor of each emitter id. */
  descriptorTracks?: ReadonlyMap<string, DescriptorTrack[]>;
  /** Keyframed knobs: node parameter values over time (`nodeId|param` → keys), read where a value is taken per event (child emission). */
  nodeParamTracks?: ReadonlyMap<string, [number, number][]>;
};
