// Graph-to-particle compiler (WP03-PREVIEW-ADAPTER.md): document → particle systems + the layers, meshes, trails, lights and
// presentation cues drawn from them (particlePlan.ts). Pure: no DOM, React or Three, and the input is never changed.
//
// It compiles whatever reaches the root EffectOutput; anything reachable it cannot do is an error at that node, never
// ignored or approximated. An error stops its own renderer only, so one compile lists every problem.
// The work is in compile/: graphContext (lookups shared with toPaths and toAudio), chain → emitter → bursts + forces for
// a particle system, followers for moving sources, sinks/ for each renderer.
import type { ValidationResult } from '../model/types.ts';
import { anchorResolver } from './anchorResolve.ts';
import { lightBudgetError, particleBudgetError } from './compile/budget.ts';
import { chainFrom } from './compile/chain.ts';
import { emitterDescriptor } from './compile/emitter.ts';
import { followerTracks, followerTravelList, warnUnevenArrivals } from './compile/followers.ts';
import { Fail, openGraph, rejectAudio, signalView } from './compile/graphContext.ts';
import type { ParticleContext, Track } from './compile/particleContext.ts';
import { compilePresentation } from './compile/presentation.ts';
import { compileBillboard, compileSprite } from './compile/sinks/billboard.ts';
import { compileLight } from './compile/sinks/light.ts';
import { compileMesh, compileProp } from './compile/sinks/mesh.ts';
import { compileMotionTrail, compileParticleTrail } from './compile/sinks/trail.ts';
import { addSystem } from './compile/systems.ts';
import type { ExpandedNode } from './expand.ts';
import { compileKeyframed, hasKeyframes } from './keyframes.ts';
import type { ParticlePreviewOptions, ParticlePreviewPlan, ParticleSink } from './particlePlan.ts';
export * from './particlePlan.ts';

const SINKS: Record<ParticleSink, (c: ParticleContext, renderer: ExpandedNode, visualOrder: number) => void> = {
  BillboardRenderer: compileBillboard, SpriteRenderer: compileSprite, MeshRenderer: compileMesh, PropMesh: compileProp,
  ParticleTrail: compileParticleTrail, MotionTrail: compileMotionTrail, PointLight: compileLight,
};

/** A document whose knobs carry keys is compiled once per key tick and the numbers that differ become tracks (keyframes.ts). */
export function compileParticlePreview(input: unknown, options: ParticlePreviewOptions = {}): ValidationResult<ParticlePreviewPlan> {
  return !options.descriptorTracks && hasKeyframes(input) ? compileKeyframed(input, options, compileOnce) : compileOnce(input, options);
}

/** World positions per tick of every path a PathFollower walks (paths hung on a moving point ask this). */
export function compileFollower(input: unknown, nodeId: string): ValidationResult<Track[]> {
  const opened = openParticles(input, { audioHandled: true });
  if (!opened.ok) return opened;
  const c = opened.value;
  let tracks: Track[] = [];
  try { tracks = followerTracks(c, c.nodes.get(nodeId) ?? c.fail('MISSING_REFERENCE', `PathFollower "${nodeId}" is not in the expanded graph.`, nodeId)); } catch (e) { if (!(e instanceof Fail)) throw e; }
  return c.errors.length ? { ok: false, errors: c.errors } : { ok: true, value: tracks, warnings: c.warnings };
}

function compileOnce(input: unknown, options: ParticlePreviewOptions = {}): ValidationResult<ParticlePreviewPlan> {
  const opened = openParticles(input, options);
  if (!opened.ok) return opened;
  return options.probeParticles !== undefined ? probeChain(opened.value, options.probeParticles) : compileEffect(opened.value);
}

function openParticles(input: unknown, options: ParticlePreviewOptions): ValidationResult<ParticleContext> {
  const opened = openGraph(input, { name: 'point preview', shapeNodes: true, valueNodes: true, stopOnDriven: false });
  if (!opened.ok) return opened;
  const g = opened.value;
  if (!options.audioHandled) rejectAudio(g, 'point preview');
  const c: ParticleContext = {
    ...g, options, transform: g.doc.rootTransform, tracks: new Map(),
    signals: signalView(g, id => g.values.valueOf(g.nodes.get(id)!)),
    anchors: anchorResolver({ ...g, anchors: g.doc.anchors }),
    plan: { systems: [], layers: [], trails: [], lights: [], meshes: [] },
    descriptorOf: (chain, depth) => emitterDescriptor(c, chain, depth),
  };
  return { ok: true, value: c, warnings: [] };
}

function compileEffect(c: ParticleContext): ValidationResult<ParticlePreviewPlan> {
  const { errors, warnings, doc, plan } = c, outputId = c.graph.rootOutputNodeId, durationTicks = doc.durationTicks;
  compileRenderers(c);
  const lights = lightBudgetError(plan.lights);
  if (lights) c.report('BUDGET_EXCEEDED', lights.message, lights.nodeId);
  const presentation = compilePresentation(c), particleBudget = Number(c.nodes.get(outputId)?.node.params.particleBudget ?? 30000);
  const over = errors.length ? undefined : particleBudgetError(plan.systems.map(s => s.descriptor), durationTicks, particleBudget);
  if (over) errors.push(over);
  if (errors.length) return { ok: false, errors };
  const followers = followerTravelList(c);
  warnUnevenArrivals(c);
  return { ok: true, value: { durationTicks, ...plan, presentation, followers, particleBudget }, warnings };
}

/** Every renderer connected to EffectOutput.visual, once, in connection order. */
function compileRenderers(c: ParticleContext): void {
  const outputId = c.graph.rootOutputNodeId, done = new Set<string>();
  for (const [visualOrder, e] of c.into(outputId, 'visual').entries()) {
    try {
      const n = c.sourceNode(e.source, outputId, 'visual'), { id, type } = n.node;
      if (c.options.ribbonsHandled === true && (type === 'RibbonRenderer' || type === 'RingRenderer')) continue; // toPaths.ts draws them.
      if (done.has(id) || !n.effectiveEnabled) continue;
      const compile = SINKS[type as ParticleSink] ?? c.fail('UNKNOWN_NODE', `Visual source "${id}" (${type}) is not supported by the point preview.`, id);
      done.add(id);
      compile(c, n, visualOrder);
    } catch (e) { if (!(e instanceof Fail)) throw e; }
  }
}

/** Only the particle system of the chain ending at `nodeId` (ParticlePaths draws lines to its particles). */
function probeChain(c: ParticleContext, nodeId: string): ValidationResult<ParticlePreviewPlan> {
  try {
    const n = c.nodes.get(nodeId) ?? c.fail('MISSING_REFERENCE', `Probe node "${nodeId}" is not in the expanded graph.`, nodeId);
    const chain = chainFrom(c, n, nodeId);
    if (chain) {
      const d = c.descriptorOf(chain, 0);
      if (!c.errors.length) addSystem(c, chain.terminalId, d, nodeId);
    }
  } catch (e) { if (!(e instanceof Fail)) throw e; }
  if (c.errors.length) return { ok: false, errors: c.errors };
  return { ok: true, value: { durationTicks: c.doc.durationTicks, ...c.plan, presentation: { flashes: [], impulses: [] }, followers: [] }, warnings: c.warnings };
}
