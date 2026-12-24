// Unity export: the engine-neutral IR (src/export/unreal/fromPlan.ts, also behind the Godot export) converted to
// Unity units and axes (types.ts header): Unreal cm, (x, y=our z, z=our y) -> Unity m, (x, y, -z).
import { EVEN_LIFE_MESSAGE, evenFlow } from '../flowKeys.ts';
import { headTrailRibbon } from '../headTrail.ts';
import { BODY_CELL, BODY_FRAME } from '../bodies.ts';
import { unityBody } from './bodies.ts';
import type { UeColorKey, UeEmitter, UeFloatKey, UeLight, UePointTrack, UeRibbon, UnrealEffect, Vec3Width } from '../unreal/types.ts';
import type { UnityEffect, UnityEmitter, UnityLight, UnityReportItem, UnityRibbon } from './types.ts';
import { builtinMeshObj, isBuiltinMesh } from '../meshObj.ts';
import { reportSections, sharedReport, type SettingCode } from '../report.ts';

/** Settings Unity draws, so the shared format's "not exported" items for them do not apply. */
const HANDLES: SettingCode[] = ['spinOverLife', 'forceGain', 'shake'];

const r4 = (x: number) => Math.round(x * 10000) / 10000;
/** Unreal cm (x, our z, our y) -> Unity m (x, y, -z). */
const pos = (p: readonly number[]): number[] => [r4(p[0] / 100), r4(p[2] / 100), r4(-p[1] / 100)];
const dir = (p: readonly number[]): number[] => { const v = [p[0], p[2], -p[1]], l = Math.hypot(v[0], v[1], v[2]) || 1; return v.map(x => r4(x / l)); };
/** A sparse track as Unity's two flat arrays, under the given field names. */
const keyed = <T extends string, V extends string>(ticks: T, values: V, track: UePointTrack | undefined, convert: (p: readonly number[]) => number[]): Record<T | V, number[]> =>
  ({ [ticks]: (track ?? []).map(([t]) => t), [values]: (track ?? []).flatMap(([, p]) => convert(p)) }) as Record<T | V, number[]>;

/** Preview light intensity (Three.js, ~candela at metre scale) -> Unity built-in Light.intensity (0..8 typical), and the
 *  range stretch: Unity's built-in falloff reaches zero at the range, three's decays smoothly past it. Measured on the
 *  feature grid light row (pool brightness x1.08, lit area x0.96 vs the editor; 0.1 / x1 gave x0.46 / x0.28), 2026-10-29. */
export const UNITY_LIGHT_SCALE = 0.15;
/** Particle System Force Field gravity for our attraction (m/s²): Unity pulls far harder per unit, so the grid attract
 *  case (8 m/s² toward a point 1.5 m away) matched the editor by eye at x0.03 (probed x1 / 0.1 / 0.03 / 0.01, 2026-10-30;
 *  x1 flung the particles over 2 m). Calibrated on that one distance: the exact Unity force law is not documented. */
export const UNITY_ATTRACT_SCALE = 0.03;
export const UNITY_LIGHT_RANGE = 1.3;

function emitterFrom(authored: UeEmitter, report: UnityReportItem[]): UnityEmitter {
  const { e, speed: flow = [], evened } = evenFlow(authored);
  if (evened) report.push({ level: 'approximated', item: e.name, message: EVEN_LIFE_MESSAGE });
  const s = e.shape, mid = Math.max(1e-6, (e.sizeCmMin + e.sizeCmMax) / 2);
  const bursts = e.bursts.filter(b => b.count > 0);
  const flat = (keys: UeFloatKey[], f: (v: number) => number) => ({ t: keys.map(k => r4(k.t)), v: keys.map(k => r4(f(k.v))) });
  const size = flat(e.sizeOverLife, v => v / mid), alpha = flat(e.opacityOverLife, v => v);
  const colors: UeColorKey[] = e.colorOverLife;
  if (e.vortex) report.push({ level: 'info', item: e.name, message: 'Vortex swirl is applied per particle by VfxStudioEffect with the same formula as the editor (tangential pull with exponential falloff, inward pull).' });
  if (e.noise) report.push({ level: 'approximated', item: e.name, message: 'Curl noise becomes the Noise module (strength matched roughly; check the look).' });
  if (e.attract) report.push({ level: 'info', item: e.name, message: 'Attraction is applied per particle by VfxStudioEffect with the same formula as the editor (soft radius; particles inside the kill radius die).' });
  // Flat quads: Unity's Horizontal Billboard lies on the ground; other facing axes have no billboard mode.
  const flatQuad = !!e.facingAxis && Math.abs(e.facingAxis[2]) > 0.9;
  if (e.facingAxis && !flatQuad) report.push({ level: 'approximated', item: e.name, message: 'A flat quad facing a sideways axis is drawn facing the camera (Unity billboards lie flat only on the ground).' });
  if (e.groundCollision) report.push({ level: 'approximated', item: e.name, message: 'Ground collision becomes the Collision module against a world plane at the floor height.' });
  return {
    name: e.name, ...(e.order ? { order: e.order } : {}), position: pos(e.position), direction: dir(e.direction),
    shape: s.kind === 'cylinder' ? 'sphere' : s.kind,
    radius: r4(('radiusCm' in s ? s.radiusCm : 0) / 100), angleDeg: s.kind === 'cone' ? r4(s.angleDeg) : 0,
    boxSize: s.kind === 'box' ? pos(s.extentsCm).map(v => r4(Math.abs(v) * 2)) : [0, 0, 0],
    rateTicks: e.rateOverTime.map(([t]) => t), rateValues: e.rateOverTime.map(([, v]) => r4(v)),
    burstTicks: bursts.map(b => b.tick), burstCounts: bursts.map(b => b.count),
    burstHasPosition: bursts.map(b => (b.positionCm ? 1 : 0)), burstPositions: bursts.flatMap(b => (b.positionCm ? pos(b.positionCm) : [0, 0, 0])),
    lifetimeMin: r4(e.lifetimeSecMin), lifetimeMax: r4(e.lifetimeSecMax), speedMin: r4(e.speedCmSMin / 100), speedMax: r4(e.speedCmSMax / 100),
    acceleration: pos(e.acceleration), drag: r4(e.drag),
    hasNoise: !!e.noise, noiseAmplitude: r4((e.noise?.amplitudeCmS2 ?? 0) / 100), noiseFrequency: r4(e.noise?.frequency ?? 0),
    flowKeysT: flow.map(([t]) => r4(t)), flowKeysSpeed: flow.flatMap(([, v]) => pos(v)),
    hasAttract: !!e.attract, attractPosition: e.attract ? pos(e.attract.positionCm) : [0, 0, 0], attractStrength: r4(((e.attract?.strengthCmS2 ?? 0) / 100) * UNITY_ATTRACT_SCALE),
    ...keyed('attractTrackTicks', 'attractTrackPositions', e.attract?.track, pos), ...keyed('vortexTrackTicks', 'vortexTrackPositions', e.vortex?.track, pos),
    ...keyed('vortexAxisTicks', 'vortexAxisValues', e.vortex?.axisTrack, dir), ...keyed('axisTicks', 'axisValues', e.axisTrack, dir),
    attractKillRadius: r4((e.attract?.killRadiusCm ?? 0) / 100),
    // Exact editor forces (VfxStudioEffect.ApplyFields): pull in m/s² and soft radius in m.
    attractAccel: r4((e.attract?.strengthCmS2 ?? 0) / 100), attractSoftRadius: r4((e.attract?.softRadiusCm ?? 0) / 100),
    hasVortex: !!e.vortex, vortexPosition: e.vortex ? pos(e.vortex.positionCm) : [0, 0, 0], vortexAxis: e.vortex ? dir(e.vortex.axis) : [0, 1, 0],
    vortexStrength: r4((e.vortex?.strengthCmS2 ?? 0) / 100), vortexInward: r4((e.vortex?.inwardCmS2 ?? 0) / 100),
    // Unity space mirrors Z, which flips the handedness of the swirl's cross product: negate to keep the editor's spin.
    vortexTangential: r4(-(e.vortex?.strengthCmS2 ?? 0) / 100), vortexFalloff: r4(Math.max(0.01, (e.vortex?.falloffCm ?? 100) / 100)),
    gains: Object.entries(e.forceGain ?? {}).map(([force, track]) => ({ force: force as UnityEmitter['gains'][number]['force'], ticks: track.map(([t]) => t), values: track.map(([, v]) => r4(v)) })),
    hasCollision: !!e.groundCollision, groundY: r4((e.groundCollision?.groundZCm ?? 0) / 100), restitution: r4(e.groundCollision?.restitution ?? 0),
    collisionMode: e.groundCollision?.mode ?? '',
    sizeMin: r4(e.sizeCmMin / 100), sizeMax: r4(e.sizeCmMax / 100), sizeKeysT: size.t, sizeKeysV: size.v,
    colorKeysT: colors.map(k => r4(k.t)), colorKeysRgb: colors.flatMap(k => [r4(k.r), r4(k.g), r4(k.b)]),
    alphaKeysT: alpha.t, alphaKeysV: alpha.v,
    spinMinDeg: r4(e.spinDegMin), spinMaxDeg: r4(e.spinDegMax), angularVelocityMinDeg: r4(e.angularVelocityDegSMin), angularVelocityMaxDeg: r4(e.angularVelocityDegSMax),
    spinKeysT: (e.spinOverLife ?? []).map(k => r4(k.t)), spinKeysV: (e.spinOverLife ?? []).map(k => r4(k.v)),
    alignment: flatQuad ? 'flat' : e.facingAxis ? 'camera' : e.alignment === 'worldUpCameraFacing' ? 'worldUp' : e.alignment, stretchRatio: r4(e.stretchRatio), blend: e.blend, emission: r4(e.emission ?? 0),
    texture: e.textureFile ?? '',
    // Variants sheets (soft-glow: dot, ring, ...) are one static cell per particle, never animated (as Godot/Unreal):
    // variantFrame = the editor's cell, -1 = random per particle. Blessing's halo animated from the dot cell instead.
    flipColumns: e.flipbook?.columns ?? 1, flipRows: e.flipbook?.rows ?? 1, flipFps: e.flipbook?.variantFrame !== undefined ? 0 : e.flipbook?.fps ?? 0,
    flipLoop: e.flipbook?.loop ?? false, flipRandomStart: e.flipbook?.randomStartFrame ?? false,
    flipStartFrame: e.flipbook?.variantFrame ?? e.flipbook?.startFrame ?? (e.flipbook?.randomStartFrame === false ? 0 : -1),
    attachToSource: e.attachToSource === true,
    followMotion: e.followMotion === 'forward' ? 1 : e.followMotion === 'backward' ? -1 : 0,
    trackTicks: (e.sourceTrack ?? []).map(([t]) => t), trackPositions: (e.sourceTrack ?? []).flatMap(([, p]) => pos(p)),
  };
}

function lightFrom(l: UeLight): UnityLight {
  return {
    name: l.name, color: l.color.map(r4), intensityTicks: l.intensity.map(([t]) => t), intensityValues: l.intensity.map(([, v]) => r4(v * UNITY_LIGHT_SCALE)),
    range: r4(Math.max(0.1, l.radiusCm / 100 * UNITY_LIGHT_RANGE)), position: pos(l.positionCm),
    trackTicks: (l.sourceTrack ?? []).map(([t]) => t), trackPositions: (l.sourceTrack ?? []).flatMap(([, p]) => pos(p)),
  };
}

/** LineRenderer evaluates its alpha gradient (the end fade) and width curve only at the path's vertices: a 2-point path
 *  (Helix core/haze, Pulse rays) got alpha 0 at both of its only vertices and was never drawn (the Unreal importer had
 *  the same bug, a1f8d5b). Short faded paths are resampled to this many evenly spaced points. */
export const MIN_FADE_POINTS = 17;
export function resampleForFade(points: Vec3Width[], endFade: number): Vec3Width[] {
  if (!(endFade > 0) || points.length < 2 || points.length >= MIN_FADE_POINTS) return points;
  const segs = points.length - 1, out: Vec3Width[] = [];
  for (let j = 0; j < MIN_FADE_POINTS; j++) {
    const t = (j / (MIN_FADE_POINTS - 1)) * segs, s = Math.min(segs - 1, Math.floor(t)), f = t - s;
    const a = points[s], b = points[s + 1];
    out.push([0, 1, 2, 3].map(k => a[k] + (b[k] - a[k]) * f) as Vec3Width);
  }
  return out;
}

function ribbonFrom(b: UeRibbon): UnityRibbon {
  // A trail's tail fades over its first points, which are dense enough as they are.
  const shaped = b.keepHead ? (p: Vec3Width[]) => p : (p: Vec3Width[]) => resampleForFade(p, b.endFade ?? 0);
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const textured = !!b.textureFile, cell = textured ? Math.max(0, b.cell ?? 0) : 0;
  return {
    name: b.name, ...(b.order ? { order: b.order } : {}), color: [r4(b.color.r), r4(b.color.g), r4(b.color.b)], additive: b.blend === 'additive', emission: r4(b.emission ?? 0), texture: b.textureFile ?? '', endFade: r4(b.endFade ?? 0), ...(b.keepHead ? { keepHead: true } : {}),
    grid: textured ? [...(b.sheetGrid ?? [1, 1])] : [1, 1], cell, tile: textured ? r4((b.tileCm ?? 0) / 100) : 0,
    scroll: textured && b.scroll ? [r4(b.scroll[0]), r4(b.scroll[1])] : [0, 0], softness: textured ? 0 : r4(b.softness ?? 0),
    frames: b.frames.map(f => ({
      tick: f.tick,
      paths: (f.paths ?? (f.points.length ? [{ points: f.points, alpha: 1 }] : [])).map(p => ({
        alpha: r4(p.alpha), cell: textured && 'cell' in p && p.cell !== undefined ? Math.max(0, p.cell) : cell,
        points: shaped(p.points).flatMap(q => [r3(q[0] / 100), r3(q[2] / 100), r3(-q[1] / 100), r3(q[3] / 100)]),
      })),
    })),
  };
}

/** effect.unity.json plus the files that ship next to it (Meshes/*.obj); textures are copied from the sprite library by the caller. */
export function unityEffectFrom(e: UnrealEffect): { effect: UnityEffect; report: UnityReportItem[]; files: { path: string; text: string }[] } {
  const report: UnityReportItem[] = [];
  const trailRibbons: UnityRibbon[] = [], trailEmitters: UnityEmitter[] = [];
  for (const t of e.trails ?? []) {
    const r = headTrailRibbon(t, e.durationTicks);
    if (r) { trailRibbons.push(ribbonFrom(r)); continue; }
    // Trails left by many particles (sparks): Unity's own per-particle Trails module on a copy of the spawning emitter
    // (same seed name as its billboard so both draw the same particles). They were dropped before (feature grid 2026-10-29).
    const em = emitterFrom(t.emitter, report), flip = (keys: { t: number }[]) => [...keys].reverse().map(k => r4(1 - k.t));
    trailEmitters.push({ ...em, name: `${t.name}_Trail`, order: t.order, trail: {
      lifetime: r4(t.lifetimeSec), width: r4(t.widthCm / 100),
      widthKeysT: flip(t.widthOverTrail), widthKeysV: [...t.widthOverTrail].reverse().map(k => r4(k.v)),
      colorKeysT: flip(t.colorOverTrail), colorKeysRgb: [...t.colorOverTrail].reverse().flatMap(k => [r4(k.r), r4(k.g), r4(k.b)]),
      alphaKeysT: flip(t.opacityOverTrail), alphaKeysV: [...t.opacityOverTrail].reverse().map(k => r4(k.v)),
      blend: t.blend, emission: r4(t.emission ?? 0), texture: t.textureFile ?? '', trailOnly: !t.parentEmitterName, seedName: t.parentEmitterName ?? t.emitter.name,
    } });
  }
  if (trailEmitters.length) report.push({ level: 'approximated', item: 'trails', message: `${trailEmitters.length} trail(s) left by many particles use Unity's per-particle Trails module (trail length as a share of the particle's life).` });
  // Mesh particles: the built-in mesh as OBJ under Meshes/, drawn by the Particle System in Mesh render mode.
  const meshEmitters: UnityEmitter[] = [], meshFiles = new Set<string>();
  for (const me of e.meshEmitters ?? []) {
    if (!isBuiltinMesh(me.mesh)) { report.push({ level: 'dropped', item: me.emitter.name, message: `Mesh "${me.mesh}" is not a built-in mesh.` }); continue; }
    const em = emitterFrom(me.emitter, report), file = `${me.mesh}.obj`;
    meshFiles.add(file);
    meshEmitters.push({ ...em, sizeMin: r4(em.sizeMin * me.scale), sizeMax: r4(em.sizeMax * me.scale), texture: '', flipColumns: 1, flipRows: 1, flipFps: 0,
      mesh: { file, scaleY: r4(me.scaleY), orientation: me.orientation, direction: me.direction ? dir(me.direction) : [0, 1, 0], tilt: r4(me.tilt), lit: me.lit } });
  }
  if (meshEmitters.length) report.push({ level: 'approximated', item: 'meshes', message: `${meshEmitters.length} mesh-particle layer(s) use the Particle System's Mesh render mode with the built-in mesh (Meshes/*.obj); tumbling uses random 3D start rotations.` });
  const effect: UnityEffect = {
    format: 'vfx-studio-unity', version: 1, name: e.name, durationTicks: e.durationTicks, ticksPerSecond: 60, sourceHeight: r4((e.sourceHeightCm ?? 0) / 100),
    emitters: [...e.emitters.map(x => emitterFrom(x, report)), ...trailEmitters, ...meshEmitters], lights: e.lights.map(lightFrom), ribbons: [...e.ribbons.map(ribbonFrom), ...trailRibbons], textures: e.textures, meshes: [...meshFiles], bodies: (e.bodies ?? []).map(unityBody),
    flashes: (e.flashes ?? []).map(f => ({ tick: f.tick, durationTicks: f.durationTicks, color: f.color.map(r4), alpha: r4(f.alpha) })),
    // Z mirrors with the axes; a roll about the view axis looks the same in both.
    shakes: (e.shake ?? []).map(t => ({ tick: t.tick, frames: t.frames.flatMap(([x, y, z, roll]) => [x, y, r4(-z), r4((roll * 180) / Math.PI)]) })),
  };
  report.push(...sharedReport(e.report, HANDLES));
  if (effect.flashes.length) report.push({ level: 'approximated', item: 'flashes', message: 'Screen flashes become a full-screen quad in front of the camera (VfxStudioEffect.flashCamera, else Camera.main).' });
  if (effect.shakes.length) report.push({ level: 'info', item: 'camera shake', message: 'The effect shakes the camera it is seen by (VfxStudioEffect.flashCamera, else Camera.main), fully within 20 m and not beyond 60 m; set cameraShake to 0 to turn it off.' });
  if (trailRibbons.length) report.push({ level: 'approximated', item: 'trails', message: `${trailRibbons.length} particle trail(s) behind moving heads are baked as beam layers (head track over the trail history, width/fade like the editor; head stays full, tail fades).` });
  if (effect.bodies.length) report.push({ level: 'info', item: '3D objects', message: `${effect.bodies.length} layer(s) of 3D objects (paths, paper and cloth, pictures, imported models) are moved and bent by VfxStudioEffect as in the editor.` });
  for (const b of e.bodies ?? []) if (b.repeats && b.textureFile && new Set(b.pieces.flatMap(p => p.frames.filter((_, i) => i % BODY_FRAME === BODY_CELL))).size > 1) report.push({ level: 'approximated', item: b.name, message: 'A tiled or scrolling picture on a 3D object shows one cell of its sheet.' });
  if (e.ribbons.length) report.push({ level: 'info', item: 'ribbons', message: `${e.ribbons.length} beam/ribbon layer(s) are drawn by LineRenderers from baked per-frame geometry (camera-facing; one sheet cell per path, tiled or stretched, UV scroll and soft edges like the editor; no distortion).` });
  report.push({ level: 'info', item: 'scale', message: `Unity uses metres and +Y up; Z is mirrored (Unity is left-handed). The prefab origin is the Source anchor. Light intensity = preview intensity x ${UNITY_LIGHT_SCALE} (built-in pipeline scale).` });
  return { effect, report, files: [...meshFiles].map(f => ({ path: `Meshes/${f}`, text: builtinMeshObj(f.replace(/\.obj$/, '') as Parameters<typeof builtinMeshObj>[0]) })) };
}

export function unityReportMarkdown(name: string, report: UnityReportItem[]): string {
  return [`# Unity export: ${name}`, '', ...reportSections(report, { dropped: 'Left out', approximated: 'Approximated', info: 'Notes' })].join('\n');
}

export function unityReadme(name: string): string {
  return [`# ${name} - Unity export`, '',
    'Unity 6 (6000.x), built-in render pipeline or URP.', '',
    '1. Copy `integrations/unity/VfxStudio` (from the VFX-Tool repo) into your project as `Assets/VfxStudio/` (once per project).',
    `2. Copy this folder into the project, e.g. \`Assets/VfxStudioEffects/${name}/\`.`,
    `3. In Unity: Tools > VFX Studio > Import Effect..., pick \`effect.unity.json\` in that folder. It builds \`${name}.prefab\` next to it`,
    '   (one Particle System per emitter, Lights, a VfxStudioEffect player for timing, bursts, moving sources and beams).',
    '4. Drag the prefab into a scene where the effect should start (its origin is the caster / nozzle; in VFX Studio it stood',
    '   sourceHeight metres above the floor, see effect.unity.json). It plays on enable;',
    '   call `GetComponent<VfxStudio.VfxStudioEffect>().Play()` to fire it again.', '',
    'Command line: `Unity.exe -batchmode -quit -projectPath <project> -executeMethod VfxStudio.EditorTools.VfxStudioImporter.ImportCli -vfxPackage <this folder>`', '',
    'See report.md for what changed versus the VFX Studio preview.', ''].join('\n');
}
