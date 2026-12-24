// What one particle system becomes in an engine: one emitter per path it rides, per spot along the path it is born on,
// and per path that carries its particles (engines cannot share one emitter between them).
//   engineParts(d)            the emitters, first one first; `path` = the follower path it belongs to (its colour)
//   partsReport(d, parts)     what to tell the user about the split
import type { ParticleEmitterDescriptor } from '../runtime/particles.ts';
import type { PathFlow } from '../runtime/pathFlow.ts';
import { alongPath, shareOf } from './alongPath.ts';
import { onTrack, pathCount } from './onTrack.ts';

export type EnginePart = { d: ParticleEmitterDescriptor; path: number; /** Added to the layer's name. */ suffix: string };

export function engineParts(d: ParticleEmitterDescriptor): EnginePart[] {
  const along = alongPath(d);
  const parts = along ? along.map((p, k) => ({ d: p, path: 0, suffix: k ? `_along${k + 1}` : '' }))
    : Array.from({ length: pathCount(d) }, (_, k) => ({ d: onTrack(d, k), path: k, suffix: k ? `_path${k + 1}` : '' }));
  return parts.flatMap(p => perFlowPath(p.d).map((own, k) => ({ ...p, d: own, suffix: p.suffix + (k ? `_flow${k + 1}` : '') })));
}

function perFlowPath(d: ParticleEmitterDescriptor): ParticleEmitterDescriptor[] {
  const n = Math.max(1, ...d.operators.map(o => (o.kind === 'flow' ? o.paths.length : 1)));
  if (n === 1) return [d];
  return Array.from({ length: n }, (_, k) => ({ ...shareOf(d, k, n), operators: d.operators.map(o => (o.kind === 'flow' ? { ...o, paths: [o.paths[k % o.paths.length]] } : o)) }));
}

export function partsReport(d: ParticleEmitterDescriptor, parts: EnginePart[]): string[] {
  const flows = (d.operators.find((o): o is PathFlow => o.kind === 'flow' && o.paths.length > 1)?.paths.length ?? 1);
  const spots = d.emission?.shape === 'path' ? parts.length / flows : 1;
  return [...(spots > 1 ? [`Emission along a path becomes ${spots} small emitters spaced along it.`] : []),
    ...(flows > 1 && !d.extraSourceTracks ? [`Particles carried along ${flows} paths become one emitter per path, sharing the particles out.`] : [])];
}
