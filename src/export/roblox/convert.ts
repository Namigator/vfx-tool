// Units, colours and names shared by the Roblox converter's parts (emitters.ts, beams.ts, trails.ts, fromPlan.ts).
import type { ColorValue } from '../../model/types.ts';
import { STUDS_PER_METER, type RbxReportItem } from './types.ts';

export const S = STUDS_PER_METER;
export const VELOCITY_PARALLEL_ROTATION = 90;
export const r3 = (x: number) => Math.round(x * 1000) / 1000;
export const r2 = (x: number) => Math.round(x * 100) / 100;
export const deg = (rad: number) => (rad * 180) / Math.PI;
export const hex = (c: ColorValue): [number, number, number] => [1, 3, 5].map(i => parseInt(c.srgb.slice(i, i + 2), 16) / 255) as [number, number, number];
export const linToSrgb = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
export const toHex = (rgb: readonly number[]) => `#${rgb.map(x => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).toUpperCase().padStart(2, '0')).join('')}`;
export const safeName = (id: string) => id.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 60);
export const greyNote = (item: string, from: string, to: string): RbxReportItem => ({ level: 'approximated', item,
  message: `Recoloured texture: ${from} is coloured and Roblox cannot recolour texture x colour like the editor, so it uses ${to} with the hue in the colour (exact for one-hue sheets; colour variation inside the sheet is lost). Upload ${to} or it falls back to ${from}.` });
