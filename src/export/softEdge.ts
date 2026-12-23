/** The preview's smoothstep soft edge of an untextured strip as alpha at offsets 0 (centreline) .. 1 (edge) of the
 *  half-width; softness = the outer fraction that fades (1 = soft glow). For engines that bake it into the mesh. */
export function softEdge(softness: number): [offset: number, alpha: number][] {
  const offsets = [0, 0.25, 0.5, 0.75, 0.875, 1].filter(o => o === 0 || o >= 1 - softness || o === 1);
  return offsets.map(o => { const t = Math.min(1, Math.max(0, (o - (1 - softness)) / softness)); return [o, Math.round((1 - t * t * (3 - 2 * t)) * 1000) / 1000]; });
}
