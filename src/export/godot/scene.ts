// Godot 4 export: our effect -> a text scene (.tscn) of GPUParticles3D nodes driven by an AnimationPlayer.
//
// Built from the engine-neutral IR the Unreal exporter already produces (src/export/unreal/fromPlan.ts: rates, bursts,
// shapes, forces, life curves, flipbooks, lights, moving sources), converted back to Godot's units: Godot is metres,
// right-handed, +Y up like VFX Studio, so the conversion is just cm -> m and Unreal's Y/Z swap undone. Unlike Niagara's
// stock templates, Godot's ParticleProcessMaterial takes size, colour and alpha over life as curves directly, so those
// export exactly. Timing (when each emitter runs, when bursts fire, a moving source, light intensity) lives in one
// "play" animation that autoplays. The scene origin is the Source anchor.
import type { UeEmitter, UeLight, UeMeshEmitter, UeParticleTrail, UeRibbon, UnrealEffect } from '../unreal/types.ts';
import { builtinMeshObj, isBuiltinMesh } from '../meshObj.ts';
import { bodiesJson, VFX_BODIES_GD } from './vfx_bodies.gd.ts';
import { VFX_RIBBONS_GD } from './vfx_ribbons.gd.ts';
import { VFX_SHAKE_GD } from './vfx_shake.gd.ts';
import { mergedBurstsMessage, splitSpawns } from '../spawnSplit.ts';
import { EVEN_LIFE_MESSAGE, evenFlow } from '../flowKeys.ts';
import { headTrailRibbon } from '../headTrail.ts';
import { spriteShader, type SpriteShaderOptions } from './spriteShader.ts';
import { VORTEX_RES, vortexCubes, type VortexCube } from './vortexField.ts';
import { reportSections, sharedReport, type ReportItem, type SettingCode } from '../report.ts';

/** Linear -> sRGB encoding, also above 1 (Godot decodes source_color values with the same curve). */
export const srgbEncode = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);

/** A trail whose particle rides the moving source (a projectile's comet tail): baked into ribbons.json. */
const ridesAnchor = (e: UeEmitter) => !!(e.attachToSource && e.sourceTrack?.length && e.shape.kind === 'point'
  && e.speedCmSMax === 0 && e.acceleration.every(v => v === 0) && !e.noise && !e.vortex && !e.attract && !e.flow);

/** The editor's trail strip (RIBBON_FRAGMENT, additive softness 1): brightness across the width 1 - smoothstep(0, 1, |v|). */
function softBand(res: Resources): string {
  const xs = Array.from({ length: 17 }, (_, i) => i / 16);
  const v = (x: number) => { const u = Math.abs(2 * x - 1); return 1 - u * u * (3 - 2 * u); };
  const g = res.add('Gradient', [`offsets = PackedFloat32Array(${xs.map(n).join(', ')})`, `colors = PackedColorArray(${xs.map(x => { const c = n(v(x)); return `${c}, ${c}, ${c}, 1.0`; }).join(', ')})`]);
  return res.add('GradientTexture2D', [`gradient = ${g}`, 'width = 64', 'height = 2', 'fill_from = Vector2(0, 0)', 'fill_to = Vector2(1, 0)']);
}

const srgbDecode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

export type GodotReportItem = ReportItem;
/** Settings this exporter draws, so the shared format's "not exported" items for them do not apply. */
const HANDLES: SettingCode[] = ['depthTest', 'groundFade', 'spinOverLife', 'forceGain', 'shake'];
export type GodotScene = { name: string; tscn: string; textures: string[]; report: GodotReportItem[]; resPath: string;
  /** Extra text files of the package (beams: ribbons.json + vfx_ribbons.gd), relative to the package folder. */
  files: { path: string; text: string }[] };

type V3 = [number, number, number];
/** Unreal IR (cm, x, y=our z, z=our y) -> Godot (m, x, y up, z). */
const fromUe = (p: readonly number[]): V3 => [p[0] / 100, p[2] / 100, p[1] / 100];
const dirFromUe = (p: readonly number[]): V3 => { const v: V3 = [p[0], p[2], p[1]]; const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const n = (x: number) => { const r = Math.round(x * 10000) / 10000; return Number.isInteger(r) ? `${r}.0` : String(r); };
const vec3 = (v: readonly number[]) => `Vector3(${n(v[0])}, ${n(v[1])}, ${n(v[2])})`;
const str = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const nodeName = (s: string) => s.replace(/[^A-Za-z0-9_]/g, '_') || 'Emitter';
const seedOf = (name: string) => [...name].reduce((hash, c) => (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0, 1);

class Resources {
  ext: string[] = []; sub: string[] = []; private ids = new Map<string, string>(); private count = 0;
  extTexture(path: string): string { return this.extOf('Texture2D', path); }
  extOf(type: string, path: string): string {
    const key = `ext:${path}`;
    if (!this.ids.has(key)) { const id = `${this.ids.size + 1}_${type === 'Script' ? 'script' : 'tex'}`; this.ids.set(key, id); this.ext.push(`[ext_resource type="${type}" path=${str(path)} id="${id}"]`); }
    return `ExtResource("${this.ids.get(key)}")`;
  }
  add(type: string, body: string[]): string {
    const id = `${type}_${++this.count}`;
    this.sub.push(`[sub_resource type="${type}" id="${id}"]\n${body.join('\n')}`);
    return `SubResource("${id}")`;
  }
}

/** A Godot Curve over life 0..1 (values may exceed 1: max_value is raised to fit). */
function curve(res: Resources, keys: { t: number; v: number }[], texture = true): string {
  const pts = keys.length ? keys : [{ t: 0, v: 1 }, { t: 1, v: 1 }];
  const max = Math.max(1, ...pts.map(k => k.v)), min = Math.min(0, ...pts.map(k => k.v));
  const data = pts.map(k => `Vector2(${n(k.t)}, ${n(k.v)}), 0.0, 0.0, 1, 1`).join(', ');
  const c = res.add('Curve', [`min_value = ${n(min)}`, `max_value = ${n(max)}`, `_data = [${data}]`, `point_count = ${pts.length}`]);
  return texture ? res.add('CurveTexture', [`curve = ${c}`]) : c;
}

/** Colour ramp over life: colour keys (sRGB) and the opacity curve merged onto shared offsets. */
function colorRamp(res: Resources, e: Pick<UeEmitter, 'colorOverLife' | 'opacityOverLife'>, trail = false): string {
  const ts = [...new Set([...e.colorOverLife.map(k => k.t), ...e.opacityOverLife.map(k => k.t), 0, 1])].sort((a, b) => a - b);
  const at = <K extends { t: number }>(keys: K[], t: number, pick: (k: K) => number[]): number[] => {
    if (!keys.length) return pick({ t } as K).map(() => 1);
    if (t <= keys[0].t) return pick(keys[0]);
    for (let i = 1; i < keys.length; i++) if (t <= keys[i].t) {
      const a = keys[i - 1], b = keys[i], u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0, pa = pick(a), pb = pick(b);
      return pa.map((x, j) => x + (pb[j] - x) * u);
    }
    return pick(keys[keys.length - 1]);
  };
  const colors = ts.map(t => {
    const [r, g, b] = e.colorOverLife.length ? at(e.colorOverLife, t, k => [k.r, k.g, k.b]) : [1, 1, 1];
    const [a] = e.opacityOverLife.length ? at(e.opacityOverLife, t, k => [k.v]) : [1];
    return [r, g, b, a].map(n).join(', ');
  });
  const g = res.add('Gradient', [`offsets = PackedFloat32Array(${ts.map(n).join(', ')})`, `colors = PackedColorArray(${colors.join(', ')})`]);
  // RibbonTrailMesh UV.y goes from head (0) to tail (1); the IR curves go tail -> head.
  return trail ? res.add('GradientTexture2D', [`gradient = ${g}`, 'width = 2', 'height = 256', 'use_hdr = true',
    'fill_from = Vector2(0, 1)', 'fill_to = Vector2(0, 0)']) : res.add('GradientTexture1D', [`gradient = ${g}`]);
}

// interp 0 = nearest (holds each key until the next: UeStepTrack values), 1 = linear (positions).
type Track = { path: string; interp: 0 | 1; update: 0 | 1; keys: [number, string][] };

/** Mesh particles: the OBJ under Meshes/ as the draw pass (see godotSceneFrom). */
type MeshPass = { file: string; orientation: UeMeshEmitter['orientation']; direction?: [number, number, number]; lit: boolean };

/** Godot sorts see-through materials by priority (-128..127), then distance; the last places share 127. */
const renderPriority = (order = 0): number => Math.min(127, order);

function emitterNode(res: Resources, authored: UeEmitter, texRoot: string, duration: number, tracks: Track[], report: GodotReportItem[], trail?: UeParticleTrail, mesh?: MeshPass): string {
  const { e, speed: flowSpeed, evened } = evenFlow(authored), name = nodeName(trail ? `${trail.name}_Trail` : e.name);
  if (evened) report.push({ level: 'approximated', item: e.name, message: EVEN_LIFE_MESSAGE });
  const lifeMax = Math.max(0.017, e.lifetimeSecMax), lifeMin = Math.min(lifeMax, Math.max(0.017, e.lifetimeSecMin));
  const speedMin = e.speedCmSMin / 100, speedMax = e.speedCmSMax / 100, speedAvg = (speedMin + speedMax) / 2;
  const dir = dirFromUe(e.direction);
  // ---- process material: spawn shape, velocity, forces, life curves ----
  const ppm: string[] = [`direction = ${vec3(dir)}`, `initial_velocity_min = ${n(speedMin)}`, `initial_velocity_max = ${n(speedMax)}`,
    `gravity = ${vec3(fromUe(e.acceleration))}`, `lifetime_randomness = ${n(1 - lifeMin / lifeMax)}`];
  const s = e.shape;
  if (s.kind === 'sphere') ppm.push('emission_shape = 1', `emission_sphere_radius = ${n(s.radiusCm / 100)}`, 'spread = 180.0');
  else if (s.kind === 'box') ppm.push('emission_shape = 3', `emission_box_extents = ${vec3(fromUe(s.extentsCm).map(Math.abs))}`, 'spread = 0.0');
  else if (s.kind === 'disc') ppm.push('emission_shape = 6', `emission_ring_axis = ${vec3(dir)}`, `emission_ring_radius = ${n(s.radiusCm / 100)}`, 'emission_ring_inner_radius = 0.0', 'emission_ring_height = 0.0', 'spread = 0.0');
  else if (s.kind === 'cone') ppm.push(`spread = ${n(s.angleDeg)}`, ...(s.radiusCm > 0.5 ? ['emission_shape = 1', `emission_sphere_radius = ${n(s.radiusCm / 100)}`] : []));
  else ppm.push('spread = 0.0');
  if (flowSpeed) {
    const axes = [0, 1, 2].map(k => curve(res, flowSpeed.map(([t, v]) => ({ t, v: fromUe(v)[k] })), false));
    ppm.push('directional_velocity_min = 1.0', 'directional_velocity_max = 1.0', `directional_velocity_curve = ${res.add('CurveXYZTexture', [`curve_x = ${axes[0]}`, `curve_y = ${axes[1]}`, `curve_z = ${axes[2]}`])}`);
  }
  let damping = 0, noiseInfluence = [0, 0], vortexes: (VortexCube & { node: string })[] = [];
  if (e.drag > 0) {
    // Godot damping is a constant deceleration (m/s^2), ours is proportional to speed. Match the DISTANCE travelled over
    // a lifetime, v0 (1 - e^-kL) / k = v0^2 / 2d: matching the initial slow-down (d = k v0) stopped particles at half
    // the editor's reach, bunched at the start (feature grid drag row, 2026-10-29).
    const L = (lifeMin + lifeMax) / 2, reach = (1 - Math.exp(-e.drag * L)) / e.drag;
    const d = speedAvg / (2 * Math.max(1e-3, reach));
    damping = d;
    ppm.push(`damping_min = ${n(d * 0.8)}`, `damping_max = ${n(d * 1.2)}`);
    report.push({ level: 'approximated', item: e.name, message: 'Drag (proportional to speed) becomes Godot damping (a constant deceleration matched to the distance travelled).' });
  }
  if (e.noise) {
    // Godot turbulence steers velocity toward a noise field (influence 0..1): far stronger than our additive curl noise,
    // so keep the influence small: amplitude / 600 (6 m/s^2 -> 0.01). The grid noise row probed 0 / 0.01 / 0.03 / 0.05
    // (amp / 120 before): 0.05 held a rising column in a blob at the Source, 0.01 matched the editor (2026-10-29).
    const amp = e.noise.amplitudeCmS2 / 100;
    noiseInfluence = [Math.min(0.08, amp / 600), Math.min(0.12, amp / 400)];
    ppm.push('turbulence_enabled = true', 'turbulence_noise_strength = 1.0', `turbulence_noise_scale = ${n(Math.max(0.5, Math.min(10, 1 / Math.max(0.05, e.noise.frequency))))}`,
      `turbulence_influence_min = ${n(noiseInfluence[0])}`, `turbulence_influence_max = ${n(noiseInfluence[1])}`);
    report.push({ level: 'approximated', item: e.name, message: 'Curl noise becomes Godot turbulence (strength matched roughly; check the look).' });
  }
  // Attraction: a GPUParticlesAttractorSphere3D at the point, attenuation 0 = the same pull everywhere inside its radius
  // (the editor's pull is near-constant outside the soft radius). Attractors act on every particle node sharing a
  // visual layer, so each attracted emitter gets its own layer bit (2..20) and its attractor that cull mask.
  let attractor = '', layerBit = 0;
  if (e.attract || e.vortex) {
    const k = (attractorCount.get(res) ?? 0) + 1;
    attractorCount.set(res, k);
    if (k <= 19) layerBit = 1 << k;
  }
  if (e.attract) {
    if (layerBit) {
      attractor = [`[node name=${str(`${name}_attract`)} type="GPUParticlesAttractorSphere3D" parent="."]`, `position = ${vec3(fromUe(e.attract.positionCm))}`,
        `strength = ${n(e.attract.strengthCmS2 / 100)}`, 'attenuation = 0.0', 'radius = 50.0', `cull_mask = ${layerBit}`].join('\n');
      report.push({ level: 'approximated', item: e.name, message: 'Attraction becomes a GPUParticlesAttractorSphere3D (constant pull, no kill radius).' });
    } else report.push({ level: 'dropped', item: e.name, message: 'Attraction is not exported (more than 19 attracted emitters; add a GPUParticlesAttractorSphere3D by hand).' });
  }
  if (e.vortex && layerBit) {
    const N = VORTEX_RES;
    vortexes = vortexCubes(e, e.vortex).map((c, i) => ({ ...c, node: `${name}_vortex${i ? i + 1 : ''}` }));
    for (const { half, strength, slices, node } of vortexes) {
      const images = slices.map(bytes => res.add('Image', [`data = {"data": PackedByteArray(${bytes.join(', ')}), "format": "RGB8", "height": ${N}, "mipmaps": false, "width": ${N}}`]));
      const tex = res.add('ImageTexture3D', [`_images = Array[Image]([${images.join(', ')}])`]);
      attractor = [attractor, [`[node name=${str(node)} type="GPUParticlesAttractorVectorField3D" parent="."]`, `position = ${vec3(fromUe(e.vortex.positionCm))}`, `size = ${vec3([half * 2, half * 2, half * 2])}`,
        `texture = ${tex}`, `strength = ${n(strength)}`, 'attenuation = 1.0', 'directionality = 0.0', `cull_mask = ${layerBit}`].join('\n')].filter(Boolean).join('\n\n');
    }
    report.push({ level: 'approximated', item: e.name, message: `Vortex becomes GPUParticlesAttractorVectorField3D nodes (the swirl sampled on ${VORTEX_RES}³ grids, finer toward the axis).` });
  } else if (e.vortex) report.push({ level: 'dropped', item: e.name, message: 'Vortex is not exported (more than 19 force-field emitters).' });
  // Ground collision: the process collides with the scene's floor box (godotSceneFrom adds one GPUParticlesCollisionBox3D).
  if (e.groundCollision) {
    const gc = e.groundCollision;
    ppm.push(`collision_mode = ${gc.mode === 'kill' ? 2 : 1}`, `collision_bounce = ${n(gc.mode === 'bounce' ? gc.restitution : 0)}`, 'collision_friction = 0.5', 'collision_use_scale = false');
    report.push({ level: 'approximated', item: e.name, message: 'Ground collision collides with a GPUParticlesCollisionBox3D floor (stop = no bounce).' });
  }
  // Forces whose strength changes over the effect: the animation drives the material's or the attractor's own value.
  const strengthTrack = (target: string, gain: [number, number][] | undefined, value: (g: number) => string) => {
    // interp 0: each value holds until the next key. The keys only mark changes, so blending would switch a force on early.
    if (gain) tracks.push({ path: target, interp: 0, update: 0, keys: gain.map(([tick, g]) => [Math.min(duration, tick) / 60, value(g)] as [number, string]) });
  };
  const gain = e.forceGain ?? {}, own = (property: string) => `${name}:process_material:${property}`;
  // Centres and axes that move: their attractor node is moved and turned.
  const pointTrack = (target: string, keys: [number, V3][] | undefined, value: (p: V3) => string) => {
    if (keys?.length) tracks.push({ path: target, interp: 1, update: 0, keys: keys.map(([tick, p]) => [Math.min(duration, tick) / 60, value(p)] as [number, string]) });
  };
  if (layerBit) {
    pointTrack(`${name}_attract:position`, e.attract?.track, p => vec3(fromUe(p)));
    for (const { node } of vortexes) {
      pointTrack(`${node}:position`, e.vortex?.track, p => vec3(fromUe(p)));
      pointTrack(`${node}:quaternion`, e.vortex?.axisTrack, a => `Quaternion(${quatFromTo(dirFromUe(e.vortex!.axis), dirFromUe(a)).map(n).join(', ')})`);
    }
  }
  strengthTrack(own('gravity'), gain.gravity, g => vec3(fromUe(e.acceleration).map(v => v * g)));
  for (const [k, v] of [['min', 0.8], ['max', 1.2]] as const) strengthTrack(own(`damping_${k}`), e.drag > 0 ? gain.drag : undefined, g => n(damping * v * g));
  if (e.noise) for (const [k, v] of [['min', noiseInfluence[0]], ['max', noiseInfluence[1]]] as const) strengthTrack(own(`turbulence_influence_${k}`), gain.noise, g => n(v * g));
  if (e.attract && layerBit) strengthTrack(`${name}_attract:strength`, gain.attract, g => n((e.attract!.strengthCmS2 / 100) * g));
  for (const { node, strength } of vortexes) strengthTrack(`${node}:strength`, gain.vortex, g => n(strength * g));
  // Size: quad is 1 m; scale_min/max = birth size, the curve multiplies over life (keys relative to the mid size).
  // The curve is normalised to 0..1 (Godot clamps curve values to its range) and its peak moves into scale_min/max.
  const mid = Math.max(1e-4, (e.sizeCmMin + e.sizeCmMax) / 2);
  const factors = e.sizeOverLife.map(k => ({ t: k.t, v: k.v / mid })), sizePeak = Math.max(1e-4, ...factors.map(k => k.v), factors.length ? 0 : 1);
  const sMin = (e.sizeCmMin / 100) * (factors.length ? sizePeak : 1), sMax = (e.sizeCmMax / 100) * (factors.length ? sizePeak : 1);
  // Trail width is authored independently of the head's sprite size/life curves.
  ppm.push(`scale_min = ${n(trail ? 1 : sMin)}`, `scale_max = ${n(trail ? 1 : sMax)}`);
  if (!trail && factors.length) ppm.push(`scale_curve = ${curve(res, factors.map(k => ({ t: k.t, v: k.v / sizePeak })))}`);
  if (!trail) ppm.push(`color_ramp = ${colorRamp(res, e)}`);
  if (e.spinDegMin || e.spinDegMax) ppm.push(`angle_min = ${n(e.spinDegMin)}`, `angle_max = ${n(e.spinDegMax)}`);
  if (e.angularVelocityDegSMin || e.angularVelocityDegSMax) ppm.push(`angular_velocity_min = ${n(e.angularVelocityDegSMin)}`, `angular_velocity_max = ${n(e.angularVelocityDegSMax)}`,
    ...(e.spinOverLife ? [`angular_velocity_curve = ${curve(res, e.spinOverLife)}`] : []));
  const velocity = !trail && e.alignment === 'velocity';
  // Flat quads (editor worldAxis, lying on the ground): no billboard, a Y-facing quad spun about Y (feature grid 2026-10-29).
  const flat = !trail && !velocity && !!e.facingAxis && Math.abs(e.facingAxis[2]) > 0.9;
  if (!trail && !velocity && e.facingAxis && !flat) report.push({ level: 'approximated', item: e.name, message: 'A flat quad facing a sideways axis is drawn as a camera-facing billboard.' });
  if (flat) ppm.push('particle_flag_rotate_y = true');
  // Mesh particles: velocity = +Y along travel (Align Y); tumble/upright spin about Y with a random yaw (Godot particles
  // turn about one axis only, so tumbling pieces do not roll over).
  if (mesh?.orientation === 'velocity') ppm.push('particle_flag_align_y = true');
  else if (mesh && mesh.orientation !== 'fixed') ppm.push('particle_flag_rotate_y = true', ...(e.spinDegMin || e.spinDegMax ? [] : ['angle_min = 0.0', 'angle_max = 360.0']));
  // Trails too: the ribbon's width axes are the particle's X/Z, so Y must follow the motion (see the rider shader below).
  if (velocity || trail) ppm.push('particle_flag_align_y = true');
  const fb = trail ? undefined : e.flipbook;
  if (fb && (fb.columns > 1 || fb.rows > 1)) {
    const frames = fb.columns * fb.rows, meanLife = (lifeMin + lifeMax) / 2;
    // Variants sheets are static cells even when SpriteRenderer's generic mode says overLife.
    const staticFrame = fb.variantFrame ?? (fb.fps === 0 ? fb.startFrame : undefined);
    const speed = staticFrame !== undefined ? 0 : fb.fps > 0 ? (fb.fps * meanLife) / frames : 0;
    ppm.push(`anim_speed_min = ${n(speed)}`, `anim_speed_max = ${n(speed)}`);
    if (staticFrame !== undefined && staticFrame >= 0) {
      ppm.push(`anim_offset_min = ${n(staticFrame / frames)}`, `anim_offset_max = ${n(staticFrame / frames)}`);
    } else if (fb.randomStartFrame || staticFrame === -1) ppm.push('anim_offset_max = 1.0');
  }
  const process = res.add('ParticleProcessMaterial', ppm);
  if (trail && e.attachToSource && e.sourceTrack?.length)
    report.push({ level: 'approximated', item: trail.name, message: 'Attached particles that also move on their own keep their trail relative to the moving source.' });
  // ---- draw material: unshaded billboard, additive or alpha blend, colour from the ramp (vertex colour) ----
  // The IR colours are sRGB like the editor's; the editor linearises them (billboardLife srgbToLinear) and Godot only does
  // when vertex_color_is_srgb is set - without it every layer drew 2-6x brighter and washed toward white (the "white-hot
  // cores", measured per layer with tools/layer-brightness.mjs, 2026-10-17).
  const mat = [`transparency = 1`, `blend_mode = ${(trail?.blend ?? e.blend) === 'additive' ? 1 : 0}`, 'shading_mode = 0', 'vertex_color_use_as_albedo = true', 'vertex_color_is_srgb = true',
    `billboard_mode = ${trail || flat ? 0 : 3}`, 'billboard_keep_scale = true', 'cull_mode = 2',
    ...(!trail && e.depthTest === false ? ['no_depth_test = true'] : []),
    // The editor fades sprites near the floor plane; Godot fades them near any surface behind them (same look on a floor).
    ...(!trail && e.groundFadeCm ? ['proximity_fade_enabled = true', `proximity_fade_distance = ${n(e.groundFadeCm / 100)}`] : [])];
  if (!trail && e.emission) {
    // albedo_color is decoded sRGB -> linear by Godot: encode the editor's LINEAR (1 + emission) gain (1.5 stayed 2.53).
    const gain = n(srgbEncode(1 + e.emission));
    mat.push(`albedo_color = Color(${gain}, ${gain}, ${gain}, 1)`);
  }
  if (trail) {
    // The ramp is an HDR float texture, which Godot samples WITHOUT the sRGB decode of albedo textures: it holds the
    // editor's linear colour x (1 + emission) (sRGB values here drew the pink sheath nearly white, 2026-10-17).
    const gain = 1 + (trail.emission ?? 0);
    mat.push('use_particle_trails = true', `albedo_texture = ${colorRamp(res, {
      colorOverLife: trail.colorOverTrail.map(k => ({ ...k, r: srgbDecode(k.r) * gain, g: srgbDecode(k.g) * gain, b: srgbDecode(k.b) * gain })),
      opacityOverLife: trail.opacityOverTrail,
    }, true)}`);
    if (trail.textureFile) mat.push('detail_enabled = true', 'detail_blend_mode = 3', `detail_albedo = ${res.extTexture(`${texRoot}/${trail.textureFile}`)}`);
    // Untextured additive trails: the editor's soft transverse falloff (a flat full-width strip drew ~2x the light).
    else if (trail.blend === 'additive') mat.push('detail_enabled = true', 'detail_blend_mode = 3', `detail_albedo = ${softBand(res)}`);
  } else if (e.textureFile) mat.push(`albedo_texture = ${res.extTexture(`${texRoot}/${e.textureFile}`)}`);
  const sheet = !!fb && (fb.columns > 1 || fb.rows > 1);
  if (sheet) mat.push(`particles_anim_h_frames = ${fb.columns}`, `particles_anim_v_frames = ${fb.rows}`, `particles_anim_loop = ${fb.loop}`);
  const place = renderPriority(trail ? trail.order : e.order), priority = place ? [`render_priority = ${place}`] : [];
  const ownShader = !mesh && (velocity || (flat && sheet));
  const material = mesh?.orientation === 'tumble' ? tumbleMaterial(res, mesh.lit, e.blend, priority) : ownShader ? spriteMaterial(res, {
    facing: velocity ? 'velocity' : 'flat', additive: e.blend === 'additive', stretch: e.stretchRatio, pivot: e.pivot ?? 0.5,
    columns: fb?.columns ?? 1, rows: fb?.rows ?? 1, loop: fb?.loop ?? false, gain: 1 + (e.emission ?? 0),
    textured: !!e.textureFile, depthTest: e.depthTest !== false, fadeMetres: (e.groundFadeCm ?? 0) / 100,
  }, priority, e.textureFile && `${texRoot}/${e.textureFile}`) : res.add('StandardMaterial3D', mesh
    ? [...priority, `transparency = ${e.blend === 'opaque' ? 0 : 1}`, `blend_mode = ${e.blend === 'additive' ? 1 : 0}`, `shading_mode = ${mesh.lit ? 1 : 0}`, 'vertex_color_use_as_albedo = true', 'vertex_color_is_srgb = true', 'roughness = 0.75']
    : [...priority, ...mat]);
  const sections = trail ? Math.max(2, Math.min(128, trail.maxPoints - 1)) : 0;
  const quad = mesh ? res.extOf('Mesh', `${texRoot.replace(/Textures$/, 'Meshes')}/${mesh.file}`) : trail ? res.add('RibbonTrailMesh', [`material = ${material}`, `size = ${n(trail.widthCm / 100)}`,
    `sections = ${sections}`, 'section_segments = 1', `section_length = ${n(Math.max(0.001, speedAvg * trail.lifetimeSec / sections))}`,
    `curve = ${curve(res, trail.widthOverTrail.map(k => ({ t: 1 - k.t, v: k.v })).reverse(), false)}`])
    : flat ? res.add('QuadMesh', [`material = ${material}`, 'orientation = 1'])
    : res.add('QuadMesh', [`material = ${material}`]);
  // ---- timing: continuous rate or one burst ----
  const node: string[] = [`[node name=${str(name)} type="GPUParticles3D" parent="."]`];
  const peak = Math.max(0, ...e.rateOverTime.map(([, v]) => v));
  const t = (tick: number) => Math.min(duration, tick) / 60;
  if (peak > 0) {
    node.push(`amount = ${Math.max(1, Math.ceil(peak * lifeMax))}`);
    tracks.push({ path: `${name}:emitting`, interp: 0, update: 1, keys: [[0, 'false'], ...e.rateOverTime.map(([tick, v]) => [t(tick), v > 0 ? 'true' : 'false'] as [number, string])] });
    if (new Set(e.rateOverTime.map(([, v]) => v).filter(v => v > 0)).size > 1)
      tracks.push({ path: `${name}:amount_ratio`, interp: 0, update: 0, keys: e.rateOverTime.filter(([, v]) => v > 0).map(([tick, v]) => [t(tick), n(v / peak)] as [number, string]) });
  } else if (e.bursts.length) {
    const b = e.bursts[0];
    node.push(`amount = ${Math.max(1, b.count)}`, 'one_shot = true', 'explosiveness = 1.0');
    tracks.push({ path: `${name}:emitting`, interp: 0, update: 1, keys: [[0, 'false'], [t(b.tick), 'true']] });
  } else {
    node.push('amount = 1');
    report.push({ level: 'dropped', item: e.name, message: 'No rate or burst: the emitter is exported but never emits.' });
  }
  node.push('emitting = false', `lifetime = ${n(lifeMax)}`, 'fixed_fps = 60', 'interpolate = true', `local_coords = ${e.attachToSource ? 'true' : 'false'}`,
    `position = ${vec3(fromUe(e.position))}`, 'visibility_aabb = AABB(-20, -20, -20, 40, 40, 40)', `process_material = ${process}`, `draw_pass_1 = ${quad}`);
  // Skinning affects every draw pass, so keep the head on its own node. Duplicate the spawn/motion
  // process with the same seed and timing instead of a sub-emitter (which introduces a birth delay).
  // Size/colour differ, but do not change spawn/velocity random sampling in ParticleProcessMaterial.
  node.push('use_fixed_seed = true', `seed = ${seedOf(trail?.parentEmitterName ?? e.name)}`);
  if (layerBit) node.push(`layers = ${layerBit}`);
  if (mesh) node.push(`material_override = ${material}`);
  if (mesh?.orientation === 'fixed' && mesh.direction) {
    // +Y along the direction: the rotation taking (0,1,0) to d (shortest arc), as a quaternion.
    const d = mesh.direction, c = d[1], ax = [d[2], 0, -d[0]], s = Math.hypot(ax[0], ax[2]);
    const q = s < 1e-6 ? (c > 0 ? [0, 0, 0, 1] : [1, 0, 0, 0]) : (() => { const a = Math.acos(Math.max(-1, Math.min(1, c))) / 2, k = Math.sin(a) / s; return [ax[0] * k, 0, ax[2] * k, Math.cos(a)]; })();
    node.push(`quaternion = Quaternion(${q.map(n).join(', ')})`);
  }
  if (trail) node.push('trail_enabled = true', `trail_lifetime = ${n(Math.max(0.017, trail.lifetimeSec))}`);
  if (e.sourceTrack?.length) tracks.push({ path: `${name}:position`, interp: 1, update: 0, keys: e.sourceTrack.map(([tick, p]) => [t(tick), vec3(fromUe(p))] as [number, string]) });
  pointTrack(`${name}:quaternion`, e.axisTrack, a => `Quaternion(${quatFromTo(dir, dirFromUe(a)).map(n).join(', ')})`);
  // Axis follows motion (editor axisMode motion*): the node turns its process direction along the track's travel each
  // key; the process material's velocity follows the emission transform (local_coords off). It emitted straight up.
  if (e.followMotion && e.sourceTrack && e.sourceTrack.length > 1) {
    const sign = e.followMotion === 'backward' ? -1 : 1, pts = e.sourceTrack.map(([, p]) => fromUe(p));
    const keys = e.sourceTrack.map(([tick], i): [number, string] => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.max(1, i)], v: V3 = [(b[0] - a[0]) * sign, (b[1] - a[1]) * sign, (b[2] - a[2]) * sign];
      return [t(tick), `Quaternion(${quatFromTo(dir, v).map(n).join(', ')})`];
    });
    tracks.push({ path: `${name}:quaternion`, interp: 1, update: 0, keys });
    report.push({ level: 'approximated', item: e.name, message: 'The emitter axis follows the source motion through a rotation track (one key per track key).' });
  }
  return attractor ? `${node.join('\n')}\n\n${attractor}` : node.join('\n');
}
const attractorCount = new WeakMap<Resources, number>();

/** Shortest-arc rotation taking unit `a` onto the direction of `b`, as [x, y, z, w] (identity when b has no length). */
function quatFromTo(a: V3, b: V3): [number, number, number, number] {
  const l = Math.hypot(...b);
  if (l < 1e-9) return [0, 0, 0, 1];
  const u: V3 = [b[0] / l, b[1] / l, b[2] / l], d = a[0] * u[0] + a[1] * u[1] + a[2] * u[2];
  if (d < -0.999999) { const ax: V3 = Math.abs(a[0]) < 0.9 ? [0, -a[2], a[1]] : [-a[2], 0, a[0]], m = Math.hypot(...ax); return [ax[0] / m, ax[1] / m, ax[2] / m, 0]; }
  const c: V3 = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]], q: [number, number, number, number] = [c[0], c[1], c[2], 1 + d];
  const m = Math.hypot(...q);
  return [q[0] / m, q[1] / m, q[2] / m, q[3] / m];
}

/** Tumbling mesh pieces: Godot particles turn about one axis only (rotate_y), so the draw pass adds a random rotation
 *  per particle (axis and angle hashed from its spawn angle + instance) in the vertex shader, as the editor draws each
 *  piece at its own random axis (feature grid 2026-10-30). Colours as StandardMaterial3D vertex_color_is_srgb. */
function tumbleMaterial(res: Resources, lit: boolean, blend: UeEmitter['blend'], priority: string[]): string {
  const modes = ['cull_disabled', ...(lit ? [] : ['unshaded']), ...(blend === 'additive' ? ['blend_add'] : [])].join(', ');
  const code = [
    'shader_type spatial;', `render_mode ${modes};`,
    'vec3 rot(vec3 v, vec3 a, float t) { return v * cos(t) + cross(a, v) * sin(t) + a * dot(a, v) * (1.0 - cos(t)); }',
    'void vertex() {',
    '  float h = INSTANCE_CUSTOM.x * 0.1591549 + float(INSTANCE_ID) * 0.618034;',
    '  vec3 r = fract(sin(vec3(h * 127.1 + 1.3, h * 311.7 + 7.1, h * 74.7 + 3.7)) * 43758.5453);',
    '  vec3 axis = normalize(r * 2.0 - 1.0 + vec3(1e-4));',
    '  float t = r.z * 6.2831853;',
    '  VERTEX = rot(VERTEX, axis, t);', '  NORMAL = rot(NORMAL, axis, t);', '}',
    'void fragment() {', '  ALBEDO = pow(COLOR.rgb, vec3(2.2));', ...(lit ? ['  ROUGHNESS = 0.75;'] : []), ...(blend === 'opaque' ? [] : ['  ALPHA = COLOR.a;']), '}',
  ].join('\n');
  const shader = res.add('Shader', [`code = ${str(code)}`]);
  return res.add('ShaderMaterial', [...priority, `shader = ${shader}`]);
}

function spriteMaterial(res: Resources, o: SpriteShaderOptions, priority: string[], texture?: string): string {
  const shader = res.add('Shader', [`code = ${str(spriteShader(o))}`]);
  return res.add('ShaderMaterial', [...priority, `shader = ${shader}`, ...(texture ? [`shader_parameter/tex = ${res.extTexture(texture)}`] : [])]);
}

/** A Godot node fires one burst; an emitter with more bursts than this becomes one stream instead, to bound the scene size. */
const MAX_BURST_NODES = 16;

/**
 * Preview light intensity (candela) -> Godot OmniLight3D light_energy. The editor's three.js PointLight is physical:
 * diffuse = I x albedo / pi / d^2 (decay 2). Godot (non-physical units) multiplies energy by pi and its Lambert divides
 * by pi, so with omni_attenuation 2 (inverse square) energy = I / pi matches. The former 0.06 with Godot's default 1/d
 * falloff lit the floor ~5x dimmer than the editor at 1 m (layer-brightness, 2026-10-19).
 */
export const GODOT_LIGHT_ENERGY_SCALE = 1 / Math.PI;

function lightNode(l: UeLight, duration: number, tracks: Track[], name = nodeName(l.name)): string {
  const peak = Math.max(0, ...l.intensity.map(([, v]) => v));
  const node = [`[node name=${str(name)} type="OmniLight3D" parent="."]`, `light_color = Color(${l.color.map(n).join(', ')}, 1)`,
    `omni_range = ${n(Math.max(0.1, l.radiusCm / 100))}`, 'omni_attenuation = 2.0', `light_energy = 0.0`, `position = ${vec3(fromUe(l.positionCm))}`];
  // Step track: linear interpolation ramped Bolt's impact light 0 -> 50 from tick 0 instead of switching it on at its
  // impact tick (a floor pool 16 ticks early, layer-brightness 2026-10-19). Ramps are per-tick keys already.
  if (peak > 0) tracks.push({ path: `${name}:light_energy`, interp: 0, update: 0, keys: [[0, '0.0'], ...l.intensity.map(([tick, v]) => [Math.min(duration, tick) / 60, n(v * GODOT_LIGHT_ENERGY_SCALE)] as [number, string])] });
  if (l.sourceTrack?.length) tracks.push({ path: `${name}:position`, interp: 1, update: 0, keys: l.sourceTrack.map(([tick, p]) => [Math.min(duration, tick) / 60, vec3(fromUe(p))] as [number, string]) });
  return node.join('\n');
}

/** Builds the scene text. `resRoot` is where the package folder lives in the Godot project (textures under it). */
export function godotSceneFrom(e: UnrealEffect, resRoot = `res://vfx_studio/${e.name}`): GodotScene {
  const res = new Resources(), tracks: Track[] = [], report: GodotReportItem[] = [];
  const duration = e.durationTicks;
  const nodes = [`[node name=${str(nodeName(e.name))} type="Node3D"]`];
  // One node per burst, plus one for a stream (a node plays one or the other): opening bursts and repeats were lost.
  const nodesFor = (em: UeEmitter): UeEmitter[] => {
    const { parts, merged } = splitSpawns(em, { burstsPerEmitter: 1, maxParts: MAX_BURST_NODES });
    if (merged) report.push({ level: 'approximated', item: em.name, message: mergedBurstsMessage(merged) });
    return parts;
  };
  for (const em of e.emitters) for (const part of nodesFor(em)) nodes.push(emitterNode(res, part, `${resRoot}/Textures`, duration, tracks, report));
  // Parts share the sprite's names, and through them its random seed: head and tail draw the same particles.
  const allTrails = (e.trails ?? []).flatMap(t => splitSpawns(t.emitter, { burstsPerEmitter: 1, maxParts: MAX_BURST_NODES }).parts.map((part): UeParticleTrail =>
    ({ ...t, emitter: part, name: t.name + part.name.slice(t.emitter.name.length), ...(t.parentEmitterName ? { parentEmitterName: part.name } : {}) })));
  const baked = allTrails.map(t => (ridesAnchor(t.emitter) ? headTrailRibbon(t, duration) : null));
  const trails = allTrails.filter((_, i) => !baked[i]), ribbons = [...e.ribbons, ...baked.filter(r => r !== null)];
  for (const trail of trails) nodes.push(emitterNode(res, trail.emitter, `${resRoot}/Textures`, duration, tracks, report, trail));
  // Mesh particles: each built-in mesh (height-stretched copy per scaleY) ships as Meshes/<id>.obj, Godot's OBJ importer
  // makes it a Mesh for the draw pass.
  const meshFiles = new Map<string, string>();
  for (const me of e.meshEmitters ?? []) {
    if (!isBuiltinMesh(me.mesh)) { report.push({ level: 'dropped', item: me.emitter.name, message: `Mesh "${me.mesh}" is not a built-in mesh.` }); continue; }
    const file = me.scaleY !== 1 ? `${me.mesh}_y${me.scaleY}.obj` : `${me.mesh}.obj`;
    meshFiles.set(file, builtinMeshObj(me.mesh, me.scaleY));
    const em = { ...me.emitter, sizeCmMin: me.emitter.sizeCmMin * me.scale, sizeCmMax: me.emitter.sizeCmMax * me.scale };
    for (const part of nodesFor(em)) nodes.push(emitterNode(res, part, `${resRoot}/Textures`, duration, tracks, report, undefined,
      { file, orientation: me.orientation, ...(me.direction ? { direction: fromUe(me.direction) as [number, number, number] } : {}), lit: me.lit }));
  }
  if (meshFiles.size) report.push({ level: 'approximated', item: 'meshes', message: `${e.meshEmitters!.length} mesh-particle layer(s) draw the built-in mesh (Meshes/*.obj); tumbling pieces get a random rotation per particle in the vertex shader (fixed, not spinning).` });
  // A light on several paths (Nova's 8 shards) is one IR light per path under the same name: same-named sibling nodes
  // left the animation driving only one of them (Nova's floor light 0.34x, 2026-10-19). Like emitters: <name>_path<k>.
  const lightNames = new Map<string, number>();
  for (const l of e.lights) {
    const k = (lightNames.get(l.name) ?? 0) + 1;
    lightNames.set(l.name, k);
    nodes.push(lightNode(l, duration, tracks, nodeName(k > 1 ? `${l.name}_path${k}` : l.name)));
  }
  // Screen flashes: a full-screen ColorRect on a CanvasLayer whose colour alpha the animation fades from the flash's
  // alpha to 0 over its duration, like the editor (they were dropped; feature grid screen-flash, 2026-10-30).
  if (e.flashes?.length) {
    nodes.push('[node name="Flash" type="CanvasLayer" parent="."]', '[node name="Rect" type="ColorRect" parent="Flash"]\nanchors_preset = 15\nanchor_right = 1.0\nanchor_bottom = 1.0\nmouse_filter = 2\ncolor = Color(1, 1, 1, 0)');
    const keys: [number, string][] = [[0, 'Color(1, 1, 1, 0)']];
    for (const f of [...e.flashes].sort((a, b) => a.tick - b.tick)) {
      const c = f.color.map(n).join(', ');
      // Off until just before the flash: without this key it faded in from the previous one.
      const at = Math.min(duration, f.tick) / 60;
      if (at > 0) keys.push([Math.max(keys[keys.length - 1][0], at - 0.001), `Color(${c}, 0)`]);
      keys.push([at, `Color(${c}, ${n(f.alpha)})`], [Math.min(duration, f.tick + f.durationTicks) / 60, `Color(${c}, 0)`]);
    }
    tracks.push({ path: 'Flash/Rect:color', interp: 1, update: 0, keys });
    report.push({ level: 'approximated', item: 'flashes', message: `${e.flashes.length} screen flash(es) become a full-screen ColorRect faded by the animation.` });
  }
  const floor = [...e.emitters, ...(e.trails ?? []).map(t => t.emitter)].find(em => em.groundCollision)?.groundCollision;
  if (floor) nodes.push(['[node name="FloorCollision" type="GPUParticlesCollisionBox3D" parent="."]', `position = Vector3(0, ${n(floor.groundZCm / 100 - 0.5)}, 0)`, 'size = Vector3(60, 1, 60)'].join('\n'));
  const files: GodotScene['files'] = [...meshFiles].map(([f, text]) => ({ path: `Meshes/${f}`, text }));
  if (ribbons.length) {
    // Beams: baked per-tick geometry (every path: trunk + branches, with its flicker/decay opacity) drawn by a small
    // script as camera-facing strips, synced to the "play" animation.
    files.push({ path: 'ribbons.json', text: ribbonsJson(ribbons, `${resRoot}/Textures`) }, { path: 'vfx_ribbons.gd', text: VFX_RIBBONS_GD });
    const script = res.extOf('Script', `${resRoot}/vfx_ribbons.gd`);
    nodes.push(`[node name="Ribbons" type="Node3D" parent="."]\nscript = ${script}\ndata_path = ${str(`${resRoot}/ribbons.json`)}`);
    report.push({ level: 'info', item: 'ribbons', message: `${ribbons.length} beam/ribbon/projectile-trail layer(s) are drawn by vfx_ribbons.gd from ribbons.json (baked per frame, camera-facing strips).` });
  }
  if (e.bodies?.length) {
    const layers = e.bodies.map(({ order, textureFile, ...b }) => ({ ...b, ...(renderPriority(order) ? { priority: renderPriority(order) } : {}), ...(textureFile ? { texture: `${resRoot}/Textures/${textureFile}` } : {}) }));
    files.push({ path: 'bodies.json', text: bodiesJson(layers) }, { path: 'vfx_bodies.gd', text: VFX_BODIES_GD });
    nodes.push(`[node name="Bodies" type="Node3D" parent="."]\nscript = ${res.extOf('Script', `${resRoot}/vfx_bodies.gd`)}\ndata_path = ${str(`${resRoot}/bodies.json`)}`);
    report.push({ level: 'info', item: '3D objects', message: `${layers.length} layer(s) of 3D objects (paths, paper and cloth, pictures, imported models) are drawn by vfx_bodies.gd from bodies.json, moving and bending as in the editor.` });
  }
  if (e.shake?.length) {
    files.push({ path: 'vfx_shake.gd', text: VFX_SHAKE_GD });
    const all = e.shake.flatMap(t => t.frames);
    nodes.push([`[node name="CameraShake" type="Node" parent="."]`, `script = ${res.extOf('Script', `${resRoot}/vfx_shake.gd`)}`, `starts = PackedInt32Array(${e.shake.map(t => t.tick).join(', ')})`,
      `lengths = PackedInt32Array(${e.shake.map(t => t.frames.length).join(', ')})`, `offsets = PackedVector2Array(${all.map(f => `${n(f[0])}, ${n(f[1])}`).join(', ')})`].join('\n'));
    report.push({ level: 'approximated', item: 'camera shake', message: 'The CameraShake node moves the active camera sideways and up/down (no roll), fully within 20 m of the effect and not beyond 60 m; set its strength to 0 to turn it off.' });
  }
  if ([...e.emitters, ...trails, ...ribbons, ...(e.meshEmitters ?? []).map(m => m.emitter), ...(e.bodies ?? [])].some(l => l.order)) report.push({ level: 'info', item: 'draw order', message: 'Layers keep the editor\'s draw order through render_priority (0 and up). Give your own see-through materials (glass, water) a higher render_priority if the effect must appear behind them.' });
  report.push(...sharedReport(e.report, HANDLES));
  if (trails.length) report.push({ level: 'info', item: 'trails', message: `${trails.length} particle trail layer(s) use separate seeded GPUParticles3D nodes with RibbonTrailMesh skinning.` });
  report.push({ level: 'info', item: 'scale', message: 'Godot uses metres and +Y up like VFX Studio; the scene origin is the Source anchor. The "play" animation autoplays; call $AnimationPlayer.play("play") to fire it again.' });
  // A burst at tick zero replaces the initial disabled key. Duplicate timestamps can select
  // the disabled value instead of starting a one-particle long-lived sprite.
  for (const tr of tracks) tr.keys = [...new Map(tr.keys).entries()].sort((a, b) => a[0] - b[0]);
  const trackLines = tracks.flatMap((tr, i) => [
    `tracks/${i}/type = "value"`, `tracks/${i}/imported = false`, `tracks/${i}/enabled = true`, `tracks/${i}/path = NodePath(${str(tr.path)})`,
    `tracks/${i}/interp = ${tr.interp}`, `tracks/${i}/loop_wrap = true`,
    `tracks/${i}/keys = {\n"times": PackedFloat32Array(${tr.keys.map(k => n(k[0])).join(', ')}),\n"transitions": PackedFloat32Array(${tr.keys.map(() => '1').join(', ')}),\n"update": ${tr.update},\n"values": [${tr.keys.map(k => k[1]).join(', ')}]\n}`,
  ]);
  const anim = res.add('Animation', [`resource_name = "play"`, `length = ${n(duration / 60)}`, ...trackLines]);
  const lib = res.add('AnimationLibrary', [`_data = {\n&"play": ${anim}\n}`]);
  nodes.push(`[node name="AnimationPlayer" type="AnimationPlayer" parent="."]\nlibraries = {\n&"": ${lib}\n}\nautoplay = &"play"`);
  const tscn = [`[gd_scene load_steps=${res.ext.length + res.sub.length + 1} format=3]`, '', ...res.ext, ...(res.ext.length ? [''] : []),
    ...res.sub.flatMap(s => [s, '']), ...nodes.flatMap(x => [x, ''])].join('\n');
  return { name: e.name, tscn, textures: e.textures, report, resPath: resRoot, files };
}

export function godotReportMarkdown(g: GodotScene): string {
  const lines = [`# Godot export: ${g.name}`, '', `Scene: \`${g.name}.tscn\` (copy this folder to \`${g.resPath}/\`).`, ''];
  lines.push(...reportSections(g.report, { dropped: 'Left out', approximated: 'Approximated', info: 'Notes' }));
  return lines.join('\n');
}

export function godotReadme(g: GodotScene): string {
  return [`# ${g.name} — Godot 4 export`, '',
    `1. Copy this folder into your Godot 4 project as \`${g.resPath}/\` (the scene's texture paths point there).`,
    `2. Open the project; Godot imports the textures.`,
    `3. Instance \`${g.name}.tscn\` where the effect should start (its origin is the caster / nozzle). It plays once on load;`,
    '   call `$AnimationPlayer.play("play")` on the instance to play it again.',
    '', 'Size, colour and fade over each particle\'s life are exact (Godot curves). Beams and moving 3D objects (if any) are',
    'drawn by vfx_ribbons.gd / vfx_bodies.gd from their .json files: when exporting a game, add *.json to the export resource filter. See report.md for what changed.', ''].join('\n');
}

/** Ribbon layers as compact JSON for vfx_ribbons.gd: Godot metres (+Y up), flat [x, y, z, width] per point. */
function ribbonsJson(ribbons: UeRibbon[], texRoot: string): string {
  const r = (x: number) => Math.round(x * 1000) / 1000;
  const layers = ribbons.map(b => ({
    name: b.name,
    ...(renderPriority(b.order) ? { priority: renderPriority(b.order) } : {}),
    // Per-path alpha already includes the layer opacity: the layer colour carries RGB only.
    color: [b.color.r, b.color.g, b.color.b, 1],
    additive: b.blend === 'additive',
    endFade: b.endFade ?? 0,
    ...(b.keepHead ? { keepHead: true } : {}),
    emission: b.emission ?? 0,
    softness: b.softness ?? 0,
    ...(b.textureFile ? {
      texture: `${texRoot}/${b.textureFile}`, grid: b.sheetGrid ?? [1, 1], cell: Math.max(0, b.cell ?? 0),
      tile: (b.tileCm ?? 0) / 100, scroll: b.scroll ?? [0, 0],
    } : {}),
    frames: b.frames.map(f => ({
      tick: f.tick,
      paths: (f.paths ?? (f.points.length ? [{ points: f.points, alpha: 1 }] : [])).map(p => ({
        a: p.alpha,
        ...('cell' in p && p.cell !== undefined ? { c: p.cell } : {}),
        p: p.points.flatMap(q => [r(q[0] / 100), r(q[2] / 100), r(q[1] / 100), r(q[3] / 100)]),
      })),
    })),
  }));
  return JSON.stringify({ format: 'vfx-studio-ribbons', version: 1, ticksPerSecond: 60, layers });
}
