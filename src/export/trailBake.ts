// Trails baked from the editor's own simulation for engine exports: the same TrailHistory (smoothing), spiral and width
// shape as PreviewViewport#updateTrails, sampled into polylines with a width per point. Engines draw
// them as ribbon / beam frames, so trails the engines cannot build natively (many particles, a spiral, a width over the
// trail) look like the editor everywhere (feature grid 2026-10-30). Pure data: no DOM or Three.
import type { ParticleTrailLayer } from '../graph/toParticles.ts';
import type { Vec3 } from '../model/types.ts';
import { ParticleSimulation, PARTICLE_DT, type ParticleEmitterDescriptor } from '../runtime/particles.ts';
import { evaluateCurve } from '../runtime/curves.ts';
import { TrailHistory } from '../render/particleTrails.ts';
import { spiralPoints } from '../render/trailSpiral.ts';

/** One baked path: points tail -> head in editor metres, `width` (m) per point, and its opacity at that tick. */
export type BakedTrailPath = { /** Picks the trail's cell of a picture sheet. */ id: string; points: Vec3[]; widths: number[]; alpha: number; /** Path index of the follower it rides. */ track: number };
export type BakedTrailFrame = { tick: number; paths: BakedTrailPath[] };

/** What engines cannot do to a trail of their own, so it needs the bake to look right; undefined = nothing. */
export const trailBakeReason = (layer: ParticleTrailLayer, d: ParticleEmitterDescriptor): string | undefined =>
  layer.spiral ? 'a spiral' : layer.widthOverTrail?.keys.some(k => k.y !== 1) ? 'a width over the trail'
    : d.attachToSource && d.sourceTrack && (d.sourceTrack.restarts || d.bursts.length > 1) ? 'a flight that starts over' : undefined;

/**
 * Frames plus an empty closing frame at `duration`: every tick for the trail of a flying head, which would show a gap
 * behind it otherwise, every 2 ticks for the many trails of a swarm. Width per point = layer width x width over trail
 * (0 tail .. 1 head) x the tail end fade (smoothstep over `endFade`, the head stays full: fadeHead false in the editor).
 */
export function bakeTrailFrames(layer: ParticleTrailLayer, d: ParticleEmitterDescriptor, duration: number, step = d.attachToSource ? 1 : 2): BakedTrailFrame[] {
  const created = ParticleSimulation.create(d);
  if (!created.ok) return [];
  const sim = created.value, history = new TrailHistory(layer.historyTicks, layer.maxPoints, layer.systemId === layer.nodeId, d.attachToSource ? d.sourceTrack?.restarts : undefined);
  const fade = (u: number) => { const f = layer.endFade > 0 ? Math.min(1, u / layer.endFade) : 1; return f * f * (3 - 2 * f); };
  const shape = (u: number) => (layer.widthOverTrail ? evaluateCurve(layer.widthOverTrail, u) : 1);
  const frames: BakedTrailFrame[] = [];
  const end = Math.min(duration, d.durationTicks);
  while (sim.tick < end) {
    const tick = sim.tick;
    history.push(tick, sim.snapshot().particles);
    if (tick % step === 0) {
      const paths = history.paths(tick).map(p => {
        const points = layer.spiral ? spiralPoints(p.points, layer.spiral, tick * PARTICLE_DT) : p.points;
        const n = points.length;
        return { id: p.id, points, widths: points.map((_, i) => { const u = n > 1 ? i / (n - 1) : 1; return layer.width * shape(u) * fade(u); }), alpha: p.opacityScale, track: p.track };
      }).filter(p => p.points.length >= 2);
      frames.push({ tick, paths });
    }
    if (!sim.step().ok) break;
  }
  frames.push({ tick: duration, paths: [] });
  return frames;
}
