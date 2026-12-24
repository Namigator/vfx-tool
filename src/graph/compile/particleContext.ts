// The particle compiler's working state, passed to every module in this folder: the shared graph lookups plus the plan
// being filled in.
import type { Transform, Vec3 } from '../../model/types.ts';
import type { ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import type { MovingPoint } from '../../runtime/movingPoint.ts';
import type { AnchorResolver } from '../anchorResolve.ts';
import type { ExpandedNode } from '../expand.ts';
import type { ParticlePreviewOptions, ParticlePreviewPlan } from '../particlePlan.ts';
import type { SignalContext } from '../signals.ts';
import type { GraphContext } from './graphContext.ts';

/**
 * A renderer's particle source, walked back to its Emitter. `terminalId` (the enabled modifier nearest the renderer, else
 * the Emitter) names the particle system, so renderers ending at the same node share one.
 */
export type Chain = {
  emitter: ExpandedNode;
  /** The enabled InitialProperties nearest the renderer: it supplies size, colour and spin. */
  initial: ExpandedNode | undefined;
  enabledInitials: ExpandedNode[];
  /** Enabled forces, emitter to renderer. */
  forces: ExpandedNode[];
  terminalId: string;
  /** The enabled OverLife nearest the renderer. It only changes how particles look, so it never names the system. */
  overLife?: ExpandedNode;
};

/** One path of a PathFollower: its world position at every tick, from its window's first opening to the end of the last. */
export type Track = MovingPoint & { flights: Flight[]; lengthMeters: number; speedMode: boolean };
/** One trip along the path: a repeating window sends the rider off again at every opening. */
export type Flight = { startTick: number; departTick: number; arrivalTick: number; arrivalPos: Vec3 };

export type ParticleContext = GraphContext & {
  options: ParticlePreviewOptions;
  transform: Transform;
  signals: SignalContext;
  /** Document-space places of Anchor/OffsetAnchor chains; renderers and forces ask places.ts instead. */
  anchors: AnchorResolver;
  /** Moving anchors sampled so far: PathFollowers (followers.ts) and what hangs on them (places.ts). */
  tracks: Map<string, Track[]>;
  plan: Pick<ParticlePreviewPlan, 'systems' | 'layers' | 'trails' | 'lights' | 'meshes'>;
  /** Compiles a chain's emitter. Here rather than imported because child emission compiles its parent emitter first. */
  descriptorOf(chain: Chain, depth: number): ParticleEmitterDescriptor;
};
