// How an engine that cannot time many bursts in one emitter gets the editor's bursts (Godot nodes fire one burst each,
// a Niagara emitter up to 32 at one place). The shared format keeps the exact rate and bursts; each engine asks for the
// split it can play. Unity plays the exact list from its own player and needs none of this.
import type { UeEmitter, UeStepTrack, Vec3 } from './unreal/types.ts';

export type SpawnLimits = {
  /** Bursts one engine emitter can time itself (all at the emitter's place). */
  burstsPerEmitter: number;
  /** Most burst emitters one exported emitter may turn into; more become a stream. */
  maxParts: number;
};
export type MergedBursts = { bursts: number; particles: number; from: number; to: number; moves: boolean };

/** A stream with the bursts' particle count that hops between their spots (children born where a parent died). */
function streamOf(e: UeEmitter): { part: UeEmitter; merged: MergedBursts } {
  const live = [...e.bursts].filter(b => b.count > 0).sort((a, b) => a.tick - b.tick);
  const first = live[0].tick, last = live[live.length - 1].tick, particles = live.reduce((n, b) => n + b.count, 0);
  const gap = Math.max(1, Math.round((last - first) / Math.max(1, new Set(live.map(b => b.tick)).size - 1)));
  const end = last + gap, moves = live.some(b => b.positionCm);
  const hops: [number, Vec3][] = [];
  if (moves) {
    for (let i = 0; i < live.length;) {
      let j = i;
      while (j < live.length && live[j].tick === live[i].tick) j++;
      const from = live[i].tick, to = j < live.length ? live[j].tick : end;
      for (let k = i; k < j; k++) {
        const a = from + Math.floor(((k - i) * (to - from)) / (j - i)), b = from + Math.floor(((k - i + 1) * (to - from)) / (j - i)) - 1;
        if (b < a) continue; // more bursts on this tick than ticks until the next one
        const p = live[k].positionCm ?? e.position;
        hops.push([a, p], ...(b > a ? [[b, p] as [number, Vec3]] : []));
      }
      i = j;
    }
  }
  const rate: UeStepTrack = [[first, Math.round((particles / (end - first)) * 600) / 10], [end, 0]];
  return {
    part: { ...e, suggestedTemplate: 'Fountain', bursts: [], rateOverTime: rate, ...(moves ? { position: hops[0][1], sourceTrack: hops, followMotion: undefined, attachToSource: false } : {}) },
    merged: { bursts: live.length, particles, from: first, to: last, moves },
  };
}

/**
 * The engine emitters that together spawn what `e` spawns: its stream (keeps the name), and its bursts as `<name>_b1`,
 * `_b2`... A lone burst group keeps the name. `merged` is set when the bursts had to become a stream (say so in the report).
 */
export function splitSpawns(e: UeEmitter, limits: SpawnLimits): { parts: UeEmitter[]; merged?: MergedBursts } {
  const live = e.bursts.filter(b => b.count > 0), streams = e.rateOverTime.some(([, v]) => v > 0);
  if (!live.length) return { parts: [e] };
  const placed = live.some(b => b.positionCm);
  const groups = placed || limits.burstsPerEmitter < 2 ? live.map(b => [b]) : live.length <= limits.burstsPerEmitter ? [live] : undefined;
  const stream: UeEmitter[] = streams ? [{ ...e, suggestedTemplate: 'Fountain', bursts: [] }] : [];
  if (!groups || groups.length > limits.maxParts) {
    const { part, merged } = streamOf(e);
    return { parts: [...stream, streams ? { ...part, name: `${e.name}_b1` } : part], merged };
  }
  const alone = !streams && groups.length === 1;
  return { parts: [...stream, ...groups.map((g, i): UeEmitter => ({
    ...e, name: alone ? e.name : `${e.name}_b${i + 1}`, suggestedTemplate: 'SimpleSpriteBurst', rateOverTime: [],
    bursts: g.map(b => ({ tick: b.tick, count: b.count })),
    ...(g[0].positionCm ? { position: g[0].positionCm, sourceTrack: undefined, followMotion: undefined } : {}),
  }))] };
}

export const mergedBurstsMessage = (m: MergedBursts): string =>
  `${m.bursts} bursts (ticks ${m.from}-${m.to}, ${m.particles} particles) become a steady stream over that span${m.moves ? ' that moves from spot to spot' : ''}.`;
