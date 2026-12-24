// Where an Anchor / OffsetAnchor chain ends up, in document space. Shared by the particle and path compilers, so a light
// and a ribbon hung on the same offset can never disagree. A chain may hang on PathFollowers: the caller says where those
// are at the moment it asks about, and the chain then gives one point per path.
import type { ParameterValue, Vec3 } from '../model/types.ts';
import { ofTrack } from '../runtime/movingPoint.ts';
import { aimOffset, turnOffset } from '../runtime/paths.ts';
import type { ExpandedConnection, ExpandedNode } from './expand.ts';

export type AnchorLookups = {
  anchors: readonly { id: string; position: Vec3 }[];
  nodes: ReadonlyMap<string, ExpandedNode>;
  into: (nodeId: string, port: string) => ExpandedConnection[];
  param: (n: ExpandedNode, id: string) => ParameterValue;
  noDrivenParams: (n: ExpandedNode, structural: string[]) => void;
};

/** A follower's points right now, one per path; [] while it is off. */
export type RiderPoints = (follower: ExpandedNode) => readonly Vec3[];

export type AnchorResolver = {
  /** [] when the chain does not resolve: a disabled Anchor, a missing document anchor, or a follower that is off. */
  points(n: ExpandedNode, riders: RiderPoints): Vec3[];
  /** The place of a chain that never moves; undefined when it moves or does not resolve. */
  still(n: ExpandedNode): Vec3 | undefined;
  /** Every PathFollower the chain hangs on, the one carrying it first. */
  riders(n: ExpandedNode): ExpandedNode[];
};

/** Longest chain of OffsetAnchors hung on one another. */
const MAX_ANCHOR_CHAIN = 16;

export function anchorResolver({ anchors, nodes, into, param, noDrivenParams }: AnchorLookups): AnchorResolver {
  const positions = new Map(anchors.map(a => [a.id, a.position])), checked = new Set<string>();
  const upstream = (n: ExpandedNode, port: string): { linked: boolean; node?: ExpandedNode } => {
    const c = into(n.node.id, port), node = c.length === 1 && c[0].source.kind === 'node' ? nodes.get(c[0].source.nodeId) : undefined;
    return { linked: c.length > 0, ...(node ? { node } : {}) };
  };

  const resolve = (n: ExpandedNode, riders: RiderPoints, depth: number): Vec3[] => {
    if (n.node.type === 'Anchor') {
      const p = n.effectiveEnabled ? positions.get(param(n, 'anchorId') as string) : undefined;
      return p ? [[p[0], p[1], p[2]]] : [];
    }
    if (n.node.type === 'PathFollower') return riders(n).map((p): Vec3 => [p[0], p[1], p[2]]);
    if (n.node.type !== 'OffsetAnchor' || depth > MAX_ANCHOR_CHAIN) return [];
    const at = (port: string) => { const u = upstream(n, port); return { linked: u.linked, points: u.node ? resolve(u.node, riders, depth + 1) : [] }; };
    const base = at('anchor').points;
    if (!base.length || !n.effectiveEnabled) return base;
    // Once: a moving chain is resolved again every tick, and a driven parameter is one mistake.
    if (!checked.has(n.node.id)) { checked.add(n.node.id); noDrivenParams(n, ['anchor', 'aim', 'from']); }
    const aim = at('aim'), from = at('from');
    if ((aim.linked && !aim.points.length) || (from.linked && !from.points.length)) return [];
    const offset = turnOffset(param(n, 'offset') as Vec3, param(n, 'angleAxis') as Vec3 | undefined, (param(n, 'angle') as number | undefined) ?? 0);
    const tilt = param(n, 'tilt') === true, drop = param(n, 'dropToGround') === true;
    return Array.from({ length: Math.max(base.length, aim.points.length, from.points.length) }, (_, k): Vec3 => {
      const b = ofTrack(base, k), turned = aim.linked || from.linked;
      const o = turned ? aimOffset(offset, from.linked ? ofTrack(from.points, k) : b, aim.linked ? ofTrack(aim.points, k) : b, tilt) : offset;
      // Drop to ground: keep the anchor's horizontal position, height = offset.y above the ground (y = 0).
      return [b[0] + o[0], drop ? o[1] : b[1] + o[1], b[2] + o[2]];
    });
  };

  const ridersOf = (n: ExpandedNode, depth: number): ExpandedNode[] => {
    if (n.node.type === 'PathFollower') return [n];
    if (n.node.type !== 'OffsetAnchor' || depth > MAX_ANCHOR_CHAIN) return [];
    return (n.effectiveEnabled ? ['anchor', 'aim', 'from'] : ['anchor']).flatMap(port => { const u = upstream(n, port).node; return u ? ridersOf(u, depth + 1) : []; });
  };
  const riders = (n: ExpandedNode) => [...new Set(ridersOf(n, 0))];
  return { points: (n, at) => resolve(n, at, 0), still: n => (riders(n).length ? undefined : resolve(n, () => [], 0)[0]), riders };
}
