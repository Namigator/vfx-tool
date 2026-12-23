// The particle compiler's working state, passed to every module in this folder: the shared graph lookups plus the plan
// being filled in.
import type { Transform, Vec3 } from '../../model/types.ts';
import type { ParticleEmitterDescriptor } from '../../runtime/particles.ts';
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

/** One path of a PathFollower: its world position at every tick of the window. */
export type Track = {
  startTick: number; positions: Vec3[]; departTick: number; arrivalTick: number; arrivalPos: Vec3; lengthMeters: number; speedMode: boolean;
};

export type ParticleContext = GraphContext & {
  options: ParticlePreviewOptions;
  transform: Transform;
  signals: SignalContext;
  /** Document-space position of an Anchor/OffsetAnchor chain (anchorResolve.ts). */
  staticAnchor(n: ExpandedNode): Vec3 | undefined;
  /** PathFollowers sampled so far (followers.ts). */
  tracks: Map<string, Track[]>;
  plan: Pick<ParticlePreviewPlan, 'systems' | 'layers' | 'trails' | 'lights' | 'meshes'>;
  /** Compiles a chain's emitter. Here rather than imported because child emission compiles its parent emitter first. */
  descriptorOf(chain: Chain, depth: number): ParticleEmitterDescriptor;
};
