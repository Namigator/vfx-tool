// Where an Anchor / OffsetAnchor chain ends up, in document space. Shared by the particle and path compilers, so a light
// and a ribbon hung on the same offset can never disagree. Input: a compiler's own lookups; output: position or undefined.
import type { ParameterValue, Vec3 } from '../model/types.ts';
import { aimOffset, turnOffset } from '../runtime/paths.ts';
import type { ExpandedConnection, ExpandedNode } from './expand.ts';

export type AnchorLookups = {
  anchors: readonly { id: string; position: Vec3 }[];
  nodes: ReadonlyMap<string, ExpandedNode>;
  into: (nodeId: string, port: string) => ExpandedConnection[];
  param: (n: ExpandedNode, id: string) => ParameterValue;
  noDrivenParams: (n: ExpandedNode, structural: string[]) => void;
};

/** Longest chain of OffsetAnchors hung on one another. */
const MAX_ANCHOR_CHAIN = 16;

/** undefined when the chain does not resolve: a disabled Anchor, a missing document anchor, or a moving source. */
export function anchorResolver({ anchors, nodes, into, param, noDrivenParams }: AnchorLookups): (n: ExpandedNode) => Vec3 | undefined {
  const positions = new Map(anchors.map(a => [a.id, a.position]));
  const resolve = (n: ExpandedNode, depth: number): Vec3 | undefined => {
    if (n.node.type === 'Anchor') {
      const p = n.effectiveEnabled ? positions.get(param(n, 'anchorId') as string) : undefined;
      return p && [p[0], p[1], p[2]];
    }
    if (n.node.type !== 'OffsetAnchor' || depth > MAX_ANCHOR_CHAIN) return undefined;
    const at = (port: string): { linked: boolean; position?: Vec3 } => {
      const c = into(n.node.id, port);
      const from = c.length === 1 && c[0].source.kind === 'node' ? nodes.get(c[0].source.nodeId) : undefined;
      const position = from && resolve(from, depth + 1);
      return { linked: c.length > 0, ...(position ? { position } : {}) };
    };
    const base = at('anchor').position;
    if (!base || !n.effectiveEnabled) return base;
    noDrivenParams(n, ['anchor', 'aim', 'from']);
    let o = turnOffset(param(n, 'offset') as Vec3, param(n, 'angleAxis') as Vec3 | undefined, (param(n, 'angle') as number | undefined) ?? 0);
    const aim = at('aim'), from = at('from');
    if ((aim.linked && !aim.position) || (from.linked && !from.position)) return undefined;
    if (aim.linked || from.linked) o = aimOffset(o, from.position ?? base, aim.position ?? base, param(n, 'tilt') === true);
    // Drop to ground: keep the anchor's horizontal position, height = offset.y above the ground (y = 0).
    return [base[0] + o[0], param(n, 'dropToGround') === true ? o[1] : base[1] + o[1], base[2] + o[2]];
  };
  return n => resolve(n, 0);
}
