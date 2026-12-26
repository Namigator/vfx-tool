// How a 3D object's surface looks in the editor (glow, reflections, rim light, bloom) -> what a Roblox Part can show:
// a material, a colour, a see-through Neon copy (light of its own, in any game lighting) and a soft glow Beam.
import type { MeshLayer } from '../../graph/particlePlan.ts';
import { hex, linToSrgb, r2, r3, srgbToLin } from './convert.ts';
import { acesSrgb } from '../media/matte.ts';
import type { RbxMeshLayer, Vec3 } from './types.ts';

/** Share of the editor's room light a fully reflective surface sends to the eye (at 0.35 ice beside its own PointLight turned white), and the share of a surface its rim covers. */
const ROOM_LIGHT = 0.2, RIM_COVER = 0.3;
/** The same for rough stone, as a share of its own colour (earth upheaval's stones show twice as light as their colour in the editor, 2026-12-26). */
const STONE_LIGHT = 1.7;
/** Light of its own below this is not worth a second Part per piece. */
const MIN_SHINE = 0.08;
/** Any stronger and the Neon copy washes the facets out in daylight (test room, 2026-12-25). */
const MAX_SHINE = 0.3;
/** Light a Neon copy of opacity a adds, times its colour: fitted to 0.49 at 0.25, 1.1 at 0.4 and 1.7 at 0.5 (same test room). */
const NEON_COPY = 5.6, neonLight = (a: number) => NEON_COPY * a ** 1.75, neonOpacity = (light: number) => (light / NEON_COPY) ** (1 / 1.75);
/** An opaque Neon part of linear colour c shows as 18.5 c² (grey boxes on the dusk stage, 2026-12-26: 0.25 shows as 0.24, 0.38 as 0.51, 0.5 as 0.93). */
const NEON_GAIN = 18.5;
/** The Neon colour that shows as the editor's tone curve shows this light. */
const neonFor = (light: Vec3) => acesSrgb(light).map(v => r3(linToSrgb(Math.sqrt(srgbToLin(v) / NEON_GAIN)))) as Vec3;
/** Share of its colour a sunlit SmoothPlastic or Ice Part sends to the eye (0.67 on a new Baseplate, 0.78 on the grass stage). */
const SUNLIT = 0.75;
/** Average brightness from which parts of a surface pass the editor's bloom threshold; the glow is a Beam GLOW_WIDTH times as wide as the piece. */
const GLOW_FROM = 0.7, GLOW_GAIN = 0.55, GLOW_MAX = 0.4, GLOW_WIDTH = 3.4;

const luminance = (c: Vec3) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/** Opacity of the Neon copy and the glow Beam of a piece that burns away with a lit edge, at the moment half of it is gone. */
const BURN_SHINE = 0.35, BURN_GLOW = 0.4;
/** The edge is so bright that the editor shows it nearly white: its colour is mixed half and half with this. */
const BURN_WHITE = 1;

export type MeshLook = Pick<RbxMeshLayer, 'material' | 'shine' | 'glow' | 'burns'> & {
  /** Colour of a piece as the editor shows it (sRGB in and out). */
  shown: (color: Vec3) => Vec3;
};

const STRONG_RIM = 1;
function materialOf(m: MeshLayer): RbxMeshLayer['material'] {
  const rough = m.roughness, metal = m.metalness ?? 0;
  // Neon is one flat colour: a dark crystal whose lit rim draws its facets needs a surface that takes light.
  if (m.blend !== 'additive' && !m.lit && (m.rim?.strength ?? 0) >= STRONG_RIM) return 'SmoothPlastic';
  if (!m.lit || m.blend === 'additive' || m.emission > 0.5) return 'Neon';
  if (m.mesh === 'crystal' || m.mesh === 'crystal-b' || m.mesh === 'shard' || (rough !== undefined && rough < 0.3 && metal < 0.5)) return 'Ice';
  if (metal > 0.6) return 'Metal';
  // Only stone: a rough orange box or a paper crate came out as dark slate (feature effects, 2026-12-26).
  if (m.mesh.startsWith('rock')) return 'Slate';
  return 'SmoothPlastic';
}

/** `dressed` = pieces may carry a Neon copy and a glow (few enough of them). */
/** Neon shows a colour's square: a pale blue copy turned ice turquoise, for its green ran as far over white as its blue (2026-12-26). */
const copyColor = (light: Vec3) => light.map(v => r3(linToSrgb(Math.sqrt((v * NEON_COPY) / NEON_GAIN)))) as Vec3;
export function meshLook(m: MeshLayer, dressed: boolean): MeshLook {
  const material = materialOf(m), base = hex(m.color).map(srgbToLin) as Vec3, rim = m.rim, rimLight = hex(rim?.color ?? m.color).map(srgbToLin);
  // Only ice and glass shine in a dark game: a rock with a Neon copy would look lit from inside, and Metal mirrors by itself.
  const mirror = material === 'Ice' ? (m.surface?.reflection ?? 0) * ROOM_LIGHT : 0;
  // ...but the light the editor's room gives a stone's surface still belongs in its colour.
  const room = m.lit && material !== 'Ice' && material !== 'Metal' && material !== 'Neon' ? (m.surface?.reflection ?? 0) * STONE_LIGHT : 0;
  // Seen from the front, a rim of power p covers 2 / ((p + 1)(p + 2)) of a round thing; the editor's lamps widen it on a lit one.
  const p = rim?.power ?? 3, cover = m.lit ? RIM_COVER : 2 / ((p + 1) * (p + 2));
  const added = (c: Vec3): Vec3 => c.map((v, i) => v * m.emission + mirror + (rim?.strength ?? 0) * cover * rimLight[i]) as Vec3;
  const extra = added(base), total = base.map((v, i) => v + extra[i]) as Vec3, seen = total.map(v => Math.min(1, v));
  const bloom = Math.max(0, luminance(total) - GLOW_FROM), own = luminance(extra) / Math.max(1e-6, luminance(total));
  // Half the object's own hue, half the colour seen: the colour seen alone (whitened by the editor's room) looked grey in the dark.
  const peak = Math.max(1e-6, ...base), neon = base.map((v, i) => (v / peak + seen[i]) / 2) as Vec3;
  const opacity = dressed && material !== 'Neon' && own >= MIN_SHINE ? Math.min(MAX_SHINE, neonOpacity((luminance(extra) + bloom) / luminance(neon))) : 0;
  // Surface and Neon copy together show the wanted colour in the sun; brighter than white, every facet would look the same.
  const light = neonLight(opacity) * luminance(neon), gain = opacity ? Math.max(0, luminance(total) - light) / (SUNLIT * (1 - opacity) * luminance(total)) : 1, most = opacity ? 1 / (SUNLIT + neonLight(opacity)) : 1;
  // Without a Neon copy only a lighter colour makes up for the light a sunlit Part loses, as far as its brightest channel lets it.
  const lift = (lin: Vec3) => (opacity || material === 'Neon' || material === 'Metal' ? 1 : Math.min(1 / SUNLIT, 1 / Math.max(1e-6, ...lin)));
  const burning = dressed && m.dissolve && m.dissolve.edge > 0 ? hex(m.dissolve.edgeColor).map(v => r3((v + BURN_WHITE) / 2)) as Vec3 : undefined;
  // A white object lit by the editor's lamps stays below its bloom threshold; only light of its own passes it.
  const glows = dressed && bloom > 0 && own >= MIN_SHINE;
  return {
    material,
    shown: c => { const lin = c.map(srgbToLin) as Vec3, plus = added(lin), all = lin.map((v, i) => v * (1 + room) + plus[i]) as Vec3, up = gain * lift(all); return material === 'Neon' ? neonFor(all) : all.map(v => r3(linToSrgb(Math.min(most, v * up)))) as Vec3; },
    ...(burning ? { burns: true as const, shine: { color: burning, transparency: r2(1 - BURN_SHINE) }, glow: { color: burning, width: GLOW_WIDTH, alpha: BURN_GLOW } } : {}),
    ...(opacity && !burning ? { shine: { color: copyColor(neon), transparency: r2(1 - opacity) } } : {}),
    ...(glows && !burning ? { glow: { color: hex(m.color).map(r3) as Vec3, width: GLOW_WIDTH, alpha: r2(Math.min(GLOW_MAX, 0.12 + GLOW_GAIN * bloom)) } } : {}),
  };
}
