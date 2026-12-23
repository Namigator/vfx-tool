// The shared format -> what the Unreal importer can spawn. A Niagara emitter built by the plugin has one constant spawn
// rate, or up to MAX_UE_BURSTS bursts at its own position; everything else is split or evened out here, and said so.
// The whole system then has to fit Unreal's emitter budget (emitterBudget.ts).
import type { UeEmitter, UeReportItem, UnrealEffect } from './types.ts';
import { mergedBurstsMessage, splitSpawns } from '../spawnSplit.ts';
import { fitEmitterBudget } from './emitterBudget.ts';

/** Most bursts one Niagara emitter keeps as separate Spawn Burst modules (the importer's limit). */
export const MAX_UE_BURSTS = 32;
/** Above this many positioned bursts an emitter becomes one moving stream (bounds the Niagara system's emitter count). */
export const UE_MAX_PLACED_BURSTS = 16;

/** The importer spawns at the track's highest rate over its whole window: hand it the average, so the count is right. */
function evenRate(e: UeEmitter): { emitter: UeEmitter; evened: boolean } {
  const t = e.rateOverTime, on = t.findIndex(([, v]) => v > 0);
  if (on < 0 || new Set(t.map(([, v]) => v).filter(v => v > 0)).size < 2) return { emitter: e, evened: false };
  let off = t.length - 1;
  while (off > on && t[off][1] <= 0 && t[off - 1][1] <= 0) off--;
  const particles = t.slice(on, off).reduce((n, [tick, v], i) => n + v * (t[on + i + 1][0] - tick), 0);
  const rate = Math.round((particles / Math.max(1, t[off][0] - t[on][0])) * 10) / 10;
  return { emitter: { ...e, rateOverTime: [[t[on][0], rate], [t[off][0], 0]] }, evened: true };
}

export function forUnreal(e: UnrealEffect): UnrealEffect {
  const report: UeReportItem[] = [...e.report];
  const spawnable = (em: UeEmitter): UeEmitter[] => {
    const { parts, merged } = splitSpawns(em, { burstsPerEmitter: MAX_UE_BURSTS, maxParts: UE_MAX_PLACED_BURSTS });
    if (merged) report.push({ level: 'approximated', item: em.name, message: mergedBurstsMessage(merged) });
    const even = parts.map(evenRate);
    if (even.some(x => x.evened)) report.push({ level: 'approximated', item: em.name, message: 'A spawn rate that changes over time becomes its average (same number of particles, evenly spread).' });
    return even.map(x => x.emitter);
  };
  return fitEmitterBudget({
    ...e, emitters: e.emitters.flatMap(spawnable),
    ...(e.meshEmitters ? { meshEmitters: e.meshEmitters.flatMap(m => spawnable(m.emitter).map(emitter => ({ ...m, emitter }))) } : {}),
    report,
  });
}
