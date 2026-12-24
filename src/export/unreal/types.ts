// Unreal (Niagara) exporter IR: the intermediate representation between the compiled preview plans
// (graph/toParticles.ts, graph/toPaths.ts — the same plans the Roblox exporter reads) and a UE5 Niagara import.
//
// Units and axes (state explicit per task): the tool authors in METRES, seconds, right-handed, +Y up
// (src/export/roblox/types.ts documents the same source convention). Unreal Engine uses CENTIMETRES, seconds,
// LEFT-handed, +Z up (X forward, Y right). The conversion used everywhere in this exporter is the same swap
// Unreal's own FBX/glTF importers use for a right-handed Y-up source:
//   ue.X = src.X * 100
//   ue.Y = src.Z * 100
//   ue.Z = src.Y * 100      (our up -> Unreal's up)
// i.e. keep X, swap Y and Z, scale metres -> centimetres by 100. Swapping two axes turns a right-handed frame into
// a left-handed one, which is exactly the handedness flip Unreal expects, so a positively-wound authored shape keeps
// its winding in Unreal. The one place this matters beyond position/size is *signed rotation about a single axis*
// (a vortex force's spin, ribbon twist): the flip is a reflection, so a cross product with our axis changes sign. The
// format keeps the authored numbers; whoever computes the swirl in Unreal's axes negates its tangential part (the
// plugin's VfxForces.cpp, unity/fromUnreal.ts). Everything else (position, velocity direction,
// size, colour, curves) is convention-free and needs no caveat.
//
// Unlike Roblox, Niagara has few hard limits (no 20-key sequence cap, no beam-segment budget), so curves keep their
// full key set and nothing is thinned for a runtime budget; approximations here are about ENGINE FEATURE MAPPING
// (which stock Niagara module covers a given VFX Studio behaviour), not a runtime ceiling.

import type { Body } from '../bodies.ts';
import type { ImportedTextures } from '../importedTextures.ts';
import type { SharedReportItem } from '../report.ts';
import type { ShakeTrack } from '../../graph/cameraShake.ts';

export const CM_PER_METER = 100;
export type Vec3 = [number, number, number];
/** src (metres, Y-up, right-handed) -> Unreal (centimetres, Z-up, left-handed). See file header for the mapping. */
export const toUe = (p: readonly number[]): Vec3 => [p[0] * CM_PER_METER, p[2] * CM_PER_METER, p[1] * CM_PER_METER];
/** Direction/size vectors use the same axis swap but no translation (already relative). */
export const toUeDir = (p: readonly number[]): Vec3 => [p[0], p[2], p[1]];

/** A curve key: normalized life time 0..1 -> value (and, for colour, srgb 0..1 channels). */
export type UeFloatKey = { t: number; v: number };
export type UeColorKey = { t: number; r: number; g: number; b: number; a: number };
/** Sparse step track: the value holds from its tick until the next entry (60 ticks/s, same as the source). */
export type UeStepTrack = [tick: number, value: number][];
/** A position (cm) or unit direction over effect time: changed ticks only, linear between them, held at both ends. */
export type UePointTrack = [tick: number, value: Vec3][];

export type UeSpawnShape =
  | { kind: 'point' }
  | { kind: 'sphere'; radiusCm: number }
  | { kind: 'box'; extentsCm: Vec3 }
  | { kind: 'cone'; angleDeg: number; radiusCm: number }
  | { kind: 'disc'; radiusCm: number }
  | { kind: 'cylinder'; radiusCm: number; heightCm: number };

export type UeFlipbook = {
  columns: number;
  rows: number;
  /** Frames per second; 0 = a single random static cell per particle (SubImageIndex set once at spawn). */
  fps: number;
  loop: boolean;
  randomStartFrame: boolean;
  /** The authored cell for a static (fps 0) sheet when the effect picks one (variant), else absent. */
  startFrame?: number;
  /** Authored static variant cell (-1 = random). Variant atlases never animate in the editor. */
  variantFrame?: number;
};

export type UeBlendMode = 'additive' | 'translucent' | 'opaque';
export type UeAlignment = 'camera' | 'velocity' | 'worldUpCameraFacing';

/** One Niagara emitter: rate/bursts/shape/forces/renderer — engine-agnostic until the plugin maps it onto a template. */
export type UeEmitter = {
  name: string;
  /** Best-effort choice of stock engine emitter template to start from (the plugin may pick a different one if the chosen template lacks a needed module; see report). */
  suggestedTemplate: 'Fountain' | 'SimpleSpriteBurst' | 'Minimal' | 'Ribbon' | 'Light';
  /** Place in the editor's draw order, 0 = drawn first (absent = every layer shares one place). */
  order?: number;
  /** Local-space spawn origin at tick 0, relative to the effect origin (Source anchor), Unreal cm. */
  position: Vec3;
  /** Spawn axis (unit vector), Unreal space. */
  direction: Vec3;
  shape: UeSpawnShape;
  /** Particles per second over time (sparse step track; 0 = off). */
  rateOverTime: UeStepTrack;
  bursts: { tick: number; count: number; positionCm?: Vec3 }[];
  lifetimeSecMin: number;
  lifetimeSecMax: number;
  speedCmSMin: number;
  speedCmSMax: number;
  /** cm/s^2, Unreal space (gravity + constant acceleration forces combined). */
  acceleration: Vec3;
  /** Drag module coefficient (1/s), speed halves every ln(2)/drag seconds — same convention as our runtime drag. */
  drag: number;
  /** Curl Noise Force (Niagara keeps this unlike Roblox): amplitude cm/s^2 and frequency. Undefined = no noise. */
  noise?: { amplitudeCmS2: number; frequency: number };
  /** Point Attraction Force. Undefined = none. */
  attract?: { positionCm: Vec3; /** the point while it moves, sparse */ track?: UePointTrack; strengthCmS2: number; /** pull eases inside this radius */ softRadiusCm?: number; /** particles reaching it die (0 = never) */ killRadiusCm?: number };
  /** Vortex/curl around an axis through `positionCm`. Undefined = none. See header re: sign convention under the axis flip. */
  vortex?: { positionCm: Vec3; axis: Vec3; /** centre / unit axis while they move, sparse */ track?: UePointTrack; axisTrack?: UePointTrack; strengthCmS2: number; /** pull toward the axis */ inwardCmS2?: number; /** e-folding distance of the swirl */ falloffCm?: number };
  /** A path that carries each particle along: how far from its birthplace at time t, on top of its own motion. t runs 0..1 over `seconds`, or over the particle's own life when `seconds` is 0. */
  flow?: { seconds: number; keys: [t: number, offsetCm: Vec3][] };
  /** Ground collision (Niagara "Collision" module). groundZCm = the floor (world height 0) relative to the effect origin (the Source anchor), i.e. minus the Source height. */
  groundCollision?: { groundZCm: number; restitution: number; mode: 'bounce' | 'kill' | 'stop' };
  /** Strength multiplier over effect time of a force above ('gravity' = acceleration), absent = constant. */
  forceGain?: { [force in 'gravity' | 'drag' | 'noise' | 'attract' | 'vortex']?: UeStepTrack };
  /** Height over the floor inside which a sprite fades out (editor Material ground fade). */
  groundFadeCm?: number;
  /** false = drawn over solid objects. */
  depthTest?: false;
  /** Multiplier of the angular velocity over the particle's life (absent = constant spin). */
  spinOverLife?: UeFloatKey[];
  sizeCmMin: number;
  sizeCmMax: number;
  sizeOverLife: UeFloatKey[];
  colorOverLife: UeColorKey[];
  /** 1 = opaque particle, fades toward 0 -> transparent (i.e. alpha, NOT Roblox's inverted Transparency). */
  opacityOverLife: UeFloatKey[];
  spinDegMin: number;
  spinDegMax: number;
  angularVelocityDegSMin: number;
  angularVelocityDegSMax: number;
  alignment: UeAlignment;
  /** Flat quads (editor worldAxis): the unit normal the quad faces, Unreal space ([0,0,1] = lying on the ground). */
  facingAxis?: Vec3;
  /** Velocity-aligned stretch ratio (>1 = stretched along travel direction); 1 = no stretch. */
  stretchRatio: number;
  /** Where the particle sits along a stretched sprite: 0 trailing end, 1 leading tip (editor default 0.5 = centred). */
  pivot?: number;
  blend: UeBlendMode;
  /** Material emission: colour x (1 + emission) in the editor (HDR brightness; engines map it to tint/intensity). */
  emission?: number;
  /** Library sprite sheet file (for texture import), absent = default engine particle sprite. */
  textureFile?: string;
  flipbook?: UeFlipbook;
  /** Emitter loops forever vs plays once (matches the system-level loop option; kept per-emitter for clarity). */
  loop: boolean;
  /** Moving spawn origin (projectiles / event-born): position per tick, Unreal cm, sparse (changed ticks only). */
  sourceTrack?: [tick: number, positionCm: Vec3][];
  attachToSource?: boolean;
  /** Emitter axis follows the sourceTrack motion each tick (editor Emitter axisMode motionForward / motionBackward). */
  followMotion?: 'forward' | 'backward';
  /** Aiming at or from something that moves: the unit emission axis per tick, sparse (absent = `direction` throughout). */
  axisTrack?: UePointTrack;
};

/** Ribbon/beam layer (lightning, streams): Niagara Ribbon renderer fed by a per-tick point-cloud data interface. */
export type UeRibbon = {
  name: string;
  /** Place in the editor's draw order, 0 = drawn first (absent = every layer shares one place). */
  order?: number;
  color: UeColorKey; // constant colour (time-varying handled via frames' own alpha/width, like Roblox beams)
  blend: UeBlendMode;
  /** Colour x (1 + emission) in the editor. */
  emission?: number;
  textureFile?: string;
  widthCm: number;
  /** Fraction (0..0.5) of each path's length over which both ends taper and fade. */
  endFade?: number;
  /** Only the start (a trail's old tail) fades and tapers; the end stays full. */
  keepHead?: boolean;
  /** How the editor draws the strip (exporters that can copy it: Godot vfx_ribbons.gd). Textured: the sheet's grid and
   *  the one cell drawn, -1 = a random cell per path (frames' paths[].cell); tileCm = the texture repeats every tileCm
   *  along the path (absent = stretched once); scroll in UV/s. Untextured: softness = the outer fraction of the
   *  half-width that fades out (1 = soft glow, 0 = hard edge). */
  sheetGrid?: [columns: number, rows: number];
  cell?: number;
  tileCm?: number;
  scroll?: [number, number];
  softness?: number;
  /** The strip's cross-section where Unreal draws it without a picture: alpha at offsets 0 (centreline) .. 1 (edge) of the
   *  half-width, mirrored. Untextured = the soft edge (softness); a lightning sheet = its straightened line (sprite
   *  lineProfile). Absent = the picture, or a uniform strip when there is none. */
  crossSection?: [offset: number, alpha: number][];
  /** Unreal: bake one mesh per frame up to this many (moving baked trails); absent = a few held shapes (lightning). */
  maxSlices?: number;
  /** Per-tick geometry: `points` = the first path as [x,y,z,widthCm] in Unreal cm (empty = hidden this tick);
   *  `paths` = every path of the layer (trunk + branches...) with its opacity at that tick (layer opacity x the
   *  path's own opacity, e.g. a flickering, decaying bolt). Frames are stored only when something changed. */
  frames: { tick: number; points: Vec3Width[]; paths?: { points: Vec3Width[]; alpha: number; cell?: number; style?: number }[] }[];
  /** Unreal only (emitterBudget.ts): several layers of one blend mode in one; each path names its look by index (`style`). */
  styles?: UeRibbonStyle[];
};
export type UeRibbonStyle = Pick<UeRibbon, 'color' | 'emission' | 'crossSection' | 'endFade'>;
export type Vec3Width = [number, number, number, number];

/** Optional per-particle trail renderer. Legacy Unreal/Unity consumers may ignore it. */
export type UeParticleTrail = {
  name: string;
  /** Place in the editor's draw order, 0 = drawn first (absent = every layer shares one place). */
  order?: number;
  /** First billboard sharing this particle system, when present. */
  parentEmitterName?: string;
  /** Complete spawning/motion data, including trail-only systems. Preserve its name for shared random seeds. */
  emitter: UeEmitter;
  lifetimeSec: number;
  maxPoints: number;
  widthCm: number;
  endFade: number;
  /** All trail curves run from oldest tail (0) to live head (1), independently of particle age. Width is a multiplier. */
  widthOverTrail: UeFloatKey[];
  colorOverTrail: UeColorKey[];
  opacityOverTrail: UeFloatKey[];
  blend: UeBlendMode;
  emission?: number;
  /** Brightness of the whole trail over the effect, linear between keys (absent = 1). The Unreal importer ignores it. */
  gain?: [tick: number, gain: number][];
  textureFile?: string;
};

/** Mesh particles (MeshRenderer / PropMesh): a built-in mesh per particle. Consumed by Unity and Godot; the Unreal importer
 *  does not build mesh renderers yet (reported dropped there). `emitter` holds spawn/motion/size/colour as for sprites. */
export type UeMeshEmitter = {
  emitter: UeEmitter;
  /** Built-in mesh id (src/render/builtinMeshes.ts); exporters ship it as Meshes/<mesh>.obj (src/export/meshObj.ts). */
  mesh: string;
  /** Instance size = particle size x scale; scaleY stretches the height. */
  scale: number; scaleY: number;
  /** tumble = random axis + spin; velocity = +Y along travel; upright = +Y up, random yaw, lean up to `tilt` rad; fixed = +Y along `direction` (Unreal space). */
  orientation: 'tumble' | 'velocity' | 'upright' | 'fixed'; direction?: Vec3; tilt: number;
  lit: boolean;
};

export type UeLight = {
  name: string;
  color: [number, number, number];
  /** Niagara Light renderer intensity per tick (sparse step track; candela-ish, engine scale — see report note). */
  intensity: UeStepTrack;
  radiusCm: number;
  positionCm: Vec3;
  sourceTrack?: [tick: number, positionCm: Vec3][];
};

export type UeReportItem = SharedReportItem;

export type UnrealEffect = {
  name: string;
  durationTicks: number;
  ticksPerSecond: 60;
  emitters: UeEmitter[];
  ribbons: UeRibbon[];
  /** Absent for effects without particle trails, preserving existing serialized IR. */
  trails?: UeParticleTrail[];
  /** Absent for effects without mesh particles. */
  meshEmitters?: UeMeshEmitter[];
  /** 3D objects with a baked motion (paths, bending, pictures, imported models): editor metres and axes, see bodies.ts. */
  bodies?: Body[];
  /** Screen flashes: the whole view tinted `color` (sRGB 0..1) at `alpha` from `tick`, fading linearly to 0 over
   *  durationTicks (the editor takes the strongest flash at a time). Absent = none. Unity and Godot draw them. */
  flashes?: { name: string; tick: number; durationTicks: number; color: [number, number, number]; alpha: number }[];
  /** Unreal importer only: `flashes` as huge camera-facing sprites drawn with a depth-test-off flash material. */
  flashEmitters?: UeEmitter[];
  /** Unreal importer only: many-particle trails baked from the editor simulation into ribbon frames (drawn like `ribbons`). */
  trailRibbons?: UeRibbon[];
  /** Camera shake per tick: editor metres (x right, y up) and roll in radians. Absent = none. Unity and Godot play it. */
  shake?: ShakeTrack[];
  lights: UeLight[];
  /** Effect origin in world space isn't needed here (the package is authored at the origin; the importer places the actor). */
  textures: string[];
  /** Which of `textures` are the user's own images (file name -> sha256 of the imported bytes). */
  importedTextures?: ImportedTextures;
  /** Height of the Source anchor (the origin) above the floor, cm. Optional for older packages. */
  sourceHeightCm?: number;
  report: UeReportItem[];
};
