// How a see-through layer's colour and opacity show, editor against Roblox. The editor adds and mixes light, then its
// tone curve makes the picture; Roblox mixes the colours as they are shown (measured in Studio 2026-12-25: white at 10 %
// adds 25 of 255 there, 89 here), and Brightness b multiplies a shown colour by the square root of b. Copied number for
// number, everything faint came out far too dark and everything glowing went white.
//   shownLook(light, alpha, additive, levels) -> the colour (may pass 1) and opacity Roblox needs for the same picture
//   thinned(light, alpha, levels, look, over)  -> the share of that opacity to keep where many such sprites overlap
//   inBrightness(colours)                     -> those colours as Roblox stores them: a Brightness and colours up to 1
import { acesSrgb } from '../media/matte.ts';
import { srgbToLin } from './convert.ts';
import type { Vec3 } from './types.ts';
import { PICTURE_OPACITY } from './pictureOpacity.generated.ts';

/** Two scenes behind the effect, as shown (0..1), between a dark arena and a sunny field: the picture is matched over the first, what shines through it between the two. */
const DUSK = 0.2, DAY = 0.45;
/** The grey light the editor shows as `v`. */
function lightOf(v: number): number {
  let lo = 0, hi = 4;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (acesSrgb([mid, mid, mid])[0] < v) lo = mid; else hi = mid; }
  return hi;
}
const DUSK_LIGHT = lightOf(DUSK), DAY_LIGHT = lightOf(DAY);
/** Below this opacity nothing shows; the colour is worked out at it, so a fade to nothing keeps its colour. */
const FAINT = 0.004;

/** How opaque a layer's picture is from its faintest part to its densest. `file`: its sheet, "sheet.png#cell", or none (the editor's plain disc). */
export function pictureLevels(file: string | undefined, cell?: number): readonly number[] {
  if (file === undefined) return [1];
  const name = file.replace('.grey.png', '.png');
  return PICTURE_OPACITY[cell === undefined || cell < 0 ? name : `${name}#${cell}`] ?? PICTURE_OPACITY[name] ?? SOFT_EDGE;
}
/** A strip that fades toward its edges, and any picture nothing is known about. */
export const SOFT_EDGE: readonly number[] = [0.25, 0.5, 0.75, 1];

/** How a layer shows at one opacity. `strength`: the opacity; of an adding layer how much light it adds, which can pass 1 and then needs Brightness. */
export type Look = { color: Vec3; strength: number; wide: number };
/** `wide`: how much larger a soft picture has to be drawn: the editor's tone curve lifts its faint rim, which Roblox leaves out of sight. */
const WIDEST = 1.5;

/** `light`: the layer's colour in linear light times 1 + emission. */
export function shownLook(light: Vec3, alpha: number, additive: boolean, levels: readonly number[]): Look {
  const a = Math.min(1, Math.max(FAINT, alpha)), gone = alpha < FAINT, squares = levels.reduce((s, m) => s + m * m, 0);
  const over = (behind: number, m: number) => acesSrgb(light.map(l => (additive ? behind : behind * (1 - a * m)) + l * a * m) as Vec3);
  const dusk = levels.map(m => over(DUSK_LIGHT, m));
  // A channel at full light is full over any backdrop: what a dark one would need to get there is added, the rest is cut off anyway.
  const FULL = 0.8, adds = (i: number, k: number) => {
    const plain = dusk[i][k] - DUSK, near = Math.max(0, (dusk[i][k] - FULL) / (1 - FULL)) ** 2;
    return near ? plain + near * Math.max(0, acesSrgb(light.map(l => l * a * levels[i]) as Vec3)[k] - plain) : plain;
  };
  // Least squares over the picture's levels: what Roblox draws grows straight with them, what the editor shows bends.
  const hides = additive ? 0 : Math.min(1, levels.reduce((s, m, i) => {
    const day = over(DAY_LIGHT, m), through = dusk[i].reduce((t, v, k) => t + day[k] - v, 0) / 3 / (DAY - DUSK);
    return s + m * (1 - Math.min(1, Math.max(0, through)));
  }, 0) / squares);
  const added = [0, 1, 2].map(k => Math.max(0, levels.reduce((s, m, i) => s + m * (additive ? adds(i, k) : dusk[i][k] - DUSK * (1 - hides * m)), 0) / squares)) as Vec3;
  // The same light over the same area: each level stands for a fifth of the picture's light, so for 1/level of its area.
  const drawn = (i: number, m: number) => (additive ? (adds(i, 0) + adds(i, 1) + adds(i, 2)) / 3 : 1 - Math.min(1, Math.max(0, dusk[i].reduce((t, v, k) => t + over(DAY_LIGHT, m)[k] - v, 0) / 3 / (DAY - DUSK))));
  const parts = levels.map((m, i) => [Math.max(0, drawn(i, m)), m]), light1 = parts.reduce((s, [v, m]) => s + v / m, 0), light2 = parts.reduce((s, [v, m]) => s + (v * v) / m, 0), mean = levels.reduce((s, m) => s + m, 0) / levels.length;
  const area = light2 > 1e-9 ? (light1 * light1 * mean) / (light2 * levels.length) : 1, wide = Math.min(WIDEST, Math.max(1, Math.sqrt(area)));
  const straight = levels.reduce((s, m, i) => s + m * parts[i][0], 0) / squares, by = straight > 1e-9 ? light1 / (levels.length * wide * wide) / straight : 1;
  if (!additive) return { color: hides < 1e-4 ? [0, 0, 0] : added.map(v => v / hides) as Vec3, strength: gone ? 0 : Math.min(1, hides * by), wide };
  const most = Math.max(...added, 1e-6);
  return { color: added.map(v => v / most) as Vec3, strength: gone ? 0 : most * by, wide };
}
/**
 * The share of its strength an adding look keeps where about `over` such sprites lie over one another: the one that comes
 * closest to the editor's picture over the likely numbers of layers, white being as bright as Roblox gets.
 */
export function thinned(light: Vec3, alpha: number, levels: readonly number[], look: Look, over: number): number {
  if (over < CROWDED || look.strength <= 0) return 1;
  const mean = levels.reduce((s, m) => s + m, 0) / levels.length, most = Math.ceil(over * 2 + 3), room = 1 - DUSK;
  const chance: number[] = [];
  for (let k = 1, p = over; k <= most; k++, p *= over / k) chance.push(p);
  const wanted = chance.map((_, i) => levels.map(m => { const depth = m + i * mean; return { depth, shown: acesSrgb(light.map(l => DUSK_LIGHT + l * alpha * depth) as Vec3).map(v => v - DUSK) }; }));
  const best = (weights: number[]) => {
    let found = 1, least = Infinity;
    for (let f = 1; f > LEAST_KEPT; f -= 0.04) {
      let miss = 0;
      wanted.forEach((layers, i) => layers.forEach(({ depth, shown }) => shown.forEach((v, c) => { miss += (weights[i] ?? 0) * (Math.min(room, f * look.strength * look.color[c] * depth) - v) ** 2; })));
      if (miss < least) { least = miss; found = f; }
    }
    return found;
  };
  return Math.min(1, best(chance) / best([1]));
}
/** Fewer layers than this need no correction; more than so much is never taken away. */
const CROWDED = 1.5, LEAST_KEPT = 0.2;
/** A shown colour (0..1) and an emission as the light `shownLook` takes. */
export const lightFrom = (color: readonly number[], emission: number): Vec3 => color.map(v => srgbToLin(v) * (1 + emission)) as Vec3;

/** Roblox's one Brightness for all of a layer's looks... */
export const brightnessFor = (looks: Look[], additive: boolean) => Math.max(1, ...looks.flatMap(l => (additive ? [l.strength] : l.strength ? l.color : []))) ** 2;
/** ...and a look's colour and opacity under it. */
export function under(brightness: number, { color, strength }: Look, additive: boolean): { color: Vec3; alpha: number } {
  const by = Math.sqrt(brightness);
  return additive ? { color, alpha: Math.min(1, strength / by) } : { color: color.map(v => Math.min(1, v / by)) as Vec3, alpha: strength };
}
