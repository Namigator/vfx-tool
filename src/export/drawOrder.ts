// The editor draws see-through layers in a fixed order: "Render order" on the renderer, then the order they are wired
// into the output. Engines sort them by distance instead, so every exported layer carries its place (0 = drawn first).
import { layerRenderOrder } from '../render/layerOrder.ts';

export const drawOrder = (l: { renderOrderOffset: number; visualOrder: number }): number => layerRenderOrder(l.renderOrderOffset, l.visualOrder);

/** Rewrites every `order` from drawOrder as its rank (0, 1, 2...), or removes it when all layers share one place. Returns the number of places. */
export function rankOrders(layers: Iterable<{ order?: number }>): number {
  const all = [...new Set(layers)], places = [...new Set(all.flatMap(l => (l.order === undefined ? [] : [l.order])))].sort((a, b) => a - b);
  const rank = new Map(places.map((v, i) => [v, i]));
  for (const l of all) if (places.length > 1 && l.order !== undefined) l.order = rank.get(l.order); else delete l.order;
  return places.length;
}
