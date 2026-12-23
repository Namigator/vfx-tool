// Particle trails -> Roblox: a native Trail behind one moving head, baked Beam frames, or stretched particles.
import { TICKS_PER_SECOND } from '../../model/types.ts';
import type { ParticlePreviewPlan } from '../../graph/toParticles.ts';
import type { ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { applyGrade, hueRotate } from '../../graph/recolor.ts';
import { layerTint } from '../../graph/pathColor.ts';
import { trackValue } from '../../graph/keyframes.ts';
import { ONE_COLOR } from '../report.ts';
import { drawOrder } from '../drawOrder.ts';
import { alongPath } from '../alongPath.ts';
import { plainLayer } from '../plainLayer.ts';
import { bakeTrailFrames, trailNeedsBake } from '../trailBake.ts';
import type { RbxBeamLayer, RbxEmitter, RbxReportItem, RbxTrail, Vec3 } from './types.ts';
import { hex, r2, r3, S, VELOCITY_PARALLEL_ROTATION } from './convert.ts';
import { emitterFrom, stretchToSquash } from './emitters.ts';
import { softBeamKey } from './beams.ts';

/** Most points per baked trail path in Roblox (spiral trails need about this many for three smooth turns). */
const ROBLOX_TRAIL_POINTS = 24;

/** The player steps from key to key: one key per tick on which the value changes. */
function everyTick(keys: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (let t = keys[0][0]; t <= keys[keys.length - 1][0]; t++) { const v = Math.round(trackValue(keys, t) * 100) / 100; if (v !== out.at(-1)?.[1]) out.push([t, v]); }
  return out;
}

/** `streaks`: emitters for particles that only their trails draw; emitters in `emittersBySystem` may be stretched in place. */
export function trailsFrom(plan: ParticlePreviewPlan, systems: Map<string, ParticleEmitterDescriptor>, emittersBySystem: Map<string, RbxEmitter[]>, origin: Vec3,
  unique: (base: string) => string, report: RbxReportItem[]): { trails: RbxTrail[]; bakedBeams: RbxBeamLayer[]; streaks: RbxEmitter[] } {
  // Trails: one particle riding a moving source → a native Roblox Trail; trails behind many particles → stretched
  // velocity-aligned particles on that system's emitter (Roblox cannot trail every particle).
  const trails: RbxTrail[] = [], bakedBeams: RbxBeamLayer[] = [], streaks: RbxEmitter[] = [];
  for (const t of plan.trails) {
    const d = systems.get(t.systemId);
    if (!d) continue;
    // A spiral or a width over the trail: a Roblox Trail cannot shape either, so the editor's trail is baked into beam
    // frames (src/export/trailBake.ts), as for the other engines (feature grid motion-trail-spiral / -width, 2026-10-30).
    if (trailNeedsBake(t)) {
      const tint = layerTint(t, 0, t.window ?? [0, plan.durationTicks]), c = hueRotate(applyGrade(tint.color, t.grade), t.hueShift ?? 0), rel = (p: readonly number[]) => [(p[0] - origin[0]) * S, (p[1] - origin[1]) * S, (p[2] - origin[2]) * S];
      const frames: RbxBeamLayer['frames'] = bakeTrailFrames(t, d, plan.durationTicks).map(f => ({
        // At most ROBLOX_TRAIL_POINTS per path: each segment is its own Beam, and an additive trail of many short
        // overlapping segments drew hatched (motion-trail-width, 2026-10-30).
        tick: f.tick, paths: f.paths.map(p => {
          const n = p.points.length, keep = n <= ROBLOX_TRAIL_POINTS ? p.points.map((_, i) => i) : Array.from({ length: ROBLOX_TRAIL_POINTS }, (_, k) => Math.round(k * (n - 1) / (ROBLOX_TRAIL_POINTS - 1)));
          return { alpha: r3(p.alpha * (tint.gain ? trackValue(tint.gain, f.tick) : 1)), points: keep.map(i => { const v = rel(p.points[i]); return [r2(v[0]), r2(v[1]), r2(v[2]), r3(p.widths[i] * S)] as [number, number, number, number]; }) };
        }),
      }));
      bakedBeams.push({
        name: unique(t.nodeId), color: hex(c).map(r3) as [number, number, number], transparency: r3(1 - Math.min(1, t.opacity * t.color.alpha)),
        lightEmission: t.blend === 'additive' ? 1 : 0, brightness: r3(1 + t.emission), ...softBeamKey(t.blend),
        textureMode: 'Stretch', textureLength: 1, textureSpeed: 0, zOffset: 0, order: drawOrder(t), frames,
        maxSegments: Math.max(0, ...frames.map(f => (f.paths ?? []).reduce((n, p) => n + p.points.length - 1, 0))),
      });
      report.push({ level: 'approximated', item: t.nodeId, message: `A trail with ${t.spiral ? 'a spiral' : 'a width over the trail'} is baked from the editor into Beam frames (a Roblox Trail cannot shape it).` });
      continue;
    }
    const births = d.bursts.reduce((n, b) => n + b.count, 0);
    if (d.attachToSource && d.sourceTrack && !d.rate && births <= 2) {
      if (t.pathTint || t.colorOverWindow) report.push({ level: 'approximated', item: t.nodeId, message: ONE_COLOR });
      for (const [ti, track] of [d.sourceTrack, ...(d.extraSourceTracks ?? [])].entries()) {
        const start = Math.min(...d.bursts.map(b => b.tick));
        const rel = (p: readonly number[]): Vec3 => [r3((p[0] - origin[0]) * S), r3((p[1] - origin[1]) * S), r3((p[2] - origin[2]) * S)];
        const path: [number, Vec3][] = [];
        let prev = '';
        track.positions.forEach((p, i) => { const q = rel(p), k = q.join(); if (k !== prev) { path.push([track.startTick + i, q]); prev = k; } });
        const tint = layerTint(t, ti, t.window ?? [0, plan.durationTicks]), c = hueRotate(applyGrade(tint.color, t.grade), t.hueShift ?? 0), base = r3(1 - Math.min(1, t.opacity * t.color.alpha));
        const fade = Math.min(0.95, Math.max(0.05, t.endFade));
        trails.push({
          name: unique(t.nodeId), position: path[0]?.[1] ?? rel(d.sourcePosition), path,
          window: [start, Math.min(plan.durationTicks, start + d.lifetimeTicks.max)],
          lifetime: r3(t.historyTicks / TICKS_PER_SECOND), width: r3(t.width * S), color: hex(c).map(r3) as [number, number, number],
          transparency: [{ t: 0, v: base, e: 0 }, { t: r3(1 - fade), v: base, e: 0 }, { t: 1, v: 1, e: 0 }],
          widthScale: [{ t: 0, v: 1, e: 0 }, { t: 1, v: 0.3, e: 0 }],
          lightEmission: t.blend === 'additive' ? 1 : 0, brightness: r3(1 + t.emission), ...(tint.gain ? { gain: everyTick(tint.gain) } : {}),
          // The editor's trail ribbon has the untextured soft edge; without a texture a Trail is a hard solid band.
          ...softBeamKey(t.blend),
        });
      }
      continue;
    }
    let ems = emittersBySystem.get(t.systemId) ?? [];
    if (!ems.length) {
      // Particles drawn only by their trails: the streaks themselves, in the trail's look.
      const look = plainLayer(t, { grade: t.grade, hueShift: t.hueShift });
      ems = (alongPath(d) ?? [d]).map(p => { const { plainColor: _, ...e } = emitterFrom(look, { ...p, size: { ...p.size, min: t.width, max: t.width } }, origin, plan.durationTicks, unique(t.nodeId), report); return { ...e, order: drawOrder(t), ...softBeamKey(t.blend) }; });
      streaks.push(...ems);
    }
    for (const em of ems) {
      const speed = (em.speed[0] + em.speed[1]) / 2, size = Math.max(0.01, em.size[0]?.v ?? 0.1);
      const { squash: s, sizeScale } = stretchToSquash(Math.max(Math.SQRT2, 1 + (speed * t.historyTicks) / TICKS_PER_SECOND / size));
      em.size = em.size.map(k => ({ ...k, v: r3(k.v * sizeScale), e: r3(k.e * sizeScale) }));
      em.orientation = 'VelocityParallel';
      em.rotation = [VELOCITY_PARALLEL_ROTATION, VELOCITY_PARALLEL_ROTATION];
      em.rotSpeed = [0, 0];
      em.squash = [{ t: 0, v: s, e: 0 }, { t: 1, v: s, e: 0 }];
    }
    report.push({ level: 'approximated', item: t.nodeId, message: 'Trails behind many particles become stretched, velocity-aligned particles (Roblox cannot trail every particle).' });
  }
  return { trails, bakedBeams, streaks };
}
