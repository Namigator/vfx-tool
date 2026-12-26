// Roblox exporter (user order 2026-09-29: engine export, first target Roblox). Intermediate representation between
// the compiled preview plans (graph/toParticles.ts, graph/toPaths.ts) and the Roblox output: native instances
// (ParticleEmitter, Beam, PointLight) plus a small Luau player that replays the effect timeline at 60 ticks/s.
//
// Units: studs (1 m = STUDS_PER_METER studs), seconds, degrees. Positions are relative to the effect origin (the
// document's Source anchor), Roblox axes = our axes (right-handed, +Y up). Colours are sRGB 0..1.
// Everything Roblox cannot do natively is listed in `report` — nothing is dropped silently (16-PORTABILITY).

export const STUDS_PER_METER = 1 / 0.28;
/** Roblox NumberSequence / ColorSequence keypoint limit. */
export const MAX_SEQUENCE_KEYS = 20;

export type Vec3 = [number, number, number];
/** NumberSequence keypoint: time 0..1, value, envelope (random ± per particle). */
export type RbxNumberKey = { t: number; v: number; e: number };
/** ColorSequence keypoint: time 0..1, sRGB 0..1. */
export type RbxColorKey = { t: number; c: [number, number, number] };
/** Sparse step track: the value holds from its tick until the next entry. */
export type RbxStepTrack = [tick: number, value: number][];

export type RbxFlipbook = {
  layout: 'Grid2x2' | 'Grid4x4' | 'Grid8x8';
  mode: 'Loop' | 'OneShot' | 'PingPong' | 'Random';
  /** Frames per second (min, max); 0 with startRandom = one random static cell per particle. */
  framerate: [number, number];
  startRandom: boolean;
};

/** One ParticleEmitter on its own invisible anchored Part (the Part's +Y is the emission direction). */
export type RbxEmitter = {
  /** Unique instance name, e.g. "flame_tongues_a". */
  name: string;
  /** Origin-relative Part position (studs) at tick 0, and its +Y (unit) = EmissionDirection Top. */
  position: Vec3;
  direction: Vec3;
  /** Emitter Part size (studs) = the emission shape extents. */
  partSize: Vec3;
  shape: 'Box' | 'Sphere' | 'Cylinder' | 'Disc';
  shapeStyle: 'Volume' | 'Surface';
  shapeInOut: 'Outward' | 'Inward' | 'InAndOut';
  /** SpreadAngle (degrees, x and z). */
  spreadAngle: [number, number];
  /** studs/s */
  speed: [number, number];
  /** seconds */
  lifetime: [number, number];
  /** studs/s² */
  acceleration: Vec3;
  /** Roblox Drag: speed halves every 1/drag seconds. */
  drag: number;
  /** Diameter in studs over normalized life. */
  size: RbxNumberKey[];
  transparency: RbxNumberKey[];
  color: RbxColorKey[];
  /** Vertical stretch over life (-3..3); absent = none. */
  squash?: RbxNumberKey[];
  lightEmission: number;
  lightInfluence: number;
  brightness: number;
  /** Library sprite sheet file (for asset upload), absent = the default round particle. */
  textureKey?: string;
  /** Coloured sheet: its grey variant + the sheet's hue (sRGB 0..1), used when a copy is recoloured (EffectPlayer). */
  recolorTexture?: { key: string; hue: [number, number, number] };
  flipbook?: RbxFlipbook;
  orientation: 'FacingCamera' | 'FacingCameraWorldUp' | 'VelocityParallel' | 'VelocityPerpendicular';
  /** degrees and degrees/s */
  rotation: [number, number];
  rotSpeed: [number, number];
  /** Studs toward the camera: later layers of the editor's draw order sit slightly in front. */
  zOffset: number;
  /** Place in the draw order while converting (src/export/drawOrder.ts); it ends up in zOffset. */
  order?: number;
  lockedToPart: boolean;
  /** Particles per second over time (0 = off). Starts at 0 unless the first entry says otherwise. */
  rate: RbxStepTrack;
  /** :Emit(count) at a tick; with `position` the Part is moved there (origin-relative studs) first. */
  bursts: { tick: number; count: number; position?: Vec3 }[];
  /** Moving source (projectiles): Part position per tick (sparse, changed ticks only). */
  path?: [tick: number, position: Vec3][];
  /** 1 / -1: the Part's Top (emission direction) turns along (/ against) its path motion each tick. */
  follow?: 1 | -1;
  /** Aiming at or from something that moves: the direction of the Part's Top per tick (sparse, changed ticks only). */
  aim?: [tick: number, direction: Vec3][];
  /** Keyframed emitter properties the player sets per tick (Speed / Lifetime as [min,max] scale, Acceleration...). */
  tracks?: { property: 'SpeedScale' | 'SizeScale' | 'LifetimeScale' | 'Drag' | 'AccelerationY'; keys: [number, number][] }[];
  /** Colour/transparency keyframes (e.g. an animated Colour knob): same keypoint times as color/transparency. */
  colorFrames?: { tick: number; color: RbxColorKey[]; transparency: RbxNumberKey[] }[];
};

/** Ribbon/path layer (lightning, streams, beams): chains of Beam segments whose attachment points move per tick. */
export type RbxBeamLayer = {
  name: string;
  /** Width in studs at the segment start/end is width × widthOverPath(u) × path.widthScale (taper baked). */
  color: [number, number, number];
  /** 0 = opaque. */
  transparency: number;
  /** Layer opacity over time relative to its peak (the base transparency): [tick, multiplier] steps, absent = constant.
   *  A driven or keyframed opacity; the player multiplies it into every path alpha. */
  alphaTrack?: [number, number][];
  lightEmission: number;
  brightness: number;
  textureKey?: string;
  textureMode: 'Stretch' | 'Wrap' | 'Static';
  textureLength: number;
  /** Beam.TextureSpeed (scroll). */
  textureSpeed: number;
  /** A picture repeated along the ribbon that does not fill its cell draws a row of dashes: studs per picture, pictures per second they travel back by, width along one (1 = full). The player does it: a Beam restarts its texture on every piece. */
  dash?: { tile: number; scroll: number; widths: number[] };
  /** Studs toward the camera: later layers of the editor's draw order sit slightly in front. */
  zOffset: number;
  /** Place in the draw order while converting (src/export/drawOrder.ts); it ends up in zOffset. */
  order?: number;
  /**
   * Frames where the geometry changed: each path is a list of [x,y,z,width] points (studs); [] = hidden.
   * A frame with `widthScale` instead of `paths` keeps the previous full frame's points and alphas, with every width
   * multiplied by widthScale (a pulsing bolt).
   */
  frames: { tick: number; paths?: { points: [number, number, number, number][]; alpha: number }[]; widthScale?: number }[];
  /** Largest segment count used by any frame (the player pre-creates this many beams). */
  maxSegments: number;
  /**
   * Same geometry as another beam layer (lightning core/inner/outer/halo passes share one bolt): `frames` is empty and
   * the player uses that layer's frames with every width multiplied by `widthRatio`.
   */
  sameGeometryAs?: string;
  widthRatio?: number;
  /** A ring or curve lying on the floor: drawn flat with joined corners instead of turned to the camera piece by piece. */
  flat?: true;
  /** Frames were thinned: between two consecutive full frames of the same shape the player blends points, widths and alpha linearly. */
  interpolate?: boolean;
};

export type RbxLight = {
  name: string;
  color: [number, number, number];
  /** studs */
  range: number;
  position: Vec3;
  /** PointLight.Brightness per tick (sparse; 0 = off). */
  brightness: RbxStepTrack;
  path?: [tick: number, position: Vec3][];
};

/**
 * A glowing streak behind one particle that rides a moving source (fireball streak, energy trail): a native Roblox
 * Trail between two attachments on a Part the player moves along `path`, enabled over `window`.
 */
export type RbxTrail = {
  name: string;
  /** Origin-relative studs at the start, and the moving position per tick (sparse, changed ticks only). */
  position: Vec3;
  path: [tick: number, position: Vec3][];
  /** Enabled from window[0] until window[1] (ticks). */
  window: [number, number];
  /** Trail.Lifetime in seconds (how long a point stays). */
  lifetime: number;
  /** Width in studs (distance between the two attachments). */
  width: number;
  color: [number, number, number];
  /** Over the trail: t=0 at the head (newest), t=1 at the tail. */
  transparency: RbxNumberKey[];
  widthScale: RbxNumberKey[];
  lightEmission: number;
  brightness: number;
  /** Multiplies `brightness` from each tick on (absent = 1): the trail's fade over the effect. */
  gain?: [tick: number, gain: number][];
  /** Soft cross-section ("@beam-soft-N.png", like untextured beams); absent = a solid band. */
  textureKey?: string;
};

/** One baked keyframe of a mesh piece; `tick` may be fractional only for the death frame's neighbours (integers otherwise). */
export type RbxMeshFrame = {
  tick: number;
  /** Part centre, origin-relative studs. */
  pos: Vec3;
  /** Part rotation as a unit quaternion [x, y, z, w] (w >= 0). */
  rot: [number, number, number, number];
  /** Part Size in studs. */
  size: Vec3;
  /** sRGB 0..1 and transparency 0..1 at this frame (only exported when the layer's colorVaries). */
  color?: [number, number, number];
  transparency?: number;
};
/** One mesh particle: visible from birthTick to deathTick, positioned by frames (sorted by tick, first = birth, last = death). */
export type RbxMeshPiece = { birthTick: number; deathTick: number; frames: RbxMeshFrame[] };

/**
 * Mesh particles (rocks, crystals, shards, orbs...) as Roblox Parts. Roblox has no custom meshes in a plain model, so
 * each kind is a primitive: Block (rocks, boxes, imported models), Ball, Cylinder, Wedge (crystals, shards, cones).
 * The player clones a template Part per live piece and moves it along the baked frames.
 */
export type RbxMeshLayer = {
  name: string;
  /** Mesh = a MeshPart with the uploaded built-in mesh (assets.ts ROBLOX_MESH_IDS, meshId); else a primitive Part. */
  shape: 'Block' | 'Ball' | 'Cylinder' | 'Wedge' | 'Mesh';
  meshId?: string;
  /** Box of the uploaded mesh itself (MeshPart.InitialSize): Roblox draws a mesh at Size / InitialSize. */
  nativeSize?: Vec3;
  /** Light of its own (emission, reflections, rim): a see-through Neon copy over each piece. */
  shine?: { color: [number, number, number]; transparency: number };
  /** Bloom stand-in: a soft Beam along each piece, `width` x the piece's width across, `alpha` strong. */
  glow?: { color: [number, number, number]; width: number; alpha: number };
  /** Burns away: the Neon copy and the glow stand for its lit edge, so they are strongest half way through the fade. */
  burns?: true;
  material: 'Slate' | 'Ice' | 'Neon' | 'SmoothPlastic' | 'Metal';
  /** Mesh kind or 'imported model' (documentation only). */
  source: string;
  /** Template colour / transparency (the first frame's; per frame when colorVaries). */
  color: [number, number, number];
  transparency: number;
  reflectance: number;
  castShadow: boolean;
  colorVaries: boolean;
  pieces: RbxMeshPiece[];
};

export type RbxReportItem = { level: 'approximated' | 'dropped' | 'info'; item: string; message: string };

export type RobloxEffect = {
  name: string;
  /** 60 ticks per second. */
  durationTicks: number;
  studsPerMeter: number;
  emitters: RbxEmitter[];
  beams: RbxBeamLayer[];
  lights: RbxLight[];
  trails: RbxTrail[];
  /** Mesh particles as Parts on baked trajectories. */
  meshes: RbxMeshLayer[];
  /** Screen flashes: [tick, durationTicks, r, g, b (sRGB 0..1), alpha]; the player fades the strongest one linearly. */
  flashes?: [number, number, number, number, number, number][];
  /** Camera shake: from `tick`, one [x, y, z offset (studs), roll (radians)] per tick. */
  shake?: { tick: number; frames: [number, number, number, number][] }[];
  /**
   * Retargeting (user 2026-09-30 "fix the targeting"): the authored Source and Target points (origin-relative studs).
   * The player maps the effect onto a runtime source → target: positions stretch along the Source→Target line and
   * rotate with it (widths and heights unchanged), so the start stays at the caster and the impact lands on the target.
   */
  anchors: { source: Vec3; target: Vec3 };
  /** The projectile flight (the longest PathFollower): authored start tick and travel ticks; the player retimes it for a runtime speed. */
  travel?: { startTick: number; travelTicks: number };
  /** Sprite sheet files referenced by textureKey (upload these, then pass their rbxassetid map to the writer). */
  textures: string[];
  report: RbxReportItem[];
};
