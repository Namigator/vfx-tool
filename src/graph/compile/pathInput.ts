// The paths wired into a particle node (an Emitter's shape, a PathFlow), in world space at one tick.
import type { Vec3 } from '../../model/types.ts';
import { compilePathPreview } from '../toPaths.ts';
import type { ParticleContext } from './particleContext.ts';

/** Empty when nothing usable is connected; a path that fails to compile or draws nothing at `tick` is reported. */
export function pathsInto(c: ParticleContext, id: string, label: string, tick: number): Vec3[][] {
  const inputs = c.into(id, 'paths');
  if (inputs.length !== 1 || inputs[0].source.kind !== 'node') return [];
  const r = compilePathPreview(c.input, tick, { audioHandled: true, probe: { nodeId: inputs[0].source.nodeId, port: inputs[0].source.port } });
  if (!r.ok) { c.errors.push(...r.errors.map(e => ({ ...e, nodeId: e.nodeId ?? id }))); return []; }
  const paths = (r.value.probe ?? []).map(p => p.points.map(q => [q[0], q[1], q[2]] as Vec3)).filter(p => p.length >= 2);
  if (!paths.length) c.report('MISSING_REFERENCE', `${label} "${id}" path input produced no path at tick ${tick}.`, id);
  return paths;
}
