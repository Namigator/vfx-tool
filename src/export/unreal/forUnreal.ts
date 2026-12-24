// The shared format -> what the Unreal importer can spawn. A Niagara emitter built by the plugin has a spawn rate, or up
// to MAX_UE_BURSTS bursts at its own position; everything else is split here, and said so.
// The whole system then has to fit Unreal's emitter budget (emitterBudget.ts).
import type { UeEmitter, UeReportItem, UnrealEffect } from './types.ts';
import type { SettingCode } from '../report.ts';
import { mergedBurstsMessage, splitSpawns } from '../spawnSplit.ts';
import { fitEmitterBudget } from './emitterBudget.ts';

/** Most bursts one Niagara emitter keeps as separate Spawn Burst modules (the importer's limit). */
export const MAX_UE_BURSTS = 32;
/** Above this many positioned bursts an emitter becomes one moving stream (bounds the Niagara system's emitter count). */
export const UE_MAX_PLACED_BURSTS = 16;

/** Settings the importer draws itself, so the shared "not exported" lines about them do not hold here. */
const HANDLES: (SettingCode | undefined)[] = ['forceGain'];

export function forUnreal(e: UnrealEffect): UnrealEffect {
  const report: UeReportItem[] = e.report.filter(r => !r.code || !HANDLES.includes(r.code));
  const spawnable = (em: UeEmitter): UeEmitter[] => {
    const { parts, merged } = splitSpawns(em, { burstsPerEmitter: MAX_UE_BURSTS, maxParts: UE_MAX_PLACED_BURSTS });
    if (merged) report.push({ level: 'approximated', item: em.name, message: mergedBurstsMessage(merged) });
    return parts;
  };
  return fitEmitterBudget({
    ...e, emitters: e.emitters.flatMap(spawnable),
    ...(e.meshEmitters ? { meshEmitters: e.meshEmitters.flatMap(m => spawnable(m.emitter).map(emitter => ({ ...m, emitter }))) } : {}),
    report,
  });
}
