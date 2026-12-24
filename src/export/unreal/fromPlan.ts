// Unreal exporter, step 1: our compiled effect -> UnrealEffect (types.ts). Reads the same compiled preview plans
// the Roblox exporter reads (compileParticlePreview / compilePathPreview), so an export matches the editor as
// closely as Niagara's stock modules allow. Every approximation or drop goes into `report` (mirrors 16-PORTABILITY).
//
// Unity and Godot build on this format too, so it keeps what the editor does exactly (rate, every burst, force strength
// over time) and leaves engine limits to each engine: forUnreal.ts, godot/scene.ts, unity/fromUnreal.ts. Report items
// about Niagara carry only: 'unreal'. Keyframed emitter values other than the rate are exported at tick 0 (reported).
import type { ColorValue, EffectDocumentV2 } from '../../model/types.ts';
import { TICKS_PER_SECOND } from '../../model/types.ts';
import { compileParticlePreview, type ParticlePreviewLayer, type ParticleTrailLayer, type PointLightLayer } from '../../graph/toParticles.ts';
import { compilePathPreview, type PathPreviewLayer } from '../../graph/toPaths.ts';
import type { StripPicture } from '../../graph/pathPlan.ts';
import type { SpriteSheet } from '../../assets/spriteLibrary.ts';
import type { ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { bakeTrailFrames, trailBakeReason } from '../trailBake.ts';
import { compileLifeCurve, compileLifeGradient, sampleLifeCurve, sampleLifeGradient } from '../../render/billboardLife.ts';
import { lightTrack } from '../../graph/lightIntensity.ts';
import { shakeTracks } from '../../graph/cameraShake.ts';
import { rateTrack } from '../rateTrack.ts';
import { DISSOLVE_MESSAGE, dissolveFade, dissolveTimes } from '../dissolveFade.ts';
import { lostLooks, lostMeshLooks } from '../lostLooks.ts';
import { emitterParentRandomKey, fnv1a32Utf8 } from '../../runtime/random.ts';
import { applyGrade, greyTextured, hueRotate, multiplyColors } from '../../graph/recolor.ts';
import { layerTint, settledColor } from '../../graph/pathColor.ts';
import { trackValue } from '../../graph/keyframes.ts';
import type { LayerAnimation } from '../../graph/keyframes.ts';
import type { MovingPoint } from '../../runtime/movingPoint.ts';
import { engineParts, partsReport } from '../engineParts.ts';
import { flowKeys } from '../flowKeys.ts';
import { changedTicks, pathCount } from '../onTrack.ts';
import { INHERITED_MESSAGE, inheritedLaunch } from '../inheritedLaunch.ts';
import { bodiesFrom, needsBody, type ImportedFile } from '../bodies.ts';
import { meshIsTransparent } from '../../graph/particlePlan.ts';
import { plainLayer } from '../plainLayer.ts';
import { softEdge } from '../softEdge.ts';
import { drawOrder, rankOrders } from '../drawOrder.ts';
import { nameImportedTextures } from '../importedTextures.ts';
import { ONE_COLOR } from '../report.ts';
import {
  CM_PER_METER, toUe, toUeDir,
  type UeColorKey, type UeEmitter, type UeFloatKey, type UeFlipbook, type UeLight, type UeReportItem, type UeRibbon,
  type UeSpawnShape, type UeStepTrack, type UeParticleTrail, type UeMeshEmitter, type UnrealEffect, type Vec3, type Vec3Width,
} from './types.ts';

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const deg = (rad: number) => (rad * 180) / Math.PI;
const linToSrgb = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
const srgbToLinear = (s: number) => (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
const safeName = (id: string) => id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 60);
/** Screen-flash sprite size (cm): covers the view from up to ~100 m away at a 90° field of view. */
const FLASH_SIZE_CM = 20000;
/** The preview's transverse soft edge of untextured ribbons (RibbonGeometry.ts ribbonSoftness; not imported: it pulls in three). */
const ribbonSoftness = (blend: string) => (blend === 'additive' ? 1 : blend === 'normal' ? 0.25 : 0);
/** A sheet of thin lines (lightning): nothing of it reaches the outer 80% of the strip. */
const isThinLine = (sheet: SpriteSheet) => !!sheet.lineProfile && sheet.columns * sheet.rows > 1 && sheet.lineProfile.every(([offset, alpha]) => offset < 0.2 || alpha < 0.02);
/** UeRibbon.crossSection: the editor's smoothstep soft edge for untextured strips, a line sheet's straightened line (many
 *  such strips can share one mesh); every other picture is drawn as it is. */
function crossSectionOf(l: StripPicture & Pick<PathPreviewLayer, 'blend'>): { crossSection?: [number, number][] } {
  if (l.sprite) return isThinLine(l.sprite.sheet) ? { crossSection: l.sprite.sheet.lineProfile!.map(([o, a]) => [o, a] as [number, number]) } : {};
  const s = ribbonSoftness(l.blend);
  if (s <= 0) return {};
  return { crossSection: softEdge(s) };
}
const greyNote = (item: string, from: string, to: string): UeReportItem => ({ level: 'approximated', item,
  message: `Recoloured texture: ${from} is coloured and the engine cannot recolour texture x colour like the editor, so it ships as ${to} with the hue in the colour (exact for one-hue sheets; colour variation inside the sheet is lost).` });

/** Sample times for a life curve: its own key positions, else evenly spaced 9 points (no 20-key engine cap here). */
function lifeTimes(...sources: (number[] | undefined)[]): number[] {
  const set = new Set<number>([0, 1]);
  for (const s of sources) for (const x of s ?? []) if (x >= 0 && x <= 1) set.add(r3(x));
  return [...set].sort((a, b) => a - b);
}

/** `sheetHue`: a recoloured part on a grey sheet variant carries the sheet's hue in its colour (recolor.ts greyTextured). */
function colourSequences(layer: Pick<ParticlePreviewLayer, 'color' | 'opacity' | 'colorOverLife' | 'opacityOverLife' | 'grade' | 'hueShift' | 'dissolve'>, ts: number[], sheetHue?: ColorValue) {
  const grad = compileLifeGradient(layer.colorOverLife), op = compileLifeCurve(layer.opacityOverLife), out = [0, 0, 0, 0];
  const colorOverLife: UeColorKey[] = [], opacityOverLife: UeFloatKey[] = [];
  for (const t of ts) {
    sampleLifeGradient(grad, t, out);
    const srgb: [number, number, number] = [linToSrgb(out[0]), linToSrgb(out[1]), linToSrgb(out[2])];
    const asColorValue = { srgb: '#' + srgb.map(c => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase(), alpha: 1 };
    const lit = multiplyColors(asColorValue, layer.color);
    const c = hueRotate(applyGrade(sheetHue ? multiplyColors(lit, sheetHue) : lit, layer.grade), layer.hueShift ?? 0);
    const rgb = [1, 3, 5].map(i => parseInt(c.srgb.slice(i, i + 2), 16) / 255);
    colorOverLife.push({ t, r: r3(rgb[0]), g: r3(rgb[1]), b: r3(rgb[2]), a: 1 });
    const a = layer.opacity * layer.color.alpha * out[3] * sampleLifeCurve(op, t) * dissolveFade(layer.dissolve, t);
    opacityOverLife.push({ t, v: r3(Math.min(1, Math.max(0, a))) });
  }
  return { colorOverLife, opacityOverLife };
}

function flipbookOf(layer: ParticlePreviewLayer, meanLifeSeconds: number, file = layer.sprite?.sheet.file ?? ''): { textureFile?: string; flipbook?: UeFlipbook } {
  const sp = layer.sprite;
  if (!sp) return {};
  const { columns, rows } = sp.sheet;
  if (columns === 1 && rows === 1) return { textureFile: file };
  const frames = columns * rows;
  // Keep legacy animation fields for existing exporters; consumers that understand variantFrame
  // can match the editor's static cell selection even when the renderer mode says overLife/fps.
  const variant = sp.sheet.kind === 'variants' ? { variantFrame: sp.variant >= 0 ? sp.variant : -1 } : {};
  if (sp.mode === 'first') return { textureFile: file, flipbook: { columns, rows, fps: 0, loop: false, randomStartFrame: sp.sheet.kind === 'variants' || sp.variant < 0, ...(sp.variant >= 0 ? { startFrame: sp.variant } : {}), ...variant } };
  if (sp.mode === 'overLife') { const fps = r3(frames / Math.max(0.05, meanLifeSeconds)); return { textureFile: file, flipbook: { columns, rows, fps, loop: false, randomStartFrame: sp.randomStart, ...variant } }; }
  return { textureFile: file, flipbook: { columns, rows, fps: sp.fps, loop: sp.loop !== false, randomStartFrame: sp.randomStart, ...variant } };
}

/** A random-variant sheet on an emitter that births exactly one particle: the cell the editor draws for it (its
 *  parentRandomKey hash, as spriteCell picks), so a lone halo or core keeps the editor's glow style instead of a
 *  per-run random one (a ring vs a tight dot changes the look). Undefined when there is more than one particle. */
function singleParticleVariant(d: ParticleEmitterDescriptor, flipbook: UeFlipbook | undefined): number | undefined {
  if (!flipbook || flipbook.variantFrame !== -1 || d.rate) return undefined;
  const live = d.bursts.filter(b => b.count > 0);
  if (live.length !== 1 || live[0].count !== 1) return undefined;
  const n = flipbook.columns * flipbook.rows;
  const key = emitterParentRandomKey({ documentSeed: d.documentSeed, randomStreamId: d.randomStreamId, eventRandomKey: live[0].eventRandomKey, entityOrdinal: 0 });
  return Math.min(n - 1, Math.floor((fnv1a32Utf8(key) / 4294967296) * n));
}

const shapeOf = (em: NonNullable<ParticleEmitterDescriptor['emission']>): UeSpawnShape => {
  const rCm = em.radius * CM_PER_METER;
  switch (em.shape) {
    case 'sphere': return { kind: 'sphere', radiusCm: rCm };
    case 'disc': return { kind: 'disc', radiusCm: rCm };
    case 'cone': return { kind: 'cone', angleDeg: deg(em.coneAngle), radiusCm: rCm };
    // The editor fills a cube of half-size Radius (runtime/particles.ts); it fell through to a point before (feature grid 2026-10-29).
    case 'box': return { kind: 'box', extentsCm: [rCm, rCm, rCm] };
    case 'path': return { kind: 'point' }; // only reached without paths: alongPath() splits real path emitters first
    default: return { kind: 'point' };
  }
};

/** A force's per-tick strength (gain index = tick - 1, the last value holds) as a step track of multipliers. */
function gainTrack(gain: number[]): UeStepTrack {
  const out: UeStepTrack = [];
  gain.forEach((g, i) => { const v = Math.round(g * 100) / 100; if (v !== out.at(-1)?.[1]) out.push([i, v]); });
  return out;
}

const unitUe = (v: readonly number[]): Vec3 => toUeDir([v[0], v[1], v[2]]).map(r3) as Vec3;

/** A moving centre or axis under `key`, when there is one (the descriptor is already this path's own, onTrack.ts). */
const moving = <K extends string>(key: K, points: MovingPoint[] | undefined, value: (p: readonly number[]) => Vec3): { [k in K]?: [number, Vec3][] } =>
  (points ? { [key]: changedTicks(points[0], value) } : {}) as { [k in K]?: [number, Vec3][] };

function emitterFrom(layer: ParticlePreviewLayer, d: ParticleEmitterDescriptor, origin: readonly number[], duration: number, name: string, report: UeReportItem[]): UeEmitter {
  const relCm = (p: readonly number[]): Vec3 => toUe([p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]);
  const inherited = inheritedLaunch(d);
  if (inherited) { d = inherited; if (!report.some(r => r.item === layer.nodeId && r.message === INHERITED_MESSAGE)) report.push({ level: 'approximated', item: layer.nodeId, message: INHERITED_MESSAGE }); }
  const em = d.emission;
  let direction: Vec3 = [0, 0, 1], speed: [number, number] = [0, 0], shape: UeSpawnShape = { kind: 'point' };
  if (em) {
    const a = em.axis, n = Math.hypot(a[0], a[1], a[2]) || 1;
    direction = toUeDir([a[0] / n, a[1] / n, a[2] / n]);
    speed = [r3(em.speed.min * CM_PER_METER), r3(em.speed.max * CM_PER_METER)];
    shape = shapeOf(em);
  } else if (d.initialVelocity.kind === 'vector') {
    const v = d.initialVelocity.value, n = Math.hypot(v[0], v[1], v[2]);
    if (n > 1e-9) direction = toUeDir([v[0] / n, v[1] / n, v[2] / n]);
    speed = [r3(n * CM_PER_METER), r3(n * CM_PER_METER)];
  } else speed = [r3(d.initialVelocity.speed * CM_PER_METER), r3(d.initialVelocity.speed * CM_PER_METER)];

  let acceleration: Vec3 = [0, 0, 0], drag = 0;
  const forceGain: NonNullable<UeEmitter['forceGain']> = {};
  let noise: UeEmitter['noise'], attract: UeEmitter['attract'], vortex: UeEmitter['vortex'], groundCollision: UeEmitter['groundCollision'];
  for (const op of d.operators) {
    if (op.kind === 'gravity') { const g = toUe(op.acceleration).map((v, i) => acceleration[i] + v) as Vec3; acceleration = g; }
    else if (op.kind === 'drag') drag += op.coefficient / Math.LN2;
    else if (op.kind === 'noise') { noise = { amplitudeCmS2: r3(op.amplitude * CM_PER_METER), frequency: r3(op.frequency) }; report.push({ level: 'info', item: layer.nodeId, only: 'unreal', message: `Turbulence exported as Niagara Curl Noise Force (amplitude ${r3(op.amplitude * CM_PER_METER)} cm/s²) — unlike Roblox this is kept, not dropped.` }); }
    else if (op.kind === 'attract') attract = { positionCm: relCm(op.center), ...moving('track', op.centers, relCm), strengthCmS2: r3(op.acceleration * CM_PER_METER), softRadiusCm: r3(op.softRadius * CM_PER_METER), killRadiusCm: r3(op.killRadius * CM_PER_METER) };
    else if (op.kind === 'vortex') vortex = { positionCm: relCm(op.center), axis: toUeDir(op.axis), ...moving('track', op.centers, relCm), ...moving('axisTrack', op.axes, unitUe), strengthCmS2: r3(op.tangential * CM_PER_METER), inwardCmS2: r3(op.inward * CM_PER_METER), falloffCm: r3(op.falloff * CM_PER_METER) };
    else if (op.kind === 'ground') groundCollision = { groundZCm: r3(-origin[1] * CM_PER_METER), // the floor (world y 0) relative to the origin
       restitution: op.restitution, mode: op.mode === 'slide' ? 'stop' as const : op.mode === 'kill' ? 'kill' as const : 'bounce' as const };
    if (op.kind !== 'ground' && op.kind !== 'flow' && op.gain?.some(g => g !== 1)) {
      // Two gravities with different strengths share one acceleration: only a lone force keeps its track.
      const alone = d.operators.filter(o => o.kind === op.kind).length === 1;
      if (alone) forceGain[op.kind] = gainTrack(op.gain);
      report.push({ level: 'approximated', item: layer.nodeId, ...(alone ? { code: 'forceGain' as const } : {}), message: `A force strength that changes over time (${op.kind}) is exported at full strength.` });
    }
  }
  const life: [number, number] = [r3(d.lifetimeTicks.min / TICKS_PER_SECOND), r3(d.lifetimeTicks.max / TICKS_PER_SECOND)];
  const sizeCurve = compileLifeCurve(layer.sizeOverLife);
  const ts = lifeTimes(layer.sizeOverLife.keys.map(k => k.x), layer.opacityOverLife.keys.map(k => k.x), layer.colorOverLife.stops.map(s => s.position), dissolveTimes(layer.dissolve));
  const mid = ((d.size.min + d.size.max) / 2) * CM_PER_METER, env = ((d.size.max - d.size.min) / 2) * CM_PER_METER;
  const sizeOverLife: UeFloatKey[] = ts.map(t => ({ t, v: r3(mid * sampleLifeCurve(sizeCurve, t)) }));
  const grey = layer.sprite ? greyTextured(layer.sprite.sheet, layer.grade, layer.hueShift) : undefined;
  if (grey) report.push(greyNote(layer.nodeId, layer.sprite!.sheet.file, grey.file));
  const { colorOverLife, opacityOverLife } = colourSequences(layer, ts, grey?.hue);
  const velocityAligned = layer.alignment === 'velocity';
  if (layer.alignment === 'worldAxis') report.push({ level: 'info', item: layer.nodeId, only: 'unreal', message: 'World-facing flat sprites (ground rings) map to Niagara sprite renderer Alignment=CustomFacingVector / facing plane; verify orientation after import.' });
  const stretchRatio = velocityAligned ? Math.max(1, layer.stretchRatio) : 1;
  if (layer.dissolve) report.push({ level: 'approximated', item: layer.nodeId, message: DISSOLVE_MESSAGE });
  if (layer.rim) report.push({ level: 'dropped', item: layer.nodeId, message: 'Sprite rim glow is not exported.' });
  const spin = d.spin, flow = flowKeys(d);
  const sourceTrack: UeEmitter['sourceTrack'] = d.sourceTrack && changedTicks(d.sourceTrack, relCm);
  for (const t of d.animation ?? []) {
    const p = t.path.join('.');
    if (p === 'rate.perSecond') continue;
    report.push({ level: 'approximated', item: layer.nodeId, message: `The keyframed value ${p} is exported at its first value.` });
  }
  // Confirmed against real UE 5.8 templates (2026-10-01 enumeration via FNiagaraStackGraphUtilities::GetStackFunctionInputs):
  // Fountain always has a SpawnRate module (continuous spawn); SimpleSpriteBurst has SpawnBurst_Instantaneous but no
  // SpawnRate; Minimal has NEITHER (InitializeParticle/ParticleState only) -- it cannot spawn anything on its own, so
  // it is only picked for an emitter with no rate and no bursts (should not occur for a real component; the plugin
  // reports it so it's never a silent empty system).
  // forUnreal.ts splits what one Niagara emitter cannot spawn.
  const template: UeEmitter['suggestedTemplate'] = d.rate ? 'Fountain' : d.bursts.some(b => b.count > 0) ? 'SimpleSpriteBurst' : 'Minimal';
  if (template === 'Minimal') report.push({ level: 'approximated', item: layer.nodeId, only: 'unreal', message: 'No continuous rate or burst found; the Minimal template has no spawn module, so this emitter needs a SpawnRate or Burst module added by hand in Niagara.' });
  return {
    name,
    suggestedTemplate: template,
    order: drawOrder(layer),
    position: relCm(d.sourceTrack ? d.sourceTrack.positions[0] : d.sourcePosition),
    direction, shape,
    rateOverTime: rateTrack(d, duration),
    bursts: d.bursts.filter(b => b.count > 0).map(b => ({ tick: b.tick, count: b.count, ...(b.position ? { positionCm: relCm(b.position) } : {}) })),
    lifetimeSecMin: life[0], lifetimeSecMax: life[1],
    speedCmSMin: speed[0], speedCmSMax: speed[1],
    acceleration, drag: r3(drag),
    ...(noise ? { noise } : {}), ...(attract ? { attract } : {}), ...(vortex ? { vortex } : {}), ...(groundCollision ? { groundCollision } : {}),
    ...(flow ? { flow: { seconds: r3(flow.seconds), keys: flow.keys.map(([t, p]): [number, Vec3] => [Math.round(t * 1e4) / 1e4, toUe(p).map(r3) as Vec3]) } } : {}),
    ...(Object.keys(forceGain).length ? { forceGain } : {}),
    ...(layer.groundFade ? { groundFadeCm: r3(layer.groundFade * CM_PER_METER) } : {}), ...(layer.depthTest === false ? { depthTest: false as const } : {}),
    ...(layer.spinOverLife && spin ? { spinOverLife: layer.spinOverLife.keys.map(k => ({ t: r3(k.x), v: r3(k.y) })) } : {}),
    sizeCmMin: r3(mid - env), sizeCmMax: r3(mid + env),
    sizeOverLife, colorOverLife, opacityOverLife,
    spinDegMin: spin ? r3(deg(spin.rotation.min)) : 0, spinDegMax: spin ? r3(deg(spin.rotation.max)) : 0,
    angularVelocityDegSMin: spin ? r3(deg(spin.angularVelocity.min)) : 0, angularVelocityDegSMax: spin ? r3(deg(spin.angularVelocity.max)) : 0,
    alignment: velocityAligned ? 'velocity' : layer.alignment === 'worldAxis' ? 'worldUpCameraFacing' : 'camera',
    // The editor's worldAxis quad LIES in the plane facing this axis (ground rings); 'worldUpCameraFacing' alone made
    // Unity/Godot stand it upright facing the camera (feature grid 2026-10-29).
    ...(!velocityAligned && layer.alignment === 'worldAxis' ? { facingAxis: toUeDir(layer.worldAxis).map(r3) as Vec3 } : {}),
    stretchRatio: r3(stretchRatio),
    ...(stretchRatio > 1 && layer.pivot !== 0.5 ? { pivot: r3(layer.pivot) } : {}),
    blend: layer.blend === 'additive' ? 'additive' : 'translucent',
    ...(layer.emission ? { emission: r3(layer.emission) } : {}),
    // Procedural sprites (no texture: the editor draws a soft round disc) ship soft-disc.png, that disc as a texture
    // (tools/make-soft-disc.py). The soft-glow dot cell shipped before drew them small and ~5x dimmer (feature grid 2026-10-29).
    ...(layer.sprite ? (() => {
      const fb = flipbookOf(layer, (life[0] + life[1]) / 2, grey?.file), cell = singleParticleVariant(d, fb.flipbook);
      return cell === undefined ? fb : { ...fb, flipbook: { ...fb.flipbook!, variantFrame: cell } };
    })() : { textureFile: 'soft-disc.png' }),
    loop: false,
    ...(sourceTrack ? { sourceTrack } : {}),
    ...(sourceTrack && d.emission?.followMotion ? { followMotion: d.emission.followMotion } : moving('axisTrack', d.emission?.axes, unitUe)),
    attachToSource: d.attachToSource === true,
  };
}

function lightFrom(l: PointLightLayer, origin: readonly number[], duration: number): UeLight {
  const relCm = (p: readonly number[]): Vec3 => toUe([p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]);
  // Niagara Light renderer intensity is roughly candela: the preview's own units (unlike Roblox's 0..5 Brightness squeeze).
  const { color, gain } = layerTint(l, l.pathTrack ?? 0, l);
  const intensity = lightTrack(l, compileLifeCurve(l.intensityOverWindow), duration, v => Math.round(v * 100) / 100, gain);
  const rgb = [1, 3, 5].map(i => parseInt(color.srgb.slice(i, i + 2), 16) / 255) as [number, number, number];
  return {
    name: safeName(l.nodeId), color: rgb, radiusCm: r3(l.range * CM_PER_METER), positionCm: relCm(l.position), intensity,
    ...(l.track ? { sourceTrack: l.track.positions.map((p, i) => [l.track!.startTick + i, relCm(p)] as [number, Vec3]) } : {}),
  };
}

function ribbonsFrom(doc: EffectDocumentV2, origin: readonly number[], report: UeReportItem[]): UeRibbon[] {
  const layers = new Map<string, UeRibbon & { last: string }>();
  for (let tick = 0; tick < doc.durationTicks; tick++) {
    const r = compilePathPreview(doc, tick, { audioHandled: true });
    if (!r.ok) { report.push({ level: 'dropped', item: 'paths', message: `Paths failed to compile at tick ${tick}: ${r.errors[0]?.message}` }); break; }
    for (const l of r.value.layers) {
      let b = layers.get(l.nodeId);
      if (!b) { b = ribbonLayer(l, report); layers.set(l.nodeId, b); }
      const wCurve = compileLifeCurve(l.widthOverPath);
      const toPoints = (path: (typeof l.paths)[number]): Vec3Width[] => path.points.map((q, i, arr) => {
        const u = arr.length > 1 ? i / (arr.length - 1) : 0;
        const p = toUe([q[0] - origin[0], q[1] - origin[1], q[2] - origin[2]]);
        return [r3(p[0]), r3(p[1]), r3(p[2]), r3(l.width * path.widthScale * sampleLifeCurve(wCurve, u) * CM_PER_METER)];
      });
      const live = l.active ? l.paths.filter(p => p.points.length >= 2) : [];
      const points: Vec3Width[] = live.length ? toPoints(live[0]) : [];
      const layerAlpha = Math.min(1, l.opacity * l.color.alpha);
      const paths = live.map(p => ({ points: toPoints(p), alpha: r3(Math.min(1, layerAlpha * p.opacityScale)), ...ownCell(l.sprite, String(p.id)) }));
      const key = JSON.stringify(paths);
      if (key === b.last) continue;
      b.last = key;
      b.frames.push({ tick, points, paths });
    }
  }
  const out = [...layers.values()].map(({ last: _l, ...b }) => b);
  // A frame holds until the next one; the last visible frame holds to the end of the effect, said with a closing empty
  // frame. Without it the Unreal importer gave a lone frame one tick of life: every ribbon without a Schedule window
  // (a static beam) vanished there (feature grid ribbon rows, 2026-10-29).
  for (const b of out) { const last = b.frames.at(-1); if (last && last.points.length && last.tick < doc.durationTicks) b.frames.push({ tick: doc.durationTicks, points: [], paths: [] }); }
  if (out.some(b => b.frames.length > 400)) report.push({ level: 'info', item: 'ribbons', only: 'unreal', message: 'A ribbon layer has a large number of geometry frames; Niagara has no hard limit but consider a NiagaraDataChannel driver instead of per-frame CPU data for production.' });
  return out;
}

/** The picture of a strip (beam or trail) as export fields; `tinted` turns the strip's colour into the one drawn over it. */
function stripPicture(l: StripPicture & Pick<ParticleTrailLayer, 'nodeId' | 'grade' | 'hueShift'>, report: UeReportItem[]): { tinted: (color: ColorValue) => ColorValue; picture: Pick<UeRibbon, 'textureFile' | 'sheetGrid' | 'cell' | 'scroll'> } {
  const grey = l.sprite ? greyTextured(l.sprite.sheet, l.grade, l.hueShift ?? 0) : undefined, scroll = l.uvAnim?.scroll;
  if (grey) report.push(greyNote(l.nodeId, l.sprite!.sheet.file, grey.file));
  if (l.uvAnim && l.uvAnim.distort > 0) report.push({ level: 'dropped', item: l.nodeId, message: 'Texture distortion on ribbons is not exported.' });
  return {
    tinted: color => hueRotate(applyGrade(grey ? multiplyColors(color, grey.hue) : color, l.grade), l.hueShift ?? 0),
    picture: l.sprite ? {
      textureFile: grey?.file ?? l.sprite.sheet.file, sheetGrid: [l.sprite.sheet.columns, l.sprite.sheet.rows], cell: l.sprite.variant < 0 ? -1 : l.sprite.variant,
      ...(scroll && (scroll[0] || scroll[1]) ? { scroll: [r3(scroll[0]), r3(scroll[1])] as [number, number] } : {}),
    } : {},
  };
}

/** The cell a strip draws when each picks its own, keyed on its id like the editor (RibbonGeometry strip.z). */
function ownCell(sprite: StripPicture['sprite'], id: string): { cell?: number } {
  const cells = sprite && sprite.variant < 0 ? sprite.sheet.columns * sprite.sheet.rows : 0;
  return cells > 1 ? { cell: Math.floor((fnv1a32Utf8(id) / 4294967296) * cells) } : {};
}

function ribbonLayer(l: PathPreviewLayer, report: UeReportItem[]): UeRibbon & { last: string } {
  const { tinted, picture } = stripPicture(l, report), c = tinted(l.color);
  const rgb = [1, 3, 5].map(i => parseInt(c.srgb.slice(i, i + 2), 16) / 255) as [number, number, number];
  if (l.liquid > 0) report.push({ level: 'approximated', item: l.nodeId, message: 'The liquid look (clear core, lit edges) becomes a plain translucent/additive ribbon material.' });
  if (l.orientation !== 'camera') report.push({ level: 'approximated', item: l.nodeId, message: 'A ribbon with its own twist (parallel transport) always faces the camera.' });
  if (l.depthTest === false) report.push({ level: 'dropped', item: l.nodeId, message: 'Depth test off (drawn over solid objects) is not exported: walls and props hide it.' });
  return {
    name: safeName(l.nodeId), order: drawOrder(l), color: { t: 0, r: r3(rgb[0]), g: r3(rgb[1]), b: r3(rgb[2]), a: r3(Math.min(1, l.opacity * l.color.alpha)) },
    blend: l.blend === 'additive' ? 'additive' : 'translucent',
    endFade: r3(l.endFade),
    ...(l.emission ? { emission: r3(l.emission) } : {}),
    ...picture,
    widthCm: r3(Math.max(0.1, l.uvTileLength * CM_PER_METER)),
    ...(!l.sprite ? { softness: ribbonSoftness(l.blend) } : l.uvMode === 'tile' ? { tileCm: r3(Math.max(0.1, l.uvTileLength * CM_PER_METER)) } : {}),
    ...crossSectionOf(l),
    frames: [], last: '',
  };
}

/** Keyframed opacity: the strongest key (the first one is often 0, and the layer was never drawn). */
function atStrongestOpacity<T extends { opacity: number; animation?: LayerAnimation }>(layer: T): T {
  const keyed = layer.animation?.numbers.find(t => t.path.join('.') === 'opacity');
  return keyed ? { ...layer, opacity: Math.max(...keyed.keys.map(k => k[1])) } : layer;
}

/** Converts a validated document into the shared export format (units: Unreal's). Fails only when the effect itself does not compile.
 *  `file` gives the bytes of imported 3D models; without it they are left out and reported. */
export function unrealEffectFrom(doc: EffectDocumentV2, file: ImportedFile = () => undefined): { ok: true; value: UnrealEffect } | { ok: false; message: string } {
  const plan = compileParticlePreview(doc, { ribbonsHandled: true, audioHandled: true });
  if (!plan.ok) return { ok: false, message: plan.errors.map(e => e.message).join(' ') };
  plan.value.layers = plan.value.layers.map(atStrongestOpacity);
  plan.value.trails = plan.value.trails.map(atStrongestOpacity);
  const src = doc.anchors.find(a => a.id === 'source')?.position ?? [0, 0, 0];
  // The Niagara system's origin is the Source anchor itself (the caster / nozzle): in Unreal you attach the effect
  // there, and emitters that start at Source then need no spawn offset. (Niagara's ShapeLocation Offset /
  // InitializeParticle Position Offset overrides were written by the importer but had no visible effect in UE 5.8
  // captures, so offsets from Source are reported, not relied on.)
  const origin = [src[0], src[1], src[2]];
  const systems = new Map(plan.value.systems.map(s => [s.id, s.descriptor]));
  const meshLayers = plan.value.meshes.filter(m => systems.has(m.systemId)), baked = meshLayers.filter(m => needsBody(m, systems.get(m.systemId)!)), spawned = meshLayers.filter(m => !baked.includes(m)).map(atStrongestOpacity);
  const report: UeReportItem[] = [...lostLooks(plan.value), ...lostMeshLooks(spawned), ...lostMeshLooks(baked, true)];
  const usedBy = new Map<string, string>(), names = new Set<string>();
  const unique = (base: string) => { let n = safeName(base), i = 2; while (names.has(n)) n = `${safeName(base)}_${i++}`; names.add(n); return n; };
  const emitters: UeEmitter[] = [];
  const systemEmitters = new Map<string, UeEmitter[]>();
  for (const layer of plan.value.layers) {
    const d = systems.get(layer.systemId);
    if (!d) continue;
    const shared = usedBy.get(layer.systemId);
    if (shared) report.push({ level: 'approximated', item: layer.nodeId, message: `Shares its particles with ${shared} in the editor; here each emits its own (same timing and look, different random particles).` });
    else usedBy.set(layer.systemId, layer.nodeId);
    const at = (k: number) => (layer.pathTint ? { ...layer, color: settledColor(layer.color, layer.pathTint, k) } : layer);
    if (layer.pathTint) report.push({ level: 'approximated', item: layer.nodeId, message: 'Colour by path / colour over window: each path exports the colour it settles on (the fade from the original colour is not exported).' });
    const parts = engineParts(d);
    report.push(...partsReport(d, parts).map(message => ({ level: 'approximated' as const, item: layer.nodeId, message })));
    const matching = parts.map(p => emitterFrom(at(p.path), p.d, origin, plan.value.durationTicks, unique(layer.nodeId + p.suffix), report));
    emitters.push(...matching);
    if (!systemEmitters.has(layer.systemId)) systemEmitters.set(layer.systemId, matching);
  }
  const trails: UeParticleTrail[] = [];
  for (const layer of plan.value.trails) {
    const d = systems.get(layer.systemId);
    if (!d || layer.sprite || trailBakeReason(layer, d)) continue;
    const parents = systemEmitters.get(layer.systemId);
    engineParts(d).forEach((part, k) => {
      const { color, gain } = layerTint(layer, part.path, layer.window ?? { startTick: 0, endTick: plan.value.durationTicks });
      if (gain) report.push({ level: 'approximated', item: layer.nodeId, only: 'unreal', message: 'The trail keeps its full brightness until it ends (its fade over the effect is not exported).' });
      const c = hueRotate(applyGrade(color, layer.grade), layer.hueShift ?? 0);
      const rgb = [1, 3, 5].map(i => r3(parseInt(c.srgb.slice(i, i + 2), 16) / 255));
      const name = unique(layer.nodeId + part.suffix);
      const parent = parents?.[k];
      // Trail-only sinks still need their own spawn descriptor; this layer never becomes a sprite of its own.
      const neutral = plainLayer({ ...layer, opacity: 1, emission: 0 });
      const emitter = parent ?? emitterFrom(neutral, part.d, origin, plan.value.durationTicks, name, report);
      // The editor smoothsteps width and alpha at the old tail only (fadeHead:false).
      const times = lifeTimes(layer.endFade > 0 ? [0.25, 0.5, 0.75, 1].map(t => t * layer.endFade) : undefined);
      const fade = (t: number) => { const u = layer.endFade > 0 ? Math.min(1, t / layer.endFade) : 1; return u * u * (3 - 2 * u); };
      trails.push({
        name, order: drawOrder(layer), ...(parent ? { parentEmitterName: parent.name } : {}), emitter,
        lifetimeSec: r3(layer.historyTicks / TICKS_PER_SECOND), maxPoints: layer.maxPoints,
        widthCm: r3(layer.width * CM_PER_METER), endFade: layer.endFade,
        widthOverTrail: times.map(t => ({ t, v: r3(fade(t)) })),
        colorOverTrail: [{ t: 0, r: rgb[0], g: rgb[1], b: rgb[2], a: 1 }, { t: 1, r: rgb[0], g: rgb[1], b: rgb[2], a: 1 }],
        opacityOverTrail: times.map(t => ({ t, v: r3(Math.min(1, layer.opacity * c.alpha) * fade(t)) })),
        blend: layer.blend === 'additive' ? 'additive' : 'translucent',
        ...(layer.emission ? { emission: r3(layer.emission) } : {}), ...(gain ? { gain } : {}),
      });
    });
  }
  // Trails left by many particles (sparks): the importer builds Niagara ribbons only for one moving head, so these are
  // baked from the editor's own simulation into ribbon frames (one path per live particle),
  // drawn like beams. Unreal only: Unity and Godot have native per-particle trails (feature grid 2026-10-30).
  const trailRibbons: UeRibbon[] = [], bakedRibbons: UeRibbon[] = [];
  for (const layer of plan.value.trails) {
    const d = systems.get(layer.systemId), shared = d && (trailBakeReason(layer, d) ?? (layer.sprite ? 'a picture' : undefined));
    if (!d || (d.sourceTrack && !shared)) continue;
    const baked = bakeTrailFrames(layer, d, plan.value.durationTicks);
    const { tinted, picture } = stripPicture(layer, report);
    // One colour per ribbon, so paths with colours of their own each need one.
    for (let k = 0; k < (layer.pathTint ? pathCount(d) : 1); k++) {
      const tint = layerTint(layer, k, layer.window ?? { startTick: 0, endTick: plan.value.durationTicks });
      const c = tinted(tint.color), alpha = Math.min(1, layer.opacity * c.alpha);
      const frames: UeRibbon['frames'] = baked.map(f => {
        const paths = f.paths.filter(pt => !layer.pathTint || pt.track === k).map(pt => ({ alpha: r3(pt.alpha * alpha * (tint.gain ? trackValue(tint.gain, f.tick) : 1)), points: pt.points.map((q, i): Vec3Width => { const u = toUe([q[0] - origin[0], q[1] - origin[1], q[2] - origin[2]]); return [r3(u[0]), r3(u[1]), r3(u[2]), r3(pt.widths[i] * CM_PER_METER)]; }), ...ownCell(layer.sprite, pt.id) }));
        return { tick: f.tick, points: paths[0]?.points ?? [], ...(paths.length ? { paths } : {}) };
      });
      const rgb = [1, 3, 5].map(i => r3(parseInt(c.srgb.slice(i, i + 2), 16) / 255));
      (shared ? bakedRibbons : trailRibbons).push({ name: unique(`${layer.nodeId}_baked`), order: drawOrder(layer), color: { t: 0, r: rgb[0], g: rgb[1], b: rgb[2], a: 1 }, blend: layer.blend === 'additive' ? 'additive' : 'translucent',
        ...(layer.emission ? { emission: r3(layer.emission) } : {}), widthCm: r3(layer.width * CM_PER_METER), endFade: 0, ...(layer.sprite ? { ...picture, ...crossSectionOf(layer) } : { softness: layer.blend === 'additive' ? 1 : 0.25 }), maxSlices: frames.length, frames });
    }
    if (shared) report.push({ level: 'approximated', item: layer.nodeId, message: `A trail with ${shared} is baked from the editor into ribbon frames (engines cannot shape a native trail like this).` });
  }
  if (plan.value.trails.length) report.push({ level: 'approximated', item: 'trails', only: 'unreal', message: `${plan.value.trails.length} trail layer(s) exported as particle trails: the importer builds one Niagara ribbon per moving head (sourceTrack); trails left by many particles (spark/shed trails) are baked from the editor simulation into ribbon frames (trailRibbons).` });
  // Plain mesh particles: spawn/motion/size/colour through the sprite path (a neutral layer), plus the mesh and its
  // orientation; every engine spawns them itself from the built-in mesh shipped as OBJ. The others are baked (bodies.ts).
  const meshEmitters: UeMeshEmitter[] = [];
  for (const m of spawned) {
    const d = systems.get(m.systemId)!;
    const neutral = plainLayer(m, { sizeOverLife: m.sizeOverLife, colorOverLife: m.colorOverLife, ...(m.opacityOverLife ? { opacityOverLife: m.opacityOverLife } : {}), ...(m.dissolve ? { dissolve: m.dissolve } : {}) });
    const emitter = emitterFrom(neutral, d, origin, plan.value.durationTicks, unique(m.nodeId), report);
    delete emitter.textureFile; delete emitter.flipbook;
    emitter.order = drawOrder(m);
    if (m.dissolve ? false : !meshIsTransparent(m)) emitter.blend = 'opaque';
    meshEmitters.push({ emitter, mesh: m.mesh, scale: r3(m.scale), scaleY: r3(m.scaleY ?? 1), orientation: m.orientation as UeMeshEmitter['orientation'], tilt: r3(m.tilt ?? 0.2), lit: m.lit,
      ...(m.orientation === 'fixed' ? { direction: toUeDir(m.direction ?? [0, 1, 0]) } : {}) });
  }
  if (meshEmitters.length) report.push({ level: 'approximated', item: 'meshes', only: 'unreal', message: `${meshEmitters.length} mesh-particle layer(s) draw the built-in mesh (Meshes/*.obj); in Unreal with a random size and orientation per particle (size over life is not kept).` });
  const bodies = bodiesFrom(baked, systems, origin, plan.value.durationTicks, unique, file, report);
  const flashes = plan.value.presentation.flashes.map(f => ({ name: f.nodeId, tick: f.tick, durationTicks: f.durationTicks, color: [1, 3, 5].map(i => r3(parseInt(f.color.srgb.slice(i, i + 2), 16) / 255)) as [number, number, number], alpha: r3(f.alpha) }));
  // Unreal: each flash is one huge camera-facing sprite at the Source that the importer draws with a depth-test-off flash
  // material, so it tints the whole view while the Source is in front of the camera (they were dropped; feature grid 2026-10-30).
  const flashEmitters = flashes.map((f, k): UeEmitter => ({
    name: unique(`${f.name}_flash${k ? k + 1 : ''}`), suggestedTemplate: 'SimpleSpriteBurst', position: [0, 0, 0], direction: [0, 0, 1], shape: { kind: 'point' },
    rateOverTime: [], bursts: [{ tick: f.tick, count: 1 }], lifetimeSecMin: r3(Math.max(1, f.durationTicks) / 60), lifetimeSecMax: r3(Math.max(1, f.durationTicks) / 60),
    speedCmSMin: 0, speedCmSMax: 0, acceleration: [0, 0, 0], drag: 0, sizeCmMin: FLASH_SIZE_CM, sizeCmMax: FLASH_SIZE_CM,
    sizeOverLife: [{ t: 0, v: FLASH_SIZE_CM }, { t: 1, v: FLASH_SIZE_CM }], colorOverLife: [{ t: 0, r: f.color[0], g: f.color[1], b: f.color[2], a: 1 }, { t: 1, r: f.color[0], g: f.color[1], b: f.color[2], a: 1 }],
    // The editor fades the tint in sRGB; Unreal blends in linear, where alpha 0.1 of white already reads as 35 % grey.
    opacityOverLife: [0, 0.25, 0.5, 0.75, 1].map(t => ({ t, v: r3(srgbToLinear(f.alpha * (1 - t))) })), spinDegMin: 0, spinDegMax: 0, angularVelocityDegSMin: 0, angularVelocityDegSMax: 0,
    alignment: 'camera', stretchRatio: 1, blend: 'translucent', loop: false,
  }));
  if (flashes.length) report.push({ level: 'approximated', item: 'flashes', only: 'unreal', message: 'Screen flashes become a huge camera-facing sprite drawn over everything (depth test off); it tints the view only while the Source is in front of the camera.' });
  const shake = shakeTracks(plan.value.presentation.impulses, plan.value.durationTicks);
  if (shake.length) report.push({ level: 'dropped', item: 'presentation', code: 'shake', message: 'Camera shake is not exported (trigger a Camera Shake asset on impact if needed).' });
  const lights = plan.value.lights.map(l => {
    if ((l.pathTint || l.colorOverWindow) && !report.some(r => r.item === l.nodeId && r.message === ONE_COLOR)) report.push({ level: 'approximated', item: l.nodeId, message: ONE_COLOR });
    return lightFrom(l, origin, plan.value.durationTicks);
  });
  if (lights.length > 4) report.push({ level: 'info', item: 'lights', only: 'unreal', message: `${lights.length} lights exported as Niagara Light renderers; consider capping simultaneous lit particles for mobile/console budgets.` });
  const ribbons = [...ribbonsFrom(doc, origin, report), ...bakedRibbons];
  // Trails without a sprite own their emitter; its place is the trail's.
  for (const t of trails) if (!t.parentEmitterName) t.emitter.order = t.order;
  const places = rankOrders([...emitters, ...ribbons, ...trailRibbons, ...trails, ...trails.map(t => t.emitter), ...meshEmitters.map(m => m.emitter), ...bodies]);
  for (const f of flashEmitters) f.order = places;
  const importedTextures = nameImportedTextures([...emitters, ...ribbons, ...trails.map(t => t.emitter), ...bodies], doc.assets);
  const textures = [...new Set([...emitters.map(e => e.textureFile), ...ribbons.map(b => b.textureFile), ...bodies.map(b => b.textureFile)].filter((x): x is string => !!x))];
  report.push({ level: 'info', item: 'scale', only: 'unreal', message: `1 m = ${CM_PER_METER} cm. Axis mapping: ue.x=src.x*100, ue.y=src.z*100, ue.z=src.y*100 (our +Y up -> Unreal +Z up). The NiagaraSystem's origin is the Source anchor: place or attach the actor at the caster / nozzle.` });
  return { ok: true, value: {
    name: safeName(doc.name || 'Effect'), durationTicks: plan.value.durationTicks, ticksPerSecond: 60,
    emitters, ribbons, ...(trails.length ? { trails } : {}), ...(meshEmitters.length ? { meshEmitters } : {}), ...(bodies.length ? { bodies } : {}), ...(flashes.length ? { flashes, flashEmitters } : {}), ...(trailRibbons.length ? { trailRibbons } : {}), ...(shake.length ? { shake } : {}), lights, textures, ...(Object.keys(importedTextures).length ? { importedTextures } : {}), report, sourceHeightCm: r3(origin[1] * CM_PER_METER),
  } };
}
