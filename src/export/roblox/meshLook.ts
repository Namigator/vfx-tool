// How a 3D object's surface looks in the editor (glow, reflections, rim light, bloom) -> what a Roblox Part can show:
// a material, a colour, a see-through Neon copy (light of its own, in any game lighting) and a soft glow Beam.
import type { MeshLayer } from '../../graph/particlePlan.ts';
import { hex, linToSrgb, r2, r3 } from './convert.ts';
import type { RbxMeshLayer, Vec3 } from './types.ts';

/** Share of the editor's room light a fully reflective surface sends to the eye (at 0.35 ice beside its own PointLight turned white), and the share of a surface its rim covers. */
const ROOM_LIGHT = 0.2, RIM_COVER = 0.3;
/** Light of its own below this is not worth a second Part per piece. */
const MIN_SHINE = 0.08;
/** Any stronger and the Neon copy washes the facets out in daylight (test room, 2026-12-25). */
const MAX_SHINE = 0.3;
/** Light a Neon copy of opacity a adds, times its colour: fitted to 0.49 at 0.25, 1.1 at 0.4 and 1.7 at 0.5 (same test room). */
const neonLight = (a: number) => 5.6 * a ** 1.75, neonOpacity = (light: number) => (light / 5.6) ** (1 / 1.75);
/** Share of its colour a sunlit SmoothPlastic or Ice Part sends to the eye (0.67 on a new Baseplate, 0.78 on the grass stage). */
const SUNLIT = 0.75;
/** Average brightness from which parts of a surface pass the editor's bloom threshold; the glow is a Beam GLOW_WIDTH times as wide as the piece. */
const GLOW_FROM = 0.7, GLOW_GAIN = 0.55, GLOW_MAX = 0.4, GLOW_WIDTH = 3.4;

const srgbToLin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const luminance = (c: Vec3) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

export type MeshLook = Pick<RbxMeshLayer, 'material' | 'shine' | 'glow'> & {
  /** Colour of a piece as the editor shows it (sRGB in and out). */
  shown: (color: Vec3) => Vec3;
};

function materialOf(m: MeshLayer): RbxMeshLayer['material'] {
  const rough = m.roughness, metal = m.metalness ?? 0;
  if (!m.lit || m.blend === 'additive' || m.emission > 0.5) return 'Neon';
  if (m.mesh === 'crystal' || m.mesh === 'crystal-b' || m.mesh === 'shard' || (rough !== undefined && rough < 0.3 && metal < 0.5)) return 'Ice';
  if (metal > 0.6) return 'Metal';
  if (m.mesh === 'sheet') return 'SmoothPlastic'; // paper is rough, but not stone
  if (m.mesh.startsWith('rock') || (rough !== undefined && rough >= 0.6)) return 'Slate';
  return 'SmoothPlastic';
}

/** `dressed` = pieces may carry a Neon copy and a glow (few enough of them). */
export function meshLook(m: MeshLayer, dressed: boolean): MeshLook {
  const material = materialOf(m), base = hex(m.color).map(srgbToLin) as Vec3, rim = m.rim, rimLight = hex(rim?.color ?? m.color).map(srgbToLin);
  // Only ice and glass shine in a dark game: a rock with a Neon copy would look lit from inside, and Metal mirrors by itself.
  const mirror = material === 'Ice' ? (m.surface?.reflection ?? 0) * ROOM_LIGHT : 0;
  const added = (c: Vec3): Vec3 => c.map((v, i) => v * m.emission + mirror + (rim?.strength ?? 0) * RIM_COVER * rimLight[i]) as Vec3;
  const extra = added(base), total = base.map((v, i) => v + extra[i]) as Vec3, seen = total.map(v => Math.min(1, v));
  const bloom = Math.max(0, luminance(total) - GLOW_FROM), own = luminance(extra) / Math.max(1e-6, luminance(total));
  // Half the object's own hue, half the colour seen: the colour seen alone (whitened by the editor's room) looked grey in the dark.
  const peak = Math.max(1e-6, ...base), neon = base.map((v, i) => (v / peak + seen[i]) / 2) as Vec3;
  const opacity = dressed && material !== 'Neon' && own >= MIN_SHINE ? Math.min(MAX_SHINE, neonOpacity((luminance(extra) + bloom) / luminance(neon))) : 0;
  // Surface and Neon copy together show the wanted colour in the sun; brighter than white, every facet would look the same.
  const light = neonLight(opacity) * luminance(neon), gain = opacity ? Math.max(0, luminance(total) - light) / (SUNLIT * (1 - opacity) * luminance(total)) : 1, most = opacity ? 1 / (SUNLIT + neonLight(opacity)) : 1;
  return {
    material,
    shown: c => { const lin = c.map(srgbToLin) as Vec3, plus = added(lin); return lin.map((v, i) => r3(linToSrgb(Math.min(most, (v + plus[i]) * gain)))) as Vec3; },
    ...(opacity ? { shine: { color: neon.map(v => r3(linToSrgb(v))) as Vec3, transparency: r2(1 - opacity) } } : {}),
    ...(dressed && bloom > 0 ? { glow: { color: hex(m.color).map(r3) as Vec3, width: GLOW_WIDTH, alpha: r2(Math.min(GLOW_MAX, 0.12 + GLOW_GAIN * bloom)) } } : {}),
  };
}
