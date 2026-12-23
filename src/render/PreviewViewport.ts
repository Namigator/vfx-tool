// The live 3D preview: plays compiled plans (particles, paths, lights, meshes), never a graph document. One
// ParticleSimulation per plan system, driven by PlaybackClock fixed ticks; scrubbing replays from a checkpoint, so any
// tick is reproduced exactly. This file owns the scene, playback, camera and drawing; shaders are in previewShaders.ts,
// materials in previewMaterials.ts, texture and mesh loading in previewAssets.ts, draggable anchors in AnchorHandles.ts.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import type { ColorValue, Diagnostic, GradientValue, ValidationResult, Vec3 } from '../model/types.ts';
import { linearOf, pathTintAmount, type PathTint } from '../graph/pathColor.ts';
import type { MeshLayer, ParticlePreviewLayer, ParticlePreviewPlan, ParticleTrailLayer, PointLightLayer, PresentationPlan } from '../graph/toParticles.ts';
import type { ColorGrade } from '../graph/recolor.ts';
import { animatedValues, setPath, type LayerAnimation } from '../graph/keyframes.ts';
import { lightIntensityAt } from '../graph/lightIntensity.ts';
import { cameraShakeAt } from '../graph/cameraShake.ts';
import { spriteCellBlend } from '../assets/spriteLibrary.ts';
import { TrailHistory } from './particleTrails.ts';
import { fnv1a32Utf8 } from '../runtime/random.ts';
import { compileLifeCurve, compileLifeGradient, lifeFraction, sampleLifeCurve, sampleLifeGradient, type LifeCurveSampler, type LifeGradientSampler } from './billboardLife.ts';
import { MAX_PREVIEW_POINTS, type PathPreviewLayer, type PathPreviewPlan } from '../graph/toPaths.ts';
import { DEFAULT_MAX_LIVE_PARTICLES, PARTICLE_DT, ParticleSimulation, type ParticleState } from '../runtime/particles.ts';
import { PlaybackClock } from '../runtime/clock.ts';
import { DEFAULT_RIBBON_END_FADE, framePoints, RibbonGeometry, ribbonSoftness, ribbonWidthShape, type FramePointSet } from './RibbonGeometry.ts';
import { spiralPoints } from './trailSpiral.ts';
import { pathViewDirection } from './pathView.ts';
import { appendFrameSets, collectTimelineFrameSets, currentParticleFrameSets, particleFrameSets } from './pathFraming.ts';
import { layerRenderOrder } from './layerOrder.ts';
import { RIBBON_FRAGMENT, RIBBON_VERTEX } from './previewShaders.ts';
import { materialFor, meshMaterial, spriteMaterial } from './previewMaterials.ts';
import { PreviewAssets } from './previewAssets.ts';
import { AnchorHandles, type AnchorMarker, type PathLabel } from './AnchorHandles.ts';

/** Fraction of the preview half-extent path framing fills (leaves a margin, never clips). */
const PATH_FRAME_FILL = 0.85;
/** Point-mode camera pose; restored when a point plan follows path framing. */
const DEFAULT_CAMERA: Vec3 = [2.2, 1.6, 3.2];
const DEFAULT_TARGET: Vec3 = [0, 0.5, 0];
const DEFAULT_NEAR = 0.01, DEFAULT_FAR = 200;

export const PREVIEW_POOL_SIZE = DEFAULT_MAX_LIVE_PARTICLES;
/** 15 hard limits enforced while drawing. */
export const MAX_MESH_INSTANCES = 512, MAX_MESH_TRIANGLES = 250_000, MAX_TRAIL_SAMPLES = 65_536;
/** Largest wall-clock step fed to the clock per frame (tab switches must not jump the preview). */
const MAX_FRAME_SECONDS = 0.25;

export type PreviewFrameInfo = {
  tick: number;
  durationTicks: number;
  playing: boolean;
  /** Paused because the tab was hidden; resumes only on explicit play. */
  suspended: boolean;
  /** Live particles plus drawn ribbon paths (mixed mode counts both). */
  live: number;
  mode: 'points' | 'paths' | 'mixed' | 'none';
  /** First live particle of the first system, namespaced `${systemId}/${particleId}`; '' if none. */
  sampleParticleId: string;
  /** 07 "Catching up": playback frames recently took longer than the simulation can follow in real time (shown for 1 s). */
  catchingUp?: boolean;
};

export type PreviewViewportCallbacks = {
  /** Called whenever tick/playing changes (not every frame). */
  onFrame?: (info: PreviewFrameInfo) => void;
  /** Runtime failure: output is cleared and playback paused. */
  onError?: (errors: Diagnostic[]) => void;
  /** WP24: the GPU context was lost (true) or restored (false); the viewport pauses drawing meanwhile. */
  onContextLost?: (lost: boolean) => void;
  /** Loop mode wrapped playback back to tick 0 (same seed); e.g. restart synced sound. */
  onLoop?: () => void;
  /** One undoable anchor move, reported in world coordinates after releasing the pointer. */
  onAnchorMove?: (id: string, position: [number, number, number]) => void;
};

/** Particle IDs are only unique per emitter; namespace them by system when crossing systems. */
export function namespacedParticleId(systemId: string, particleId: string): string {
  return `${systemId}/${particleId}`;
}

/** Seek checkpoint spacing (12): at most durationTicks / 30 + 1 clones per system. */
const CHECKPOINT_TICKS = 30;
/** 07: checkpoint cache ceiling, with a per-clone size estimate (particle record ≈ 200 B incl. arrays, plus fixed state). */
const CHECKPOINT_CEILING_BYTES = 64 * 1024 * 1024, CHECKPOINT_BASE_BYTES = 4096, CHECKPOINT_PARTICLE_BYTES = 200;

/** Raised by the factor the ambient light was lowered, so the floor keeps its former brightness. */
const DARK_FLOOR = new THREE.Color(0x10131a).multiplyScalar(Math.PI / 1.4);

export class WebGLUnavailableError extends Error {}

/**
 * OverLife spin speed: the angle after age t with angular velocity w scaled by curve s(u) is w·t·mean(s over [0,u]);
 * the mean is integrated with 8 trapezoids (a flat curve returns exactly 1).
 */
const spinSamplers = new WeakMap<object, LifeCurveSampler>();
function spinAverage(curve: import('../model/types.ts').CurveValue | undefined, u: number): number {
  if (!curve) return 1;
  let s = spinSamplers.get(curve);
  if (!s) { s = compileLifeCurve(curve); spinSamplers.set(curve, s); }
  if (u <= 1e-6) return sampleLifeCurve(s, 0);
  let acc = 0;
  for (let i = 0; i < 8; i++) acc += (sampleLifeCurve(s, (u * i) / 8) + sampleLifeCurve(s, (u * (i + 1)) / 8)) / 2;
  return acc / 8;
}

const rgbaScratch = new Float32Array(4);

type LayerMesh = { layer: ParticlePreviewLayer; mesh: THREE.InstancedMesh; material: THREE.ShaderMaterial; sizeSampler: LifeCurveSampler; opacitySampler: LifeCurveSampler; colorSampler: LifeGradientSampler; tint?: TintState };
/** Colour by path / colour over window, resolved once per layer: the layer colour and each path colour in linear RGB. */
type TintState = { base: Vec3; paths?: Vec3[]; cow?: LifeGradientSampler };
type RibbonMesh = { nodeId: string; ribbon: RibbonGeometry; mesh: THREE.Mesh; material: THREE.ShaderMaterial };
type TrailMesh = RibbonMesh & { layer: ParticleTrailLayer; history: TrailHistory; tint?: TintState };

/** Per-tick path compile supplied by the caller (e.g. `t => compilePathPreview(doc, t)`). */
export type PathCompile = (tick: number) => ValidationResult<PathPreviewPlan>;

function tintStateOf(color: { srgb: string }, pathTint?: PathTint, cow?: GradientValue): { tint?: TintState } {
  if (!pathTint && !cow) return {};
  return { tint: { base: linearOf(color as ColorValue), ...(pathTint ? { paths: pathTint.colors.map(linearOf) } : {}), ...(cow ? { cow: compileLifeGradient(cow) } : {}) } };
}

/** `own` (linear) blended toward the path colour of `track` (scaled by `bright`, the rider's own brightness). */
function tintTarget(own: Vec3, ts: TintState, pt: PathTint | undefined, track: number, tick: number, bright = 1): Vec3 {
  if (!pt || !ts.paths?.length) return own;
  const k = pathTintAmount(pt, track, tick);
  if (k <= 0) return own;
  const p = ts.paths[Math.min(track, ts.paths.length - 1)];
  return [own[0] + (p[0] * bright - own[0]) * k, own[1] + (p[1] * bright - own[1]) * k, own[2] + (p[2] * bright - own[2]) * k];
}

/** Layer set identity: meshes are rebuilt only when these change between ticks. */
function ribbonKey(layers: readonly PathPreviewLayer[]): string {
  return JSON.stringify(layers.map(l => [l.nodeId, l.color, l.opacity, l.emission, l.blend, l.alphaCutoff, l.liquid, l.hueShift, l.grade, l.renderOrderOffset, l.visualOrder]));
}

export class PreviewViewport {
  readonly #container: HTMLElement;
  readonly #callbacks: PreviewViewportCallbacks;
  readonly #renderer: THREE.WebGLRenderer;
  /** 08: HDR half-float target → bloom (strength .8, radius .45, threshold 1) → OutputPass (ACES + sRGB once). */
  #composer: EffectComposer | null = null;
  #bloom: UnrealBloomPass | null = null;
  #outputPass: OutputPass | null = null;
  readonly #scene = new THREE.Scene();
  readonly #camera = new THREE.PerspectiveCamera(45, 1, 0.01, 200);
  readonly #controls: OrbitControls;
  readonly #handles: AnchorHandles;
  readonly #observer: ResizeObserver;
  readonly #quad = new THREE.PlaneGeometry(1, 1);
  readonly #grid: THREE.GridHelper;
  readonly #ground: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  #plan: ParticlePreviewPlan | null = null;
  #sims = new Map<string, ParticleSimulation>();
  #snapshots = new Map<string, ParticleState[]>();
  #layers: LayerMesh[] = [];
  /** 06 Solo: sink node IDs to show (null = show all). A preview mask only; simulations still run, so timing is unchanged. */
  #solo: ReadonlySet<string> | null = null;
  #pathCompile: PathCompile | null = null;
  #pathPlan: PathPreviewPlan | null = null;
  #ribbons: RibbonMesh[] = [];
  #trails: TrailMesh[] = [];
  #lights: { layer: PointLightLayer; light: THREE.PointLight; curve: LifeCurveSampler; tint?: TintState }[] = [];
  /** `opacity` is the layer's own (possibly keyframed) opacity; the material's also carries the selection dimming. */
  #meshes: { layer: MeshLayer; mesh: THREE.InstancedMesh; material: THREE.Material; opacity: number; size: LifeCurveSampler; color: LifeGradientSampler }[] = [];
  readonly #assets: PreviewAssets;
  #ribbonKey = '';
  #ribbonCamera = new THREE.Vector3(Number.NaN, 0, 0);
  #drawnPaths = 0;
  /** Tick-0 path points framed on entering path mode; refit on resize until cleared. */
  #frameSets: FramePointSet[] | null = null;
  /** Set once the user orbits/zooms; path sources then keep the user's direction. */
  #userOrbited = false;
  /** Camera was moved by path framing; point plans restore the default pose. */
  #clock: PlaybackClock | null = null;
  #raf = 0;
  #lastTime = -1;
  #lastTick = -1;
  #lastPlaying = false;
  #lastSuspended = false;
  #suspended = false;
  #failed = false;
  #contextLost = false;
  #disposed = false;

  constructor(container: HTMLElement, callbacks: PreviewViewportCallbacks = {}) {
    this.#container = container;
    this.#callbacks = callbacks;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch (e) {
      throw new WebGLUnavailableError(`WebGL could not be initialised; the v2 preview cannot render. ${e instanceof Error ? e.message : String(e)}`);
    }
    this.#renderer = renderer;
    this.#assets = new PreviewAssets(renderer, () => { if (!this.#disposed) this.#emitFrame(true); },
      (placeholder, loaded) => { for (const x of this.#meshes) if (x.mesh.geometry === placeholder) x.mesh.geometry = loaded; });
    // Partial construction failure releases everything created so far before rethrowing.
    let controls: OrbitControls | null = null, observer: ResizeObserver | null = null;
    let grid: THREE.GridHelper | null = null, ground: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial> | null = null;
    try {
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.info.autoReset = false; // 08 diagnostics: reset once per frame, before all passes.
      renderer.setClearColor(0x0b0d12, 1);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.#scene.background = new THREE.Color(0x0b0d12);
      renderer.toneMappingExposure = 1;
      const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
      this.#composer = new EffectComposer(renderer, target);
      this.#composer.addPass(new RenderPass(this.#scene, this.#camera));
      this.#bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.8, 0.45, 1.0);
      // Glow limit (A-05): brightness fed into the glow is capped, so hundreds of stacked additive sprites
      // glow like one bright surface instead of flooding the frame with a halo. 0 = no cap.
      const hp = this.#bloom.materialHighPassFilter;
      hp.uniforms.uGlowLimit = { value: 3 };
      hp.fragmentShader = hp.fragmentShader
        .replace('uniform float smoothWidth;', 'uniform float smoothWidth;\nuniform float uGlowLimit;')
        .replace('float v = luminance( texel.xyz );', 'float v = luminance( texel.xyz );\nif ( uGlowLimit > 0.0 && v > uGlowLimit ) { texel.rgb *= uGlowLimit / v; v = uGlowLimit; }');
      hp.needsUpdate = true;
      this.#composer.addPass(this.#bloom);
      this.#outputPass = new OutputPass();
      this.#composer.addPass(this.#outputPass);
      renderer.domElement.className = 'pv2-canvas';
      // WP24 context loss (driver reset, GPU memory pressure, too many tabs): keep the page alive, stop drawing,
      // and let three.js rebuild its GPU state when the browser restores the context; then redraw this tick.
      renderer.domElement.addEventListener('webglcontextlost', e => { e.preventDefault(); this.#contextLost = true; this.#clock?.pause(); this.#callbacks.onContextLost?.(true); });
      renderer.domElement.addEventListener('webglcontextrestored', () => { this.#contextLost = false; this.#callbacks.onContextLost?.(false); if (!this.#disposed) this.#emitFrame(true); });
      container.appendChild(renderer.domElement);
      const flashEl = document.createElement('div');
      Object.assign(flashEl.style, { position: 'absolute', inset: '0', pointerEvents: 'none', opacity: '0', background: '#ffffff' });
      if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
      container.appendChild(flashEl);
      this.#flashEl = flashEl;

      this.#camera.position.set(...DEFAULT_CAMERA);
      controls = new OrbitControls(this.#camera, renderer.domElement);
      controls.target.set(...DEFAULT_TARGET);
      controls.enableDamping = true;
      controls.maxPolarAngle = Math.PI * 0.495; // 08: orbit stays above the ground by default.
      controls.update();
      // Once the user orbits/zooms, resizes stop refitting the path frame.
      controls.addEventListener('start', () => { this.#frameSets = null; this.#userOrbited = true; });

      grid = new THREE.GridHelper(10, 20, 0x3a4150, 0x1d222c);
      this.#scene.add(grid);
      // Lit (PointLight nodes illuminate it); ambient π reproduces the former unlit base colour.
      // Lighting for lit meshes: a weak flat fill, a sky/ground hemisphere and a stronger key light, so rocks and
      // shards show form and surface detail instead of the former flat ambient pi wash (DARK_FLOOR makes up for it).
      ground = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshStandardMaterial({ color: DARK_FLOOR.clone(), roughness: 0.85, metalness: 0, depthWrite: true }));
      this.#scene.add(new THREE.AmbientLight(0xffffff, 0.6));
      this.#scene.add(new THREE.HemisphereLight(0xbfd0ff, 0x3a3128, 0.8));
      const key = new THREE.DirectionalLight(0xfff4e6, 2.6);
      key.position.set(3, 6, 4);
      this.#scene.add(key);
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = -0.001;
      this.#scene.add(ground);

      observer = new ResizeObserver(() => this.#resize());
      observer.observe(container);
    } catch (e) {
      observer?.disconnect();
      controls?.dispose();
      grid?.geometry.dispose();
      (grid?.material as THREE.Material | undefined)?.dispose();
      ground?.geometry.dispose();
      ground?.material.dispose();
      this.#quad.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      this.#disposed = true;
      throw e;
    }
    this.#controls = controls!;
    this.#grid = grid!;
    this.#ground = ground!;
    this.#observer = observer!;
    this.#handles = new AnchorHandles(this.#scene, this.#camera, renderer.domElement, this.#controls, { ...(callbacks.onAnchorMove ? { move: callbacks.onAnchorMove } : {}), grab: () => { this.#frameSets = null; this.#userOrbited = true; } });
    document.addEventListener('visibilitychange', this.#onVisibility);
    this.#resize();
    this.#raf = requestAnimationFrame(this.#loop);
  }

  /** Hidden tab pauses playback; it stays paused (suspended) until an explicit play/resume. */
  #onVisibility = (): void => {
    if (this.#disposed) return;
    this.#lastTime = -1;
    if (document.hidden && this.#clock?.playing) {
      this.#clock.pause();
      this.#suspended = true;
      this.#emitFrame(true);
    }
  };

  /** Replaces the plan: rebuilds simulations and layer meshes, paused at tick 0. */
  setPlan(plan: ParticlePreviewPlan): void {
    if (this.#disposed) return;
    this.#clearLayers();
    // Edits keep the camera (re-framed after the rebuild unless the user orbited); a new document starts from default.
    if (!this.#framedOnce) this.#resetCamera();
    this.#clock = new PlaybackClock({ durationTicks: plan.durationTicks, speed: this.#speed });
    this.#failed = false;
    this.#suspended = false;
    this.#addPointLayers(plan);
    this.#scheduleFraming(() => particleFrameSets(plan));
    this.#replayTo(0);
  }

  /**
   * Path mode: `plan` is the caller's already-validated tick-0 compile; `compile` produces later ticks.
   * Starts paused at tick 0. Replaces any point plan.
   */
  setPathSource(plan: PathPreviewPlan, compile: PathCompile): void {
    if (this.#disposed) return;
    this.#clearLayers();
    if (!this.#framedOnce) this.#resetCamera();
    this.#plan = null;
    this.#clock = new PlaybackClock({ durationTicks: plan.durationTicks, speed: this.#speed });
    this.#failed = false;
    this.#suspended = false;
    this.#beginPathSource(plan, compile);
    this.#emitFrame(true);
  }

  /**
   * Mixed mode: point simulations and a per-tick path source share one clock (the longer duration).
   * Replay/scrub rebuilds the simulations from tick 0 and recompiles the path tick, so both are
   * deterministic. Layers of both kinds are ordered globally by `visualOrder`. Starts paused at tick 0.
   */
  setMixedSource(points: ParticlePreviewPlan, paths: PathPreviewPlan, compile: PathCompile): void {
    if (this.#disposed) return;
    this.#clearLayers();
    if (!this.#framedOnce) this.#resetCamera();
    this.#clock = new PlaybackClock({ durationTicks: Math.max(points.durationTicks, paths.durationTicks), speed: this.#speed });
    this.#failed = false;
    this.#suspended = false;
    this.#addPointLayers(points);
    this.#beginPathSource(paths, compile, () => particleFrameSets(points));
    this.#replayTo(0);
  }

  #poolSize = 30000;

  #addPointLayers(plan: ParticlePreviewPlan): void {
    this.#poolSize = plan.particleBudget ?? 30000;
    this.#plan = plan;
    this.#presentation = plan.presentation ?? null;
    for (const layer of plan.meshes ?? []) {
      const geometry = this.#assets.mesh(layer);
      const material = meshMaterial(layer, this.#assets);
      const mesh = new THREE.InstancedMesh(geometry, material, this.#poolSize);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.#poolSize * 3).fill(1), 3);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.renderOrder = layerRenderOrder(layer.renderOrderOffset, layer.visualOrder);
      this.#scene.add(mesh);
      this.#meshes.push({ layer, mesh, material, opacity: layer.opacity, size: compileLifeCurve(layer.sizeOverLife), color: compileLifeGradient(layer.colorOverLife) });
    }
    for (const layer of plan.lights ?? []) {
      const light = new THREE.PointLight(new THREE.Color().setStyle(layer.color.srgb), 0, layer.range, 2);
      light.position.set(layer.position[0], layer.position[1], layer.position[2]);
      this.#scene.add(light);
      this.#lights.push({ layer, light, curve: compileLifeCurve(layer.intensityOverWindow), ...tintStateOf(layer.color, layer.pathTint, layer.colorOverWindow) });
    }
    for (const layer of plan.trails ?? []) {
      const ribbon = new RibbonGeometry({ maxPoints: MAX_PREVIEW_POINTS });
      const material = materialFor(RIBBON_VERTEX, RIBBON_FRAGMENT, layer);
      material.side = THREE.DoubleSide;
      material.uniforms.uSoftness = { value: ribbonSoftness(layer.blend) };
      Object.assign(material.uniforms, { uUseTex: { value: 0 }, uTex: { value: null }, uGrid: { value: new THREE.Vector2(1, 1) }, uVariant: { value: -1 }, uTile: { value: 0 }, uScroll: { value: new THREE.Vector2(0, 0) }, uDistort: { value: 0 }, uTime: this.#effectTime, uNoise: { value: null }, uLiquid: { value: 0 }, uEndFade: { value: layer.endFade ?? DEFAULT_RIBBON_END_FADE }, uFadeHead: { value: 0 } });
      const mesh = new THREE.Mesh(ribbon.geometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = layerRenderOrder(layer.renderOrderOffset, layer.visualOrder);
      this.#scene.add(mesh);
      this.#trails.push({ nodeId: layer.nodeId, ribbon, mesh, material, layer, history: new TrailHistory(layer.historyTicks, layer.maxPoints, layer.systemId === layer.nodeId), ...tintStateOf(layer.color, layer.pathTint, layer.colorOverWindow) });
    }
    for (const layer of plan.layers) {
      const material = spriteMaterial(layer, this.#assets, this.#effectTime);
      // Per-layer geometry: the per-instance opacity attribute cannot live on the shared quad.
      const geometry = this.#quad.clone();
      const lifeOpacity = new THREE.InstancedBufferAttribute(new Float32Array(this.#poolSize).fill(1), 1);
      lifeOpacity.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('lifeOpacity', lifeOpacity);
      for (const [name, size, fill] of [['lifeColor', 3, 1], ['spinAngle', 1, 0], ['worldVelocity', 3, 0], ['cell', 1, 0], ['cellMix', 2, 0], ['lifeSeed', 2, 0]] as const) {
        const attr = new THREE.InstancedBufferAttribute(new Float32Array(this.#poolSize * size).fill(fill), size);
        attr.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute(name, attr);
      }
      const mesh = new THREE.InstancedMesh(geometry, material, this.#poolSize);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.renderOrder = layerRenderOrder(layer.renderOrderOffset, layer.visualOrder);
      this.#scene.add(mesh);
      this.#layers.push({ layer, mesh, material, sizeSampler: compileLifeCurve(layer.sizeOverLife), opacitySampler: compileLifeCurve(layer.opacityOverLife), colorSampler: compileLifeGradient(layer.colorOverLife), ...tintStateOf(layer.color, layer.pathTint) });
    }
  }

  /** Effect time in seconds (clock tick + interpolation), shared by materials that animate UVs; set each rendered frame. */
  readonly #effectTime = { value: 0 };
  /**
   * Frames paths sampled across the effect timeline (fixed during playback) and uploads tick 0;
   * the caller owns the clock (set before this call) and emits the frame.
   */
  #beginPathSource(plan: PathPreviewPlan, compile: PathCompile, extra: () => FramePointSet[] = () => []): void {
    this.#pathCompile = compile;
    const duration = this.#clock ? this.#clock.durationTicks : plan.durationTicks;
    this.#scheduleFraming(() => [...collectTimelineFrameSets(plan, duration, compile), ...extra()], sets => {
      // Broadside initial view until the user orbits; later edits keep their orbit direction.
      const cam = this.#camera, target = this.#controls.target;
      const d = pathViewDirection(sets.map(s => s.points));
      cam.position.set(target.x + d[0], target.y + d[1], target.z + d[2]);
    });
    this.#applyPathPlan(plan);
  }

  /**
   * Camera framing samples the whole effect timeline (a full replay of every system, ~50-60 ms per edit on a
   * flamethrower or lightning strike). The first plan is framed at once (captures and first paint need it); after
   * that, an edit's re-framing runs once the rebuilt preview is on screen, and not at all while the user holds their
   * own camera (Reset view computes it on demand).
   */
  #framingToken = 0;
  #fitLazy: (() => FramePointSet[]) | null = null;
  #framedOnce = false;
  #scheduleFraming(compute: () => FramePointSet[], aim?: (sets: FramePointSet[]) => void): void {
    const token = ++this.#framingToken;
    let memo: FramePointSet[] | null = null;
    const get = () => (memo ??= compute());
    this.#fitLazy = get;
    this.#frameSets = null;
    const run = () => {
      if (token !== this.#framingToken || this.#disposed || this.#userOrbited) return;
      const sets = get();
      if (!sets.length) return;
      this.#frameSets = sets;
      aim?.(sets);
      this.#framePaths();
      this.#framedOnce = true;
      this.#emitFrame(true);
    };
    if (this.#userOrbited) return;
    if (!this.#framedOnce) { run(); return; }
    const idle = (globalThis as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (idle) idle(run, { timeout: 250 }); else setTimeout(run, 30);
  }

  /**
   * Explicit camera pose (matched framing for A/B comparisons, 17 Gate B): world position, look-at target and
   * optional vertical field of view in degrees. Stays until the next plan load resets the camera.
   */
  /**
   * Orbits the current (auto-framed) camera around its target: yaw degrees about +Y, then sets the elevation to
   * `pitchDeg` above the horizon (keeps the distance). Evidence captures use it for fixed oblique angles that still
   * fit each effect. Like a user orbit, it stops later auto-framing.
   */
  orbitCamera(yawDeg: number, pitchDeg: number, distanceScale = 1): void {
    const t = this.#controls.target, p = this.#camera.position;
    const dx = p.x - t.x, dy = p.y - t.y, dz = p.z - t.z, dist = Math.hypot(dx, dy, dz) * distanceScale;
    const yaw = Math.atan2(dx, dz) + (yawDeg * Math.PI) / 180, pitch = (Math.max(-80, Math.min(80, pitchDeg)) * Math.PI) / 180;
    const pos: [number, number, number] = [t.x + dist * Math.cos(pitch) * Math.sin(yaw), t.y + dist * Math.sin(pitch), t.z + dist * Math.cos(pitch) * Math.cos(yaw)];
    this.setCameraPose(pos, [t.x, t.y, t.z]);
  }

  setCameraPose(position: readonly [number, number, number], target: readonly [number, number, number], fovDeg?: number): void {
    this.#camera.position.set(position[0], position[1], position[2]);
    this.#controls.target.set(target[0], target[1], target[2]);
    if (fovDeg !== undefined && fovDeg > 1 && fovDeg < 170) this.#camera.fov = fovDeg;
    this.#camera.updateProjectionMatrix();
    this.#controls.update();
    this.#userOrbited = true; // Plan reloads keep the pose instead of re-framing.
    this.#frameSets = null; // Resizes must not auto-frame over an explicit pose (same as a user orbit).
    this.#emitFrame(true);
  }

  /** 08 "Reset camera fits those bounds": re-frames the whole effect (all ticks) from the current direction. */
  /** A different document was loaded: its first plan is framed from the default view straight away. */
  newDocument(): void {
    this.#framedOnce = false;
    this.#resetCamera();
  }

  resetView(): void {
    this.#userOrbited = false;
    const sets = this.#fitLazy?.() ?? [];
    if (sets.length) { this.#frameSets = sets; this.#framePaths(); } else this.#resetCamera();
    this.#emitFrame(true);
  }

  setPathLabels(labels: readonly PathLabel[] | null): void { this.#handles.setPathLabels(labels); }
  setMarkers(points: readonly AnchorMarker[]): void { this.#handles.setMarkers(points); }

  /**
   * 08 "selecting a block can highlight its contributing geometry": other layers are dimmed to 20 % (preview overlay
   * only; saved materials never change). null clears it.
   */
  #highlight: ReadonlySet<string> | null = null;
  setHighlight(ids: ReadonlySet<string> | null): void { this.#highlight = ids && ids.size ? new Set(ids) : null; }
  #applyHighlight(): void {
    const h = this.#highlight, dim = (id: string) => (h && !h.has(id) ? 0.2 : 1);
    for (const l of this.#layers) l.material.uniforms.uDim.value = dim(l.layer.nodeId);
    for (const t of this.#trails) if (t.material.uniforms.uDim) t.material.uniforms.uDim.value = dim(t.nodeId);
    for (const r of this.#ribbons) if (r.material.uniforms.uDim) r.material.uniforms.uDim.value = dim(r.nodeId);
    for (const m of this.#meshes) {
      const mat = m.material;
      mat.opacity = m.opacity * dim(m.layer.nodeId);
      const transparent = mat.opacity < 1 || m.layer.blend === 'additive';
      // An opaque shader ignores opacity, so switching needs a recompile (three.js caches both variants).
      if (mat.transparent !== transparent) { mat.transparent = transparent; mat.needsUpdate = true; }
    }
  }

  /** 08 diagnostics: draw calls and triangles of the last frame, render-target size, plus scene resources. */
  renderStats(): { calls: number; triangles: number; width: number; height: number; pixelRatio: number } & ReturnType<PreviewViewport['resourceStats']> {
    const info = this.#renderer.info.render, c = this.#renderer.domElement;
    return { calls: info.calls, triangles: info.triangles, width: c.width, height: c.height, pixelRatio: this.#renderer.getPixelRatio(), ...this.resourceStats() };
  }

  /** Restores the point-mode camera pose, clip planes and orbit target. */
  #resetCamera(): void {
    this.#camera.position.set(...DEFAULT_CAMERA);
    this.#controls.target.set(...DEFAULT_TARGET);
    this.#camera.near = DEFAULT_NEAR;
    this.#camera.far = DEFAULT_FAR;
    this.#camera.updateProjectionMatrix();
    this.#controls.update();
    this.#userOrbited = false;
  }

  /** Fits the timeline-sampled path points into the view, keeping the current orbit direction. */
  #framePaths(): void {
    const sets = this.#frameSets;
    if (!sets) return;
    const cam = this.#camera, target = this.#controls.target;
    const dir = cam.position.clone().sub(target);
    // A floor on the framed half-extent keeps tiny effects (one static particle) from filling the whole view.
    const f = framePoints(sets, { viewDirection: [dir.x, dir.y, dir.z], fovDeg: cam.fov, aspect: cam.aspect, fill: PATH_FRAME_FILL, minHalfExtent: 0.75 });
    if (!f) return;
    target.set(f.target[0], f.target[1], f.target[2]);
    cam.position.set(f.position[0], f.position[1], f.position[2]);
    cam.near = Math.max(1e-4, f.distance / 1000);
    cam.far = Math.max(200, f.distance * 10);
    cam.updateProjectionMatrix();
    this.#controls.update();
  }

  /** Removes all output (e.g. when the document no longer compiles). */
  clearPlan(): void {
    if (this.#disposed) return;
    this.#clearLayers();
    this.#plan = null;
    this.#pathCompile = null;
    this.#clock = null;
    this.#suspended = false;
    this.#emitFrame(true);
  }

  play(): void {
    if (this.#disposed || !this.#clock || this.#failed) return;
    this.#suspended = false;
    this.#lastTime = -1; // First playing frame advances by 0, not by a stale wall-clock gap.
    if (this.#clock.ended) this.restart();
    else this.#clock.play();
    this.#emitFrame(true);
  }

  pause(): void {
    if (this.#disposed) return;
    this.#suspended = false;
    this.#clock?.pause();
    this.#emitFrame(true);
  }

  restart(): void {
    if (this.#disposed || !this.#clock) return;
    this.#suspended = false;
    this.#replayTo(0);
    this.#lastTime = -1;
    if (!this.#failed) this.#clock.restart();
    this.#emitFrame(true);
  }

  /** Current effect tick and whether the transport is playing (the editor keeps a paused playhead across recompiles). */
  get currentTick(): number { return this.#clock?.tick ?? 0; }
  get isPlaying(): boolean { return this.#clock?.playing ?? false; }

  /** Deterministic scrub: pauses, then replays every simulation from tick 0 to the target tick. */
  seek(tick: number): void {
    if (this.#disposed || !this.#clock || !Number.isFinite(tick)) return;
    this.#suspended = false;
    this.#clock.pause();
    this.#replayTo(Math.max(0, Math.min(this.#clock.durationTicks, Math.round(tick))));
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    document.removeEventListener('visibilitychange', this.#onVisibility);
    cancelAnimationFrame(this.#raf);
    this.#observer.disconnect();
    this.#controls.dispose();
    this.#handles.dispose();
    this.#clearLayers();
    this.#quad.dispose();
    this.#assets.dispose();
    this.#flashEl?.remove();
    this.#grid.geometry.dispose();
    (this.#grid.material as THREE.Material).dispose();
    this.#ground.geometry.dispose();
    this.#ground.material.dispose();
    this.#bloom?.dispose();
    this.#composer?.dispose();
    this.#renderer.dispose();
    this.#renderer.forceContextLoss();
    this.#renderer.domElement.remove();
  }

  #clearLayers(): void {
    for (const l of this.#layers) {
      this.#scene.remove(l.mesh);
      l.mesh.dispose();
      l.mesh.geometry.dispose(); // Per-layer quad clone carrying the lifeOpacity attribute.
      l.material.dispose();
    }
    this.#layers = [];
    for (const t of this.#trails) { this.#scene.remove(t.mesh); t.ribbon.dispose(); t.material.dispose(); }
    this.#trails = [];
    for (const l of this.#lights) { this.#scene.remove(l.light); l.light.dispose(); }
    this.#lights = [];
    for (const m of this.#meshes) { this.#scene.remove(m.mesh); m.mesh.dispose(); m.material.dispose(); }
    this.#meshes = [];
    this.#sims.clear();
    this.#snapshots.clear();
    this.#clearRibbons();
    this.#pathCompile = null;
    this.#pathPlan = null;
    this.#drawnPaths = 0;
    this.#frameSets = null;
  }

  #clearRibbons(): void {
    for (const r of this.#ribbons) {
      this.#scene.remove(r.mesh);
      r.ribbon.dispose();
      r.material.dispose();
    }
    this.#ribbons = [];
    this.#ribbonKey = '';
  }

  /** Compiles the path source at `tick` and uploads it; compile/geometry errors stop playback. */
  #pathTick(tick: number): void {
    const compile = this.#pathCompile;
    if (!compile) return;
    let r: ValidationResult<PathPreviewPlan>;
    try {
      r = compile(tick);
    } catch (e) {
      return this.#fail([{ code: 'INVALID_VALUE', severity: 'error', message: `Path preview failed at tick ${tick}: ${e instanceof Error ? e.message : String(e)}` }]);
    }
    if (!r.ok) return this.#fail(r.errors);
    this.#applyPathPlan(r.value);
  }

  /** (Re)builds ribbon meshes when the layer set changed, then rebuilds geometry for the current camera. */
  #applyPathPlan(plan: PathPreviewPlan): void {
    this.#pathPlan = plan;
    const key = ribbonKey(plan.layers);
    if (key !== this.#ribbonKey) {
      this.#clearRibbons();
      for (const layer of plan.layers) {
        const ribbon = new RibbonGeometry({ maxPoints: MAX_PREVIEW_POINTS });
        const material = materialFor(RIBBON_VERTEX, RIBBON_FRAGMENT, layer);
        material.side = THREE.DoubleSide; // Camera-facing strips can wind either way.
        material.uniforms.uSoftness = { value: ribbonSoftness(layer.blend) };
        material.uniforms.uEndFade = { value: layer.endFade ?? DEFAULT_RIBBON_END_FADE };
        material.uniforms.uFadeHead = { value: 1 };
        const sheet = layer.sprite?.sheet;
        material.uniforms.uUseTex = { value: sheet ? 1 : 0 };
        material.uniforms.uTex = { value: sheet ? this.#assets.sprite(sheet.file) : null };
        material.uniforms.uGrid = { value: new THREE.Vector2(sheet?.columns ?? 1, sheet?.rows ?? 1) };
        material.uniforms.uVariant = { value: layer.sprite?.variant ?? -1 };
        material.uniforms.uTile = { value: layer.uvMode === 'tile' ? layer.uvTileLength : 0 };
        material.uniforms.uScroll = { value: new THREE.Vector2(layer.uvAnim?.scroll[0] ?? 0, layer.uvAnim?.scroll[1] ?? 0) };
        material.uniforms.uDistort = { value: layer.uvAnim?.distort ?? 0 };
        material.uniforms.uTime = this.#effectTime;
        material.uniforms.uNoise = { value: layer.uvAnim?.distort ? this.#assets.noise() : null };
        material.uniforms.uLiquid = { value: layer.liquid ?? 0 };
        const mesh = new THREE.Mesh(ribbon.geometry, material);
        mesh.renderOrder = layerRenderOrder(layer.renderOrderOffset, layer.visualOrder);
        this.#scene.add(mesh);
        this.#ribbons.push({ nodeId: layer.nodeId, ribbon, mesh, material });
      }
      this.#ribbonKey = key;
    }
    this.#updateRibbons();
  }

  /** Billboards every ribbon toward the current camera position. */
  #updateRibbons(): void {
    const plan = this.#pathPlan;
    if (!plan || this.#failed) return;
    const c = this.#camera.position;
    const cameraPosition: Vec3 = [c.x, c.y, c.z];
    let drawn = 0, i = 0;
    try {
      for (; i < plan.layers.length; i++) {
        const layer = plan.layers[i];
        // Inactive (outside window) layers carry no paths and draw nothing.
        drawn += this.#ribbons[i].ribbon.update(layer.active ? layer.paths : [], { cameraPosition, width: layer.width, endFade: layer.endFade, ...ribbonWidthShape(layer.widthOverPath) }).drawnPaths;
      }
    } catch (e) {
      const nodeId = plan.layers[i]?.nodeId;
      return this.#fail([{ code: e instanceof RangeError ? 'BUDGET_EXCEEDED' : 'INVALID_VALUE', severity: 'error', message: `Ribbon geometry failed: ${e instanceof Error ? e.message : String(e)}`, ...(nodeId ? { nodeId } : {}) }]);
    }
    this.#drawnPaths = drawn;
    this.#ribbonCamera.copy(c);
  }

  /** Rebuilds point simulations from tick 0 and/or recompiles the path tick; lands paused. */
  /** 12 seek checkpoints: pristine simulation clones every CHECKPOINT_TICKS, per system, for the current plan only. */
  #checkpoints = new Map<string, ParticleSimulation[]>();
  #checkpointPlan: ParticlePreviewPlan | null = null;
  #checkpoint(id: string, sim: ParticleSimulation): void {
    if (sim.tick % CHECKPOINT_TICKS !== 0) return;
    const list = this.#checkpoints.get(id) ?? [];
    if (list.some(c => c.tick === sim.tick)) return;
    list.push(sim.clone());
    list.sort((a, b) => a.tick - b.tick);
    this.#checkpoints.set(id, list);
    // 07 cache ceiling (64 MiB, estimated from live particles): evict the oldest nonzero checkpoints first; tick 0 stays.
    const bytes = () => [...this.#checkpoints.values()].flat().reduce((s, c) => s + CHECKPOINT_BASE_BYTES + c.liveCount * CHECKPOINT_PARTICLE_BYTES, 0);
    while (bytes() > CHECKPOINT_CEILING_BYTES) {
      let victim: { list: ParticleSimulation[]; i: number } | null = null;
      for (const l of this.#checkpoints.values()) l.forEach((c, i) => { if (c.tick > 0 && (!victim || c.tick < victim.list[victim.i].tick)) victim = { list: l, i }; });
      if (!victim) break;
      const v: { list: ParticleSimulation[]; i: number } = victim;
      v.list.splice(v.i, 1);
    }
  }

  #replayTo(tick: number): void {
    const plan = this.#plan, clock = this.#clock;
    if (!clock || (!plan && !this.#pathCompile)) return;
    this.#failed = false;
    clock.pause(); // Replays always land paused; restart() resumes explicitly.
    clock.seek(tick);
    if (plan) {
      if (this.#checkpointPlan !== plan) { this.#checkpoints.clear(); this.#checkpointPlan = plan; }
      this.#sims.clear();
      for (const t of this.#trails) t.history.clear();
      const reach = Math.max(0, ...this.#trails.map(t => t.layer.historyTicks));
      for (const s of plan.systems) {
        // Resume from the latest checkpoint that still lets trails collect their full history before `end`.
        const end = Math.min(tick, s.descriptor.durationTicks), from = Math.max(0, end - reach);
        const cp = [...(this.#checkpoints.get(s.id) ?? [])].reverse().find(c => c.tick <= from);
        let sim: ParticleSimulation;
        if (cp) sim = cp.clone();
        else {
          const created = ParticleSimulation.create(s.descriptor, { maxLiveParticles: this.#poolSize });
          if (!created.ok) return this.#fail(created.errors.map(e => ({ ...e, nodeId: e.nodeId ?? s.id })));
          sim = created.value;
          this.#checkpoint(s.id, sim);
        }
        this.#sims.set(s.id, sim);
        const id = s.id;
        // Mixed clocks may outlast a system; stop at its own duration as #advanceSims does.
        if (end - sim.tick <= reach) this.#feedTrails(id, sim);
        while (sim.tick < end) {
          const r = sim.step();
          if (!r.ok) return this.#fail(r.errors.map(e => ({ ...e, nodeId: e.nodeId ?? id })));
          this.#checkpoint(id, sim);
          if (end - sim.tick <= reach) this.#feedTrails(id, sim);
        }
      }
      this.#takeSnapshots();
      this.#upload(0);
    }
    this.#pathTick(tick);
    if (!this.#failed) this.#emitFrame(true);
  }

  #advanceSims(ticks: number): void {
    for (let i = 0; i < ticks; i++) {
      for (const [id, sim] of this.#sims) {
        if (sim.tick >= sim.descriptor.durationTicks) continue;
        const r = sim.step();
        if (!r.ok) return this.#fail(r.errors.map(e => ({ ...e, nodeId: e.nodeId ?? id })));
        this.#checkpoint(id, sim);
        this.#feedTrails(id, sim);
      }
    }
    this.#takeSnapshots();
  }

  /** Records one simulated tick into every trail drawn from that system. */
  #feedTrails(systemId: string, sim: ParticleSimulation): void {
    let snap: ParticleState[] | undefined;
    for (const t of this.#trails) if (t.layer.systemId === systemId) t.history.push(sim.tick, snap ??= sim.snapshot().particles);
    // 15 hard limit: trail samples across the effect; stop with an error instead of dropping history.
    const samples = this.#trails.reduce((n, t) => n + t.history.sampleCount, 0);
    if (samples > MAX_TRAIL_SAMPLES) this.#fail([{ code: 'BUDGET_EXCEEDED', severity: 'error', message: `Trails store ${samples} samples at tick ${sim.tick}; the limit is ${MAX_TRAIL_SAMPLES}. Shorten trail history, lower Max points or emit fewer particles.` }]);
  }

  /** Instanced mesh transforms: size × scale × size-over-life, tumble (random axis, spin) or velocity (+Y forward). */
  #updateMeshes(alpha: number): void {
    const step = alpha * PARTICLE_DT, q = new THREE.Quaternion(), qYaw = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), mtx = new THREE.Matrix4(), axis = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
    for (const m of this.#meshes) {
      const ps = this.#snapshots.get(m.layer.systemId) ?? [], n = Math.min(ps.length, this.#poolSize);
      // 15 hard limits: 512 mesh instances and 250k visible triangles; an error, never a silent cap.
      const tris = n * ((m.mesh.geometry.index ? m.mesh.geometry.index.count : m.mesh.geometry.getAttribute('position').count) / 3);
      if (n > MAX_MESH_INSTANCES || tris > MAX_MESH_TRIANGLES) {
        return this.#fail([{ code: 'BUDGET_EXCEEDED', severity: 'error', nodeId: m.layer.nodeId, message: `MeshRenderer "${m.layer.nodeId}" draws ${n} pieces (${Math.round(tris)} triangles); the limits are ${MAX_MESH_INSTANCES} pieces and ${MAX_MESH_TRIANGLES} triangles. Emit fewer or use a simpler mesh.` }]);
      }
      for (let i = 0; i < n; i++) {
        const pt = ps[i], u = lifeFraction(pt.ageTicks, pt.lifetimeTicks, alpha), h = fnv1a32Utf8(pt.parentRandomKey);
        p.set(pt.position[0] + pt.velocity[0] * step, pt.position[1] + pt.velocity[1] * step, pt.position[2] + pt.velocity[2] * step);
        if (m.layer.orientation === 'fixed') {
          const dv = m.layer.direction ?? [0, 1, 0];
          q.setFromUnitVectors(up, axis.set(dv[0], dv[1], dv[2]));
        } else if (m.layer.orientation === 'upright') {
          // +Y up with a deterministic random yaw and a lean of up to `tilt` toward a random horizontal direction.
          const yaw = (h & 1023) / 1023 * Math.PI * 2, lean = ((h >>> 10) & 1023) / 1023 * (m.layer.tilt ?? 0.2), dir = ((h >>> 20) & 1023) / 1023 * Math.PI * 2;
          q.setFromAxisAngle(axis.set(Math.cos(dir), 0, Math.sin(dir)), lean).multiply(qYaw.setFromAxisAngle(up, yaw));
        } else if (m.layer.orientation === 'velocity' && Math.hypot(pt.velocity[0], pt.velocity[1], pt.velocity[2]) > 1e-6) q.setFromUnitVectors(up, axis.set(pt.velocity[0], pt.velocity[1], pt.velocity[2]).normalize());
        else {
          const a = (h & 1023) / 1023 * Math.PI * 2, b = ((h >>> 10) & 1023) / 1023 * 2 - 1, r = Math.sqrt(1 - b * b);
          const angle = (pt.rotation ?? (h >>> 20) / 4096 * Math.PI * 2) + (pt.angularVelocity ?? 0) * (pt.ageTicks + alpha) * PARTICLE_DT * spinAverage(m.layer.spinOverLife, u);
          q.setFromAxisAngle(axis.set(r * Math.cos(a), b, r * Math.sin(a)), angle);
        }
        const k = pt.size * m.layer.scale * sampleLifeCurve(m.size, u);
        s.set(k, k * (m.layer.scaleY ?? 1), k);
        m.mesh.setMatrixAt(i, mtx.compose(p, q, s));
        sampleLifeGradient(m.color, u, rgbaScratch);
        // 09 colour variation: a stable per-piece shade (up to +-40 %) and a slight warm/cool hue shift.
        const cv = m.layer.surface?.variation ?? 0;
        const shade = cv > 0 ? 1 + cv * 0.4 * ((((h >>> 3) & 255) / 255) * 2 - 1) : 1, hue = cv > 0 ? cv * 0.12 * ((((h >>> 11) & 255) / 255) * 2 - 1) : 0;
        m.mesh.setColorAt(i, col.setRGB(rgbaScratch[0] * shade * (1 + hue), rgbaScratch[1] * shade, rgbaScratch[2] * shade * (1 - hue)));
      }
      m.mesh.count = n;
      m.mesh.instanceMatrix.needsUpdate = true;
      if (m.mesh.instanceColor) m.mesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Keyframed knobs (graph/keyframes.ts): layer values that change over effect time — material opacity, emission,
   * colour shift, colour and part grade; mesh colour over life; light colour, intensity and range.
   */
  #applyAnimation(alpha: number): void {
    const tick = (this.#clock ? this.#clock.tick : 0) + alpha;
    const shader = (m: THREE.ShaderMaterial, base: { color: { srgb: string; alpha: number }; opacity: number; emission: number; hueShift?: number; grade?: ColorGrade }, a: LayerAnimation) => {
      const v = animatedValues(a, tick), u = m.uniforms;
      if (v.has('color.srgb')) u.uColor.value.setStyle(v.get('color.srgb') as string);
      if (v.has('opacity') || v.has('color.alpha')) u.uAlpha.value = (v.get('color.alpha') as number ?? base.color.alpha) * (v.get('opacity') as number ?? base.opacity);
      if (v.has('emission')) u.uEmission.value = v.get('emission') as number;
      if (v.has('hueShift')) u.uHue.value = ((v.get('hueShift') as number) * Math.PI) / 180;
      if (base.grade && [...v.keys()].some(k => k.startsWith('grade.'))) {
        const g = { ...base.grade, ...Object.fromEntries([...v].filter(([k]) => k.startsWith('grade.')).map(([k, x]) => [k.slice(6), x])) } as ColorGrade;
        u.uGrade.value.set((((g.hue / 360) % 1) + 1) % 1, g.sGain, g.sAdd, g.vGain);
      }
    };
    for (const l of this.#layers) if (l.layer.animation) shader(l.material, l.layer, l.layer.animation);
    for (const t of this.#trails) if (t.layer.animation) shader(t.material, t.layer, t.layer.animation);
    for (const m of this.#meshes) {
      const a = m.layer.animation;
      if (!a) continue;
      const v = animatedValues(a, tick), mat = m.material as THREE.MeshBasicMaterial & { emissive?: THREE.Color };
      const colour = new THREE.Color().setStyle((v.get('color.srgb') as string | undefined) ?? m.layer.color.srgb), emission = (v.get('emission') as number | undefined) ?? m.layer.emission;
      if (mat.emissive) { mat.color.copy(colour); mat.emissive.copy(colour).multiplyScalar(emission); } else mat.color.copy(colour).multiplyScalar(1 + emission);
      if (v.has('opacity')) m.opacity = v.get('opacity') as number;
      const stops = [...v].filter(([k]) => k.startsWith('colorOverLife.'));
      if (stops.length) {
        const g = structuredClone(m.layer.colorOverLife);
        for (const [k, x] of stops) setPath(g, k.split('.').slice(1), x);
        m.color = compileLifeGradient(g);
      }
    }
  }

  /** Light intensity = peak × window curve × (1 − flicker·noise), zero outside the window. */
  #updateLights(alpha: number): void {
    const tick = (this.#clock ? this.#clock.tick : 0) + alpha;
    for (const [li, { layer: l, light, curve }] of this.#lights.entries()) {
      if (l.animation) {
        const v = animatedValues(l.animation, tick);
        if (v.has('color.srgb')) light.color.setStyle(v.get('color.srgb') as string);
        light.distance = (v.get('range') as number | undefined) ?? l.range;
      }
      const inside = tick >= l.startTick && tick < l.endTick;
      const u = (tick - l.startTick) / Math.max(1, l.endTick - l.startTick);
      light.intensity = lightIntensityAt(l, curve, tick);
      const ts = this.#lights[li].tint;
      if (ts && inside) {
        const own: Vec3 = [...ts.base] as Vec3;
        if (ts.cow) { sampleLifeGradient(ts.cow, Math.min(1, Math.max(0, u)), rgbaScratch); own[0] *= rgbaScratch[0]; own[1] *= rgbaScratch[1]; own[2] *= rgbaScratch[2]; }
        const c = tintTarget(own, ts, l.pathTint, l.pathTrack ?? 0, tick);
        light.color.setRGB(c[0], c[1], c[2]);
      }
      if (l.track) { const p = l.track.positions[Math.max(0, Math.min(l.track.positions.length - 1, Math.floor(tick) - l.track.startTick))]; light.position.set(p[0], p[1], p[2]); }
    }
  }

  /** Rebuilds trail ribbons for the current tick, interpolated heads and camera. */
  #updateTrails(alpha: number): void {
    if (!this.#trails.length || !this.#clock) return;
    const c = this.#camera.position, cameraPosition: Vec3 = [c.x, c.y, c.z], step = alpha * PARTICLE_DT;
    for (const t of this.#trails) {
      const sim = this.#sims.get(t.layer.systemId), tick = sim ? sim.tick : 0;
      const heads = new Map<string, Vec3>();
      for (const p of this.#snapshots.get(t.layer.systemId) ?? []) heads.set(p.id, [p.position[0] + p.velocity[0] * step, p.position[1] + p.velocity[1] * step, p.position[2] + p.velocity[2] * step]);
      const paths = t.history.paths(tick, heads), ts = t.tint;
      if (ts) {
        const own: Vec3 = [...ts.base] as Vec3, w = t.layer.window;
        if (ts.cow && w) { sampleLifeGradient(ts.cow, Math.min(1, Math.max(0, (tick + alpha - w[0]) / Math.max(1, w[1] - w[0]))), rgbaScratch); own[0] *= rgbaScratch[0]; own[1] *= rgbaScratch[1]; own[2] *= rgbaScratch[2]; }
        for (const p of paths) { const c = tintTarget(own, ts, t.layer.pathTint, p.track, tick + alpha); p.tint = [c[0] / Math.max(0.02, ts.base[0]), c[1] / Math.max(0.02, ts.base[1]), c[2] / Math.max(0.02, ts.base[2])]; }
      }
      const sp = t.layer.spiral, drawn = sp ? paths.map(p => ({ ...p, points: spiralPoints(p.points, sp, (tick + alpha) * PARTICLE_DT) })) : paths;
      t.ribbon.update(drawn, { cameraPosition, width: t.layer.width, endFade: t.layer.endFade, fadeHead: false, ...ribbonWidthShape(t.layer.widthOverTrail) });
    }
  }

  /** Allocates new particle state arrays per call (per advanced tick); render buffers are reused. */
  #takeSnapshots(): void {
    for (const [id, sim] of this.#sims) this.#snapshots.set(id, sim.snapshot().particles);
  }

  #fail(errors: Diagnostic[]): void {
    if (this.#disposed) return;
    this.#failed = true;
    this.#suspended = false;
    this.#clock?.pause();
    this.#snapshots.clear();
    for (const l of [...this.#layers, ...this.#meshes]) l.mesh.count = 0;
    for (const t of this.#trails) { t.history.clear(); t.ribbon.geometry.setDrawRange(0, 0); }
    for (const l of this.#lights) l.light.intensity = 0;
    // Path mode keeps its compile function (restart/scrub retry) but drops all ribbon output.
    this.#clearRibbons();
    this.#pathPlan = null;
    this.#drawnPaths = 0;
    this.#callbacks.onError?.(errors);
    if (this.#disposed) return; // The callback may have disposed the viewport.
    this.#emitFrame(true);
  }

  /** Writes particle positions/sizes into existing instance buffers; alpha interpolates within a tick. */
  #upload(alpha: number): void {
    const step = alpha * PARTICLE_DT;
    for (const l of this.#layers) {
      const particles = this.#snapshots.get(l.layer.systemId);
      const simTick = this.#sims.get(l.layer.systemId)?.tick ?? 0;
      const n = particles ? Math.min(particles.length, this.#poolSize) : 0;
      const m = l.mesh.instanceMatrix.array as Float32Array;
      const opAttr = l.mesh.geometry.getAttribute('lifeOpacity') as THREE.InstancedBufferAttribute;
      const op = opAttr.array as Float32Array;
      const g = l.mesh.geometry;
      const colAttr = g.getAttribute('lifeColor') as THREE.InstancedBufferAttribute, spinAttr = g.getAttribute('spinAngle') as THREE.InstancedBufferAttribute, velAttr = g.getAttribute('worldVelocity') as THREE.InstancedBufferAttribute;
      const col = colAttr.array as Float32Array, spin = spinAttr.array as Float32Array, vel = velAttr.array as Float32Array;
      const cellAttr = g.getAttribute('cell') as THREE.InstancedBufferAttribute, cells = cellAttr.array as Float32Array, sprite = l.layer.sprite;
      const mixAttr = g.getAttribute('cellMix') as THREE.InstancedBufferAttribute, mix = mixAttr.array as Float32Array;
      const seedAttr = g.getAttribute('lifeSeed') as THREE.InstancedBufferAttribute, seeds = seedAttr.array as Float32Array;
      // Normal blending needs back-to-front order; additive does not.
      let order: ParticleState[] = particles ? (particles as ParticleState[]).slice(0, n) : [];
      if (l.layer.blend === 'normal' && n > 1) {
        const c = this.#camera.position, d2 = (q: ParticleState) => (q.position[0] - c.x) ** 2 + (q.position[1] - c.y) ** 2 + (q.position[2] - c.z) ** 2;
        order = order.map(q => [d2(q), q] as const).sort((a, b) => b[0] - a[0]).map(e => e[1]);
      }
      for (let i = 0; i < n; i++) {
        const p = order[i];
        if (sprite) {
          const b = spriteCellBlend(sprite.sheet, sprite.mode, sprite.fps, lifeFraction(p.ageTicks, p.lifetimeTicks, alpha), (p.ageTicks + alpha) * PARTICLE_DT, fnv1a32Utf8(p.parentRandomKey) / 4294967296, sprite.randomStart, sprite.variant, sprite.loop !== false);
          cells[i] = b.cell; mix[i * 2] = b.next; mix[i * 2 + 1] = sprite.crossfade ? b.t : 0;
        }
        const u = lifeFraction(p.ageTicks, p.lifetimeTicks, alpha);
        seeds[i * 2] = u; seeds[i * 2 + 1] = (fnv1a32Utf8(p.id) % 4096) / 4096;
        const o = i * 16, s = p.size * sampleLifeCurve(l.sizeSampler, u);
        sampleLifeGradient(l.colorSampler, u, rgbaScratch);
        if (l.tint && l.layer.pathTint) {
          // Colour by path: blend this particle's colour toward its path's colour (the shader multiplies by the layer colour).
          const b = l.tint.base, own: Vec3 = [b[0] * rgbaScratch[0], b[1] * rgbaScratch[1], b[2] * rgbaScratch[2]];
          const c = tintTarget(own, l.tint, l.layer.pathTint, p.track ?? 0, simTick + alpha, Math.max(rgbaScratch[0], rgbaScratch[1], rgbaScratch[2]));
          rgbaScratch[0] = c[0] / Math.max(0.02, b[0]); rgbaScratch[1] = c[1] / Math.max(0.02, b[1]); rgbaScratch[2] = c[2] / Math.max(0.02, b[2]);
        }
        col[i * 3] = rgbaScratch[0]; col[i * 3 + 1] = rgbaScratch[1]; col[i * 3 + 2] = rgbaScratch[2];
        op[i] = sampleLifeCurve(l.opacitySampler, u) * rgbaScratch[3];
        spin[i] = p.rotation === undefined ? 0 : p.rotation + (p.angularVelocity ?? 0) * (p.ageTicks + alpha) * PARTICLE_DT * spinAverage(l.layer.spinOverLife, lifeFraction(p.ageTicks, p.lifetimeTicks, alpha));
        vel[i * 3] = p.velocity[0]; vel[i * 3 + 1] = p.velocity[1]; vel[i * 3 + 2] = p.velocity[2];
        m[o] = s; m[o + 1] = 0; m[o + 2] = 0; m[o + 3] = 0;
        m[o + 4] = 0; m[o + 5] = s; m[o + 6] = 0; m[o + 7] = 0;
        m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = s; m[o + 11] = 0;
        m[o + 12] = p.position[0] + p.velocity[0] * step;
        m[o + 13] = p.position[1] + p.velocity[1] * step;
        m[o + 14] = p.position[2] + p.velocity[2] * step;
        m[o + 15] = 1;
      }
      l.mesh.count = n;
      // Upload only the live particles' slice of each pool-sized buffer, not the whole pool.
      for (const a of [l.mesh.instanceMatrix, opAttr, colAttr, spinAttr, velAttr, cellAttr, mixAttr, seedAttr]) {
        a.clearUpdateRanges();
        if (n > 0) a.addUpdateRange(0, n * a.itemSize);
        a.needsUpdate = true;
      }
    }
    this.#updateTrails(alpha);
    this.#applyAnimation(alpha);
    this.#updateLights(alpha);
    this.#updateMeshes(alpha);
  }

  #lastEmitAt = 0;
  #emitFrame(force: boolean): void {
    const cb = this.#callbacks.onFrame;
    const clock = this.#clock;
    const tick = clock ? clock.tick : 0;
    const playing = clock ? clock.playing : false;
    const suspended = this.#suspended;
    if (this.#disposed || !cb) return;
    if (!force && tick === this.#lastTick && playing === this.#lastPlaying && suspended === this.#lastSuspended) return;
    // 15 "transport display to 10 Hz": while playing, tick-only changes reach the editor at most every 100 ms (each one
    // re-renders the whole editor); play/pause/suspend changes, seeks (force) and the final tick are sent at once.
    const now = performance.now(), atEnd = clock ? tick >= clock.durationTicks : false;
    if (!force && playing && playing === this.#lastPlaying && suspended === this.#lastSuspended && !atEnd && now - this.#lastEmitAt < 100) return;
    this.#lastEmitAt = now;
    this.#lastTick = tick;
    this.#lastPlaying = playing;
    this.#lastSuspended = suspended;
    let live = this.#drawnPaths;
    for (const ps of this.#snapshots.values()) live += ps.length;
    const first = this.#plan?.systems[0];
    const ps = first ? this.#snapshots.get(first.id) : undefined;
    const mode = this.#pathCompile ? (this.#plan ? 'mixed' : 'paths') : this.#plan ? 'points' : 'none';
    cb({
      tick, playing, suspended, live, mode, ...(playing && now < this.#behindUntil ? { catchingUp: true } : {}),
      durationTicks: clock ? clock.durationTicks : 0,
      sampleParticleId: first && ps && ps.length ? namespacedParticleId(first.id, ps[0].id) : '',
    });
  }

  /**
   * 15/T37 benchmark primitive: draws the current tick once, synchronously, and waits for the GPU (gl.finish), so
   * the cost of a frame can be measured even where the browser throttles requestAnimationFrame.
   */
  /** 06 Solo: only these sink nodes are drawn (null clears the mask). Never changes the effect or its timing. */
  setSoloMask(ids: ReadonlySet<string> | null): void {
    this.#solo = ids && ids.size ? new Set(ids) : ids ? new Set() : null;
  }

  #applySolo(): void {
    const s = this.#solo, on = (id: string) => !s || s.has(id);
    for (const l of this.#layers) l.mesh.visible = on(l.layer.nodeId);
    for (const t of this.#trails) t.mesh.visible = on(t.nodeId);
    for (const l of this.#lights) l.light.visible = on(l.layer.nodeId);
    for (const m of this.#meshes) m.mesh.visible = on(m.layer.nodeId);
    for (const r of this.#ribbons) r.mesh.visible = on(r.nodeId);
  }

  measureFrame(): { cpuMs: number; totalMs: number } {
    const gl = this.#renderer.getContext(), t0 = performance.now();
    if (this.#plan && this.#clock) this.#upload(0);
    this.#applySolo();
    this.#applyHighlight();
    this.#renderer.info.reset(); // Counters cover the whole frame (every composer pass), not just the last one.
    if (this.#composer) this.#composer.render(); else this.#renderer.render(this.#scene, this.#camera);
    const t1 = performance.now();
    gl.finish();
    return { cpuMs: t1 - t0, totalMs: performance.now() - t0 };
  }

  #behindUntil = 0;
  #loop = (now: number): void => {
    if (this.#disposed) return;
    this.#raf = requestAnimationFrame(this.#loop);
    if (this.#exporting || this.#contextLost) return; // Offline export owns the renderer while it runs. // Nothing can be drawn until the browser restores the GPU context.
    const raw = this.#lastTime < 0 ? 0 : Math.max(0, (now - this.#lastTime) / 1000), dt = Math.min(MAX_FRAME_SECONDS, raw);
    // 07: a slow frame while playing (≥ 100 ms, i.e. under 10 fps) flags "Catching up"; no simulation tick is ever dropped.
    if (raw >= 0.1 && this.#clock?.playing && document.visibilityState === 'visible') this.#behindUntil = now + 1000;
    this.#lastTime = now;
    const clock = this.#clock;
    if (clock && clock.playing && !this.#failed) {
      const r = clock.advance(dt);
      if (r.ticksAdvanced > 0 && this.#plan) this.#advanceSims(r.ticksAdvanced);
      // Paths are a pure function of the tick: compile only the landing tick, no interpolation.
      if (r.ticksAdvanced > 0 && !this.#failed) this.#pathTick(clock.tick);
      if (this.#plan && !this.#failed) this.#upload(clock.alpha);
      if (r.reachedEnd && this.#looping && !this.#failed) { this.restart(); this.#callbacks.onLoop?.(); }
    }
    this.#emitFrame(false);
    if (this.#disposed) return; // onFrame may have disposed the viewport; never render after dispose.
    this.#controls.update();
    // Re-billboard ribbons when orbiting (damping keeps moving the camera after input stops).
    if (this.#pathPlan && !this.#camera.position.equals(this.#ribbonCamera)) this.#updateRibbons();
    if (this.#disposed) return;
    // Presentation (flash overlay, camera impulse) applies to this rendered frame only; orbit state is untouched.
    const pres = this.#reducedMotion ? null : this.#presentation, t = (this.#clock ? this.#clock.tick + this.#clock.alpha : 0);
    this.#effectTime.value = t * PARTICLE_DT;
    let shaken = false;
    const cam = this.#camera, savedPos = cam.position.clone(), savedQuat = cam.quaternion.clone();
    if (pres) {
      let flash = 0, color = '#ffffff';
      for (const f of pres.flashes) { const u = (t - f.tick) / f.durationTicks; if (u >= 0 && u < 1) { const a = f.alpha * (1 - u); if (a > flash) { flash = a; color = f.color.srgb; } } }
      if (this.#flashEl) { this.#flashEl.style.opacity = String(flash); this.#flashEl.style.background = color; }
      shaken = this.#shakeCamera(pres.impulses, t);
    } else if (this.#flashEl) this.#flashEl.style.opacity = '0';
    this.#applySolo();
    this.#applyHighlight();
    this.#renderer.info.reset(); // Counters cover the whole frame (every composer pass), not just the last one.
    if (this.#composer) this.#composer.render();
    else this.#renderer.render(this.#scene, this.#camera);
    if (shaken) { cam.position.copy(savedPos); cam.quaternion.copy(savedQuat); }
  };

  /** Moves the camera by the effect's impulses at tick `t`; the caller restores it after the render. */
  #shakeCamera(impulses: PresentationPlan['impulses'], t: number): boolean {
    const s = cameraShakeAt(impulses, t);
    if (!s) return false;
    this.#camera.position.x += s.x; this.#camera.position.y += s.y; this.#camera.position.z += s.z;
    this.#camera.rotateZ(s.roll);
    return true;
  }

  /** 12 "dark/light background" inspection: arena backdrop and floor colours only; effects are unchanged. */
  setBackground(mode: 'dark' | 'light' | 'black'): void {
    const light = mode === 'light';
    // black: pure black, so the canvas can be screen-blended over the page (the first-visit intro).
    (this.#scene.background as THREE.Color).set(light ? 0xb9bec8 : mode === 'black' ? 0x000000 : 0x0b0d12);
    if (light) this.#ground.material.color.set(0x8a9099); else this.#ground.material.color.copy(DARK_FLOOR);
    if (!this.#disposed) this.#emitFrame(true);
  }

  #presentation: ParticlePreviewPlan['presentation'] | null = null;
  #flashEl: HTMLDivElement | null = null;
  /** 08/12: presentation effects obey prefers-reduced-motion. */
  #reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** 12: explicit reduced-effects switch (overrides the system preference for this viewport). */
  setReducedEffects(on: boolean): void { this.#reducedMotion = on; if (!this.#disposed) this.#emitFrame(true); }
  #looping = false;
  /** 12 transport Loop: at the end, restart from tick 0 with the same seed. */
  setLoop(on: boolean): void { this.#looping = on; }
  /** 12 view tools: floor grid on/off (preview only). */
  setGrid(on: boolean): void { this.#grid.visible = on; this.#handles.showMarkers(on); }
  /** Shows or hides the floor plane (the first-visit intro plays its effect on an empty black stage). */
  setFloor(on: boolean): void { this.#ground.visible = on; if (!this.#disposed) this.#emitFrame(true); }
  /** 12 transport speed (.25x/.5x/1x); preview-only, kept across recompiles. */
  #speed = 1;
  setSpeed(speed: number): void { this.#speed = speed; this.#clock?.setSpeed(speed); }

  /** Glow (bloom) on/off for inspection (08 "Provide glow-off inspection"); tone mapping stays identical. */
  setGlow(on: boolean): void {
    this.#glowWanted = on;
    if (this.#bloom) this.#bloom.enabled = on && this.#profile !== 'economy';
    if (!this.#disposed) this.#emitFrame(true);
  }

  get glow(): boolean { return this.#bloom?.enabled ?? false; }
  /**
   * WP24/T38 resource check: what this viewport holds in its scene (objects, unique geometries, materials and
   * textures reachable from it), so repeated loads can be shown to plateau instead of growing.
   */
  resourceStats(): { objects: number; geometries: number; materials: number; textures: number; contextLost: boolean } {
    let objects = 0;
    const geos = new Set<unknown>(), mats = new Set<THREE.Material>(), texs = new Set<unknown>();
    this.#scene.traverse(o => {
      objects++;
      const m = o as THREE.Mesh;
      if (m.geometry) geos.add(m.geometry);
      for (const mat of m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : []) {
        mats.add(mat);
        for (const v of Object.values(mat as unknown as Record<string, unknown>)) if (v instanceof THREE.Texture) texs.add(v);
        const u = (mat as THREE.ShaderMaterial).uniforms;
        if (u) for (const x of Object.values(u)) if (x?.value instanceof THREE.Texture) texs.add(x.value);
      }
    });
    return { objects, geometries: geos.size, materials: mats.size, textures: texs.size, contextLost: this.#contextLost };
  }
  /** The effect's own glow settings (EffectOutput glowStrength / glowRadius / glowThreshold). */
  setGlowSettings(s: { strength: number; radius: number; threshold: number; limit: number }): void {
    if (!this.#bloom) return;
    this.#bloom.strength = s.strength; this.#bloom.radius = s.radius; this.#bloom.threshold = s.threshold;
    this.#bloom.materialHighPassFilter.uniforms.uGlowLimit.value = s.limit;
    this.#emitFrame(true);
  }

  /**
   * 15 preview profiles: reference (device pixel ratio up to 2, full glow), balanced (default: pixel ratio up to 1.5,
   * at most 1920×1080 internal pixels), economy (at most 1280×720, glow off). Rendering quality only - the
   * document, seed and simulation are never changed.
   */
  #profile: 'reference' | 'balanced' | 'economy' = 'balanced';
  setQualityProfile(profile: 'reference' | 'balanced' | 'economy'): void {
    this.#profile = profile;
    if (this.#bloom) this.#bloom.enabled = profile === 'economy' ? false : this.#glowWanted;
    this.#resize();
    if (!this.#disposed) this.#emitFrame(true);
  }
  get qualityProfile(): 'reference' | 'balanced' | 'economy' { return this.#profile; }
  #glowWanted = true;


  // ---------- offline media export ----------
  // Deterministic, not real time: the caller seeks a tick, renders it (one or several passes) and reads the pixels
  // back. The live loop is parked while exporting; grid, floor and Source/Target markers are hidden.
  #exporting = false;
  #exportSize: { width: number; height: number } | null = null;
  #exportSaved: { grid: boolean; ground: boolean; background: number; bloom: boolean } | null = null;
  #exportTarget: THREE.WebGLRenderTarget | null = null;
  #exportQuad: FullScreenQuad | null = null;

  /** Parks the live loop and switches to a fixed width x height render (pixel ratio 1) without floor, grid or markers. */
  beginExport(width: number, height: number): void {
    if (this.#disposed || this.#exporting) return;
    this.#exporting = true;
    this.#clock?.pause();
    this.#exportSaved = { grid: this.#grid.visible, ground: this.#ground.visible, background: (this.#scene.background as THREE.Color).getHex(), bloom: this.#bloom?.enabled ?? false };
    this.#grid.visible = false; this.#ground.visible = false;
    this.#handles.hideAll(true);
    this.exportResize(width, height);
    this.#exportQuad?.dispose();
    this.#exportQuad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D tSrc; varying vec2 vUv; void main() { gl_FragColor = texture2D(tSrc, vUv); }',
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    }));
  }

  /** Changes the export render size (the auto-fit refinement renders small previews, then returns to the real size). */
  exportResize(width: number, height: number): void {
    if (!this.#exporting) return;
    this.#exportSize = { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
    this.#resize();
    this.#exportTarget?.dispose();
    this.#exportTarget = new THREE.WebGLRenderTarget(this.#exportSize.width, this.#exportSize.height, { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  }

  /**
   * Moves the camera in its view plane by (ndcX, ndcY) half-frames (x right, y up, measured at the target depth) and then
   * dollies toward the target by `scale` (< 1 zooms in). The auto-fit refinement uses it to centre and fill the frame.
   */
  exportShiftZoom(ndcX: number, ndcY: number, scale: number): void {
    const cam = this.#camera, target = this.#controls.target;
    const offset = cam.position.clone().sub(target), dist = offset.length();
    const halfH = dist * Math.tan((cam.fov * Math.PI) / 360), halfW = halfH * cam.aspect;
    cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const shift = right.multiplyScalar(ndcX * halfW).add(up.multiplyScalar(ndcY * halfH));
    target.add(shift);
    const k = Math.min(1.6, Math.max(0.1, scale));
    cam.position.copy(target).add(offset.multiplyScalar(k));
    const d = dist * k;
    cam.near = Math.max(1e-4, d / 1000); cam.far = Math.max(200, d * 10);
    cam.updateProjectionMatrix();
    this.#controls.update();
    this.#userOrbited = true; this.#frameSets = null;
  }

  endExport(): void {
    if (!this.#exporting) return;
    const s = this.#exportSaved;
    this.#exporting = false;
    this.#exportSize = null;
    this.#exportTarget?.dispose(); this.#exportTarget = null;
    (this.#exportQuad?.material as THREE.Material | undefined)?.dispose(); this.#exportQuad?.dispose(); this.#exportQuad = null;
    if (s && !this.#disposed) {
      this.#grid.visible = s.grid; this.#ground.visible = s.ground;
      this.#handles.hideAll(false);
      (this.#scene.background as THREE.Color).setHex(s.background);
      if (this.#bloom) this.#bloom.enabled = s.bloom;
      if (this.#outputPass) this.#outputPass.enabled = true;
      if (this.#composer) this.#composer.renderToScreen = true;
      this.#resize();
    }
  }

  /** Current camera, for "use the editor's view" exports. */
  cameraPose(): { position: Vec3; target: Vec3; fov: number } {
    const p = this.#camera.position, t = this.#controls.target;
    return { position: [p.x, p.y, p.z], target: [t.x, t.y, t.z], fov: this.#camera.fov };
  }

  /** True once every sprite atlas / imported texture the scene references has decoded (exports wait for this). */
  texturesReady(): boolean {
    return this.#assets.ready;
  }

  /** Lands on `tick` (deterministic replay) and returns false if the effect failed to simulate there. */
  exportSeek(tick: number): boolean {
    this.#failed = false;
    this.seek(tick);
    return !this.#failed;
  }

  /** Adds the world-space bounds of everything drawn at the current tick (particles and ribbons) to `out`. */
  exportBounds(out: FramePointSet[]): void {
    if (this.#plan) currentParticleFrameSets(this.#plan, this.#snapshots, out);
    if (this.#pathPlan) appendFrameSets(this.#pathPlan, out);
  }

  /** Fits `sets` into the view from the current viewing direction (export "fit effect": sets cover every exported tick). */
  exportFit(sets: FramePointSet[], fill = 0.9): boolean {
    const cam = this.#camera, target = this.#controls.target, dir = cam.position.clone().sub(target);
    const f = framePoints(sets, { viewDirection: [dir.x, dir.y, dir.z], fovDeg: cam.fov, aspect: cam.aspect, fill, minHalfExtent: 0.75 });
    if (!f) return false;
    target.set(f.target[0], f.target[1], f.target[2]);
    cam.position.set(f.position[0], f.position[1], f.position[2]);
    cam.near = Math.max(1e-4, f.distance / 1000);
    cam.far = Math.max(200, f.distance * 10);
    cam.updateProjectionMatrix();
    this.#controls.update();
    this.#frameSets = null; this.#userOrbited = true;
    return true;
  }

  /**
   * One offline draw of the current tick, read back as float RGBA (rows top to bottom, width*height*4).
   * `linear` skips the output transform (ACES + sRGB) and returns scene-linear HDR; otherwise the values are the
   * display-referred 0..1 colours the editor shows. `background` is the scene colour in LINEAR units. `bloom` false
   * draws without glow. `presentation` applies the camera shake of the effect; its screen flash is reported, not
   * drawn (the caller blends it so transparent exports can leave it out).
   */
  exportRender(o: { background: readonly [number, number, number]; bloom: boolean; linear: boolean; presentation?: boolean }): { data: Float32Array; width: number; height: number; flash: { alpha: number; color: string } | null } {
    const comp = this.#composer, size = this.#exportSize, rt = this.#exportTarget, quad = this.#exportQuad;
    if (!comp || !size || !rt || !quad || !this.#exporting) throw new Error('exportRender needs beginExport() first.');
    const { width, height } = size, bg = this.#scene.background as THREE.Color;
    bg.setRGB(o.background[0], o.background[1], o.background[2]);
    if (this.#bloom) this.#bloom.enabled = o.bloom && this.#glowWanted && this.#profile !== 'economy';
    if (this.#outputPass) this.#outputPass.enabled = !o.linear;
    comp.renderToScreen = false;
    const t = this.#clock ? this.#clock.tick + this.#clock.alpha : 0;
    if (this.#plan && this.#clock) this.#upload(0);
    if (this.#pathPlan) this.#updateRibbons(); // Ribbons billboard toward the (possibly re-fitted) camera.
    this.#effectTime.value = t * PARTICLE_DT;
    this.#applySolo();
    this.#applyHighlight();
    const cam = this.#camera, savedPos = cam.position.clone(), savedQuat = cam.quaternion.clone();
    let flash: { alpha: number; color: string } | null = null;
    const pres = o.presentation && !this.#reducedMotion ? this.#presentation : null;
    if (pres) {
      let best = 0, color = '#ffffff';
      for (const f of pres.flashes) { const u = (t - f.tick) / f.durationTicks; if (u >= 0 && u < 1) { const a = f.alpha * (1 - u); if (a > best) { best = a; color = f.color.srgb; } } }
      if (best > 0) flash = { alpha: best, color };
      this.#shakeCamera(pres.impulses, t);
    }
    this.#renderer.info.reset();
    comp.render(0);
    cam.position.copy(savedPos); cam.quaternion.copy(savedQuat);
    // The composer leaves its final image in readBuffer (RenderPass/Bloom draw into it; OutputPass swaps it in).
    (quad.material as THREE.ShaderMaterial).uniforms.tSrc.value = comp.readBuffer.texture;
    const prev = this.#renderer.getRenderTarget();
    this.#renderer.setRenderTarget(rt);
    quad.render(this.#renderer);
    const raw = new Float32Array(width * height * 4);
    this.#renderer.readRenderTargetPixels(rt, 0, 0, width, height, raw);
    this.#renderer.setRenderTarget(prev);
    // WebGL rows run bottom to top.
    const data = new Float32Array(raw.length), row = width * 4;
    for (let y = 0; y < height; y++) data.set(raw.subarray((height - 1 - y) * row, (height - y) * row), y * row);
    return { data, width, height, flash };
  }

  #resize(): void {
    if (this.#disposed) return;
    const ex = this.#exportSize;
    const w = ex ? ex.width : Math.max(1, this.#container.clientWidth), h = ex ? ex.height : Math.max(1, this.#container.clientHeight);
    const dpr = window.devicePixelRatio || 1, p = this.#profile;
    // Offline export renders exactly width x height device pixels.
    const cap = ex ? 1 : p === 'reference' ? Math.min(2, dpr) : p === 'balanced' ? Math.min(1.5, dpr, Math.sqrt((1920 * 1080) / (w * h))) : Math.min(1, Math.sqrt((1280 * 720) / (w * h)));
    this.#renderer.setPixelRatio(Math.max(0.25, cap));
    this.#renderer.setSize(w, h, false);
    this.#composer?.setPixelRatio(this.#renderer.getPixelRatio());
    this.#composer?.setSize(w, h);
    this.#camera.aspect = w / h;
    this.#camera.updateProjectionMatrix();
    this.#framePaths();
  }
}
