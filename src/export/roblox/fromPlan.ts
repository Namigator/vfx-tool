// Roblox exporter, step 1: our compiled effect → RobloxEffect (types.ts). Reads the same plans the preview draws
// (compileParticlePreview + compilePathPreview per tick), so an export matches what the editor shows as closely as
// Roblox's native ParticleEmitter / Beam / PointLight allow. Every approximation or loss goes into `report`.
import type { EffectDocumentV2 } from '../../model/types.ts';
import { compileParticlePreview, type PointLightLayer } from '../../graph/toParticles.ts';
import { compileLifeCurve } from '../../render/billboardLife.ts';
import { lightTrack } from '../../graph/lightIntensity.ts';
import { shakeTracks } from '../../graph/cameraShake.ts';
import { lostLooks } from '../lostLooks.ts';
import { ONE_COLOR, sharedReport } from '../report.ts';
import { bakeMeshes } from './meshBake.ts';
import { layerTint, settledColor } from '../../graph/pathColor.ts';
import { alongPath } from '../alongPath.ts';
import { rankOrders } from '../drawOrder.ts';
import type { RbxColorKey, RbxEmitter, RbxLight, RbxMeshLayer, RbxReportItem, RbxStepTrack, RobloxEffect, Vec3 } from './types.ts';
import { hex, r3, S, safeName } from './convert.ts';
import { emitterFrom, glowOf, HALO_ALPHA_MAX, HALO_ALPHA_PER_EMISSION, HALO_MIN_EMISSION, HALO_SIZE, HOT_CENTRE_SIZE } from './emitters.ts';
import { beamsFrom } from './beams.ts';
import { trailsFrom } from './trails.ts';

/**
 * Debris: a burst of at least this many lit rock pieces (one piece is a prop, like the flamethrower barrel) whose median
 * piece is at most this big in studs (Meteor rocks 0.44, chips 0.14; earth-upheaval stones ~1 keep their shading).
 */
const DEBRIS_MIN_PIECES = 4, DEBRIS_MAX_STUDS = 0.75;

/** Studs between two layers of the draw order: enough for Roblox to sort them, too little to show through a wall. */
const Z_OFFSET_STEP = 0.02, Z_OFFSET_MAX = 0.5;

/**
 * Lit rock debris shows form in the editor because its preview has a studio key light (PreviewViewport); a Roblox place
 * has only its own lighting, so Meteor's rocks read as a black clump in a dark place (2026-10-17). A fill PointLight
 * barely lit them and pooled light on the floor; Neon draws each rock at its own colour in any lighting, as an evenly
 * lit rock in the editor (no shading).
 */
function unlitDebris(m: RbxMeshLayer): boolean {
  if (!m.castShadow || m.material !== 'Slate' || m.pieces.length < DEBRIS_MIN_PIECES) return false;
  const sizes = m.pieces.flatMap(p => p.frames.map(f => Math.max(...f.size))).sort((a, b) => a - b);
  if (sizes[sizes.length >> 1] > DEBRIS_MAX_STUDS) return false;
  // A Neon MeshPart drew nothing in Studio (feature grid mesh-particles, 2026-10-30): mesh rocks stay lit, SmoothPlastic.
  if (m.shape === 'Mesh') { m.material = 'SmoothPlastic'; return false; }
  m.material = 'Neon';
  m.castShadow = false;
  return true;
}

/** Preview intensity -> Roblox PointLight Brightness. 0.15 lit the whole grid floor (feature grid light row and the Arcane
 *  side-by-side both found the floor pools too strong, 2026-10-29). */
export const ROBLOX_LIGHT_SCALE = 0.1;
/** Roblox light falls off almost linearly to its range; the editor's (inverse square) pool is about half as wide. */
export const ROBLOX_LIGHT_RANGE = 0.5;

function lightFrom(l: PointLightLayer, origin: Vec3, duration: number, report: RbxReportItem[]): RbxLight {
  const rel = (p: readonly number[]): Vec3 => [r3((p[0] - origin[0]) * S), r3((p[1] - origin[1]) * S), r3((p[2] - origin[2]) * S)];
  // Preview intensity (candela-like, ~20 typical) -> Roblox Brightness (~0..5).
  const tint = layerTint(l, l.pathTrack ?? 0, [l.startTick, l.endTick]);
  if ((l.pathTint || l.colorOverWindow) && !report.some(r => r.item === l.nodeId && r.message === ONE_COLOR)) report.push({ level: 'approximated', item: l.nodeId, message: ONE_COLOR });
  const brightness: RbxStepTrack = lightTrack(l, compileLifeCurve(l.intensityOverWindow), duration, v => Math.round(v * ROBLOX_LIGHT_SCALE * 20) / 20, tint.gain);
  const range = l.range * S * ROBLOX_LIGHT_RANGE;
  if (range > 60) report.push({ level: 'approximated', item: l.nodeId, message: `Light range ${r3(range)} studs is capped at Roblox's 60.` });
  return {
    name: safeName(l.nodeId), color: hex(tint.color).map(r3) as [number, number, number], range: r3(Math.min(60, range)), position: rel(l.position), brightness,
    ...(l.track ? { path: l.track.positions.map((p, i) => [l.track!.startTick + i, rel(p)] as [number, Vec3]) } : {}),
  };
}

/** Converts a validated document into the Roblox IR. Fails only when the effect itself does not compile. */
export function robloxEffectFrom(doc: EffectDocumentV2): { ok: true; value: RobloxEffect } | { ok: false; message: string } {
  const plan = compileParticlePreview(doc, { ribbonsHandled: true, audioHandled: true });
  if (!plan.ok) return { ok: false, message: plan.errors.map(e => e.message).join(' ') };
  const report: RbxReportItem[] = sharedReport(lostLooks(plan.value, { sprites: ['opacity', 'emission', 'hueShift', 'color', 'colorOverLife', 'grade'] }), []);
  const src = doc.anchors.find(a => a.id === 'source')?.position ?? [0, 0, 0];
  const origin: Vec3 = [src[0], 0, src[2]]; // Source anchor over the floor: Roblox origin = where the effect stands.
  const systems = new Map(plan.value.systems.map(s => [s.id, s.descriptor]));
  const usedBy = new Map<string, string>(), names = new Set<string>();
  const unique = (base: string) => { let n = safeName(base), i = 2; while (names.has(n)) n = `${safeName(base)}_${i++}`; names.add(n); return n; };
  const emitters: RbxEmitter[] = [];
  const emittersBySystem = new Map<string, RbxEmitter[]>();
  for (const layer of plan.value.layers) {
    const d = systems.get(layer.systemId);
    if (!d) continue;
    const shared = usedBy.get(layer.systemId);
    if (shared) report.push({ level: 'approximated', item: layer.nodeId, message: `Shares its particles with ${shared} in the editor; in Roblox it emits its own (same timing and look, different random particles).` });
    else usedBy.set(layer.systemId, layer.nodeId);
    const at = (k: number) => (layer.pathTint ? { ...layer, color: settledColor(layer.color, layer.pathTint, k) } : layer);
    if (layer.pathTint) report.push({ level: 'approximated', item: layer.nodeId, message: 'Colour by path / colour over window: each path exports the colour it settles on (the fade from the original colour is not exported).' });
    // Path emission: emitters spaced along the path (src/export/alongPath.ts); it was one point at the path start.
    const split = alongPath(d);
    if (split) report.push({ level: 'approximated', item: layer.nodeId, message: `Emission along a path becomes ${split.length} small emitters spaced along it.` });
    const own = split ? split.map((p, k) => emitterFrom(at(0), p, origin, plan.value.durationTicks, unique(k ? `${layer.nodeId}_along${k + 1}` : layer.nodeId), report))
      : [emitterFrom(at(0), d, origin, plan.value.durationTicks, unique(layer.nodeId), report)];
    // A PathFollower over several paths: one source per path, each emitting the full amount (as in the editor).
    (d.extraSourceTracks ?? []).forEach((track, k) => own.push(emitterFrom(at(k + 1), { ...d, sourceTrack: track, extraSourceTracks: undefined }, origin, plan.value.durationTicks, unique(`${layer.nodeId}_path${k + 2}`), report)));
    for (const e of own) {
      const { plainColor, ...main } = e as RbxEmitter & { plainColor?: RbxColorKey[] };
      if (layer.blend === 'additive' && layer.emission >= HALO_MIN_EMISSION && main.orientation === 'FacingCamera' && plainColor) {
        // A bright camera-facing core: orange body, a small white-hot centre, a big soft halo (the editor's tone curve
        // + bloom in three layers). Whitening the whole sprite instead drew a flat pale disc (seen in Studio).
        const glows = [glowOf(main, main.color, 'hot', HOT_CENTRE_SIZE, 1), glowOf(main, plainColor, 'halo', HALO_SIZE, Math.min(HALO_ALPHA_MAX, HALO_ALPHA_PER_EMISSION * layer.emission))];
        emitters.push({ ...main, color: plainColor }, ...glows.filter((g): g is RbxEmitter => !!g));
      } else emitters.push(main);
      if (layer.blend === 'additive' && layer.emission >= HALO_MIN_EMISSION && main.orientation === 'FacingCamera' && plainColor) {
        if (!report.some(r => r.item === layer.nodeId && r.message.startsWith('Glow halo'))) report.push({ level: 'approximated', item: layer.nodeId, message: 'Glow halo: the editor blooms this bright layer; Roblox gets a soft-glow companion emitter instead.' });
      }
    }
    if (!emittersBySystem.has(layer.systemId)) emittersBySystem.set(layer.systemId, own);
  }
  const { trails, bakedBeams, streaks } = trailsFrom(plan.value, systems, emittersBySystem, origin, unique, report);
  emitters.push(...streaks);
  const meshes = bakeMeshes(plan.value.meshes, systems, origin, plan.value.durationTicks, unique, report);
  // Screen flashes: a full-screen ScreenGui frame the player fades on the client (they were dropped; feature grid 2026-10-30).
  const flashes = plan.value.presentation.flashes.map(f => [f.tick, f.durationTicks, ...[1, 3, 5].map(i => r3(parseInt(f.color.srgb.slice(i, i + 2), 16) / 255)), r3(f.alpha)] as [number, number, number, number, number, number]);
  if (flashes.length) report.push({ level: 'approximated', item: 'presentation', message: 'Screen flashes become a full-screen ScreenGui frame on the client (server-side players draw none).' });
  const shake = shakeTracks(plan.value.presentation.impulses, plan.value.durationTicks).map(t => ({ tick: t.tick, frames: t.frames.map(([x, y, z, roll]) => [r3(x * S), r3(y * S), r3(z * S), r3(roll)] as [number, number, number, number]) }));
  if (shake.length) report.push({ level: 'info', item: 'presentation', message: 'The effect shakes the player\'s camera (client only, fading out with distance); options.cameraShake scales it, 0 turns it off.' });
  const lights = plan.value.lights.map(l => lightFrom(l, origin, plan.value.durationTicks, report));
  for (const m of meshes) if (unlitDebris(m)) report.push({ level: 'approximated', item: m.name, message: 'Lit rock debris is Neon at its own colour (no shading): the editor lights it with a studio key light, and in a dark Roblox place it rendered black.' });
  const beams = [...beamsFrom(doc, origin, report), ...bakedBeams];
  rankOrders([...emitters, ...beams]);
  for (const l of [...emitters, ...beams]) { l.zOffset = r3(Math.min(Z_OFFSET_MAX, (l.order ?? 0) * Z_OFFSET_STEP)); delete l.order; }
  report.push({ level: 'info', item: 'scale', message: `1 m = ${r3(S)} studs; the effect origin (model pivot) is the floor point under the Source anchor, so the effect starts ${r3(src[1] * S)} studs above it. Without source/target options it plays exactly as authored; with them it re-aims (see targeting).` });
  const textures = [...new Set([...emitters.flatMap(e => [e.textureKey, e.recolorTexture?.key]), ...beams.map(b => b.textureKey), ...trails.map(t => t.textureKey)].filter((x): x is string => !!x))];
  const rel = (p: readonly number[]): Vec3 => [r3((p[0] - origin[0]) * S), r3((p[1] - origin[1]) * S), r3((p[2] - origin[2]) * S)];
  const tgt = doc.anchors.find(a => a.id === 'target')?.position ?? src;
  const flight = [...plan.value.followers].sort((a, b) => b.travelTicks - a.travelTicks)[0];
  report.push({ level: 'info', item: 'targeting', message: 'Aim it in Roblox with EffectPlayer.play(model, nil, { source = casterPosition, target = hitPosition, speed = studsPerSecond }): the effect stretches from the caster to the target and the flight is retimed to that speed.' });
  return { ok: true, value: {
    name: safeName(doc.name || 'Effect'), durationTicks: plan.value.durationTicks, studsPerMeter: r3(S), emitters, beams, lights,
    anchors: { source: rel(src), target: rel(tgt) },
    ...(flight ? { travel: { startTick: flight.startTick, travelTicks: flight.travelTicks } } : {}),
    trails, meshes, ...(flashes.length ? { flashes } : {}), ...(shake.length ? { shake } : {}),
    textures, report,
  } };
}
