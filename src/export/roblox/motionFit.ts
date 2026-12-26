// A Roblox emitter knows one launch (direction, spread, speed range), one steady pull and a drag. Turbulence, swirls and
// pulls toward a point have no counterpart there; left out, smoke rose as a thin pipe and a tornado as a column. This finds
// the launch whose particles travel most like the ones in the editor's own simulation.
//   flightsOf(descriptor)          -> how the editor's particles move after birth (metres, seconds), and how long they live
//   fitLaunch(flights, start, ...) -> the best launch, starting from the plain translation
//   headingMatch(flights, launch)  -> how far its particles travel in the directions the editor's do (1 = the same, 0 = across)
//   wanderOf(flights, launch)      -> the launch direction over time, where the drift of a steady stream changes
import type { Vec3 } from '../../model/types.ts';
import { PARTICLE_DT, ParticleSimulation, type ParticleEmitterDescriptor } from '../../runtime/particles.ts';
import { movingPointAt } from '../../runtime/movingPoint.ts';

/** `from`: every particle leaves along `direction`, or away from / toward the middle of its emitter. Speeds in m/s, `drag` per second (e-fold). */
export type Launch = { from: 'direction' | 'outward' | 'inward'; direction: Vec3; spread: number; speed: [number, number]; pull: Vec3; drag: number };
export type Flights = {
  /** Seconds after birth of each entry in `moves`. */
  ages: number[];
  /** Per particle: where it was born from the emitter's middle, and how far it had moved at each age (while it lived). */
  particles: { offset: Vec3; moves: (Vec3 | undefined)[]; wave: number }[];
  /** Middle tick of each stretch of births. A plume that sways is narrow at any moment and only wide over all of them. */
  waves: number[];
  /** Ticks particles last when something (the floor, the middle of a pull) removes most of them early: the 10th and 90th percentile. */
  cut?: { life: [number, number]; share: number };
};

/** Births this many ticks apart meet about the same turbulence; at least this many particles make a wave. */
const WAVE_TICKS = 40, WAVE_LEAST = 20;
const SAMPLE = 160, AGES = 6, CUT_SHORT = 0.95;
const length = (v: readonly number[]) => Math.hypot(v[0], v[1], v[2]);

export function flightsOf(d: ParticleEmitterDescriptor): Flights | undefined {
  const planned = d.bursts.reduce((n, b) => n + b.count, 0) + (d.rate ? d.rate.perSecond * d.durationTicks * PARTICLE_DT : 0);
  const thin = Math.min(1, SAMPLE / Math.max(1, planned));
  const created = ParticleSimulation.create({ ...d,
    ...(d.rate ? { rate: { ...d.rate, perSecond: Math.max(0.01, d.rate.perSecond * thin) } } : {}),
    bursts: d.bursts.length > SAMPLE ? d.bursts.filter((_, i) => i % Math.ceil(d.bursts.length / SAMPLE) === 0) : d.bursts.map(b => ({ ...b, count: Math.max(1, Math.round(b.count * thin)) })) });
  if (!created.ok) return undefined;
  const sim = created.value, tracks = new Map<string, { birth: Vec3; born: number; offset: Vec3; life: number; path: Vec3[]; landed: boolean }>();
  for (let tick = 0; tick < d.durationTicks; tick++) {
    if (!sim.step().ok) return undefined;
    for (const p of sim.snapshot().particles) {
      let t = tracks.get(p.id);
      if (!t) {
        const burst = p.emission === 'burst' ? d.bursts.find(b => b.eventRandomKey === p.eventRandomKey && b.position) : undefined;
        const middle = burst?.position ?? (d.sourceTrack ? movingPointAt(d.sourceTrack, p.birthTick) : d.sourcePosition);
        t = { birth: p.position, born: p.birthTick, offset: p.position.map((v, i) => v - middle[i]) as Vec3, life: p.lifetimeTicks, path: [], landed: false };
        tracks.set(p.id, t);
      }
      // Roblox particles have no floor to bounce or rest on: only the flight before it can be copied.
      if (p.bounces) t.landed = true;
      if (!t.landed) t.path.push(p.position);
    }
  }
  const found = [...tracks.values()].filter(t => t.path.length > 2), every = Math.ceil(found.length / SAMPLE), all = found.filter((_, i) => i % every === 0);
  if (all.length < 8) return undefined;
  const lives = all.map(t => t.path.length).sort((a, b) => a - b), usual = lives[Math.floor(lives.length * 0.6)];
  const ages = Array.from({ length: AGES }, (_, i) => Math.max(1, Math.round((usual * (i + 1)) / AGES)));
  const full = all.filter(t => !t.landed), shares = full.map(t => Math.min(1, t.path.length / t.life)).sort((a, b) => a - b), share = shares[Math.floor(shares.length / 2)] ?? 1;
  const removed = d.operators.some(o => (o.kind === 'ground' && o.mode === 'kill') || (o.kind === 'attract' && o.killRadius > 0)) && share < CUT_SHORT;
  const at = (q: number) => { const l = full.map(t => t.path.length).sort((a, b) => a - b); return l[Math.floor((l.length - 1) * q)]; };
  const first = Math.min(...all.map(t => t.born)), span = Math.max(...all.map(t => t.born)) - first + 1;
  const count = Math.max(1, Math.min(Math.round(span / WAVE_TICKS), Math.floor(all.length / WAVE_LEAST)));
  return {
    waves: Array.from({ length: count }, (_, i) => Math.round(first + (span * (i + 0.5)) / count)),
    ages: ages.map(a => a * PARTICLE_DT), ...(removed ? { cut: { life: [at(0.1), at(0.9)], share } } : {}),
    particles: all.map(t => ({ offset: t.offset, wave: Math.min(count - 1, Math.floor(((t.born - first) / span) * count)), moves: ages.map(a => { const p = t.path[a]; return p && (p.map((v, i) => v - t.birth[i]) as Vec3); }) })),
  };
}

/** Where a launch puts the particles: the same births, evenly spread random numbers. */
function flown(f: Flights, l: Launch, planar: boolean): (Vec3 | undefined)[][] {
  const spread = (l.spread * Math.PI) / 180, axis = l.direction;
  const side: Vec3 = Math.abs(axis[1]) < 0.9 ? [axis[2], 0, -axis[0]] : [0, -axis[2], axis[1]];
  return f.particles.map((p, i) => {
    // Halton-like sequences: no noise in the error while the search moves.
    const u = (i * 0.754877666 + 0.5) % 1, v = (i * 0.569840291 + 0.5) % 1, w = (i * 0.438579021 + 0.5) % 1;
    let dir = axis;
    if (l.from !== 'direction') {
      const n = length(p.offset);
      const turn = u * 2 * Math.PI, z = 2 * v - 1, r = Math.sqrt(1 - z * z);
      const out: Vec3 = n > 1e-4 ? [p.offset[0] / n, p.offset[1] / n, p.offset[2] / n] : planar ? [Math.cos(turn), 0, Math.sin(turn)] : [r * Math.cos(turn), z, r * Math.sin(turn)];
      dir = l.from === 'outward' ? out : [-out[0], -out[1], -out[2]];
    }
    if (spread > 0) {
      const s = l.from === 'direction' ? side : (Math.abs(dir[1]) < 0.9 ? [dir[2], 0, -dir[0]] : [0, -dir[2], dir[1]]) as Vec3, n = length(s) || 1;
      const a: Vec3 = [s[0] / n, s[1] / n, s[2] / n], b: Vec3 = [dir[1] * a[2] - dir[2] * a[1], dir[2] * a[0] - dir[0] * a[2], dir[0] * a[1] - dir[1] * a[0]];
      const x = (2 * u - 1) * spread, y = (2 * v - 1) * spread, cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y);
      dir = [0, 1, 2].map(k => dir[k] * cx * cy + a[k] * sx * cy + b[k] * sy) as Vec3;
    }
    const speed = l.speed[0] + (l.speed[1] - l.speed[0]) * w;
    return f.ages.map((t, j) => {
      if (!p.moves[j]) return undefined;
      const g = l.drag > 1e-3 ? (1 - Math.exp(-l.drag * t)) / l.drag : t, h = l.drag > 1e-3 ? (t - g) / l.drag : (t * t) / 2;
      return [dir[0] * speed * g + l.pull[0] * h, dir[1] * speed * g + l.pull[1] * h, dir[2] * speed * g + l.pull[2] * h] as Vec3;
    });
  });
}

/** What a cloud looks like at each age: its middle, its width on each axis, and how far it opened from where it was born. */
function shape(f: Flights, moves: (Vec3 | undefined)[][]): number[][] {
  return f.ages.map((_, j) => {
    const mean = [0, 0, 0], square = [0, 0, 0], waves = f.waves.map(() => ({ n: 0, sum: [0, 0, 0] }));
    let n = 0, opened = 0;
    moves.forEach((m, i) => {
      const p = m[j], o = f.particles[i].offset, far = length(o);
      if (!p) return;
      const w = waves[f.particles[i].wave];
      n++; w.n++;
      for (let k = 0; k < 3; k++) { mean[k] += p[k]; w.sum[k] += p[k]; square[k] += p[k] * p[k]; }
      if (far > 1e-4) opened += (p[0] * o[0] + p[1] * o[1] + p[2] * o[2]) / far;
    });
    if (!n) return [0, 0, 0, 0, 0, 0, 0];
    return [...mean.map(v => v / n), ...square.map((v, k) => Math.sqrt(Math.max(0, (v - waves.reduce((s, w) => s + (w.n ? w.sum[k] ** 2 / w.n : 0), 0)) / n))), opened / n];
  });
}

/** Mean distance between two clouds' shapes, as a share of how far the real one travels. */
export function launchError(f: Flights, l: Launch, planar = false): number { return shapeError(f, shape(f, f.particles.map(p => p.moves)), l, planar); }
function shapeError(f: Flights, real: number[][], l: Launch, planar: boolean): number {
  const ours = shape(f, flown(f, l, planar));
  // Between metres (the wide end of a plume alone decided how narrow it starts) and shares of each age's travel (sparks
  // pulled in from rest never arrived).
  const sizes = real.map(r => Math.max(1e-6, r.reduce((s, v) => s + v * v, 0))), largest = Math.max(...sizes);
  let off = 0, all = 0;
  real.forEach((r, j) => {
    const weight = 1 / Math.sqrt(sizes[j] * largest);
    off += weight * r.reduce((s, v, k) => s + (v - ours[j][k]) ** 2, 0); all += weight * sizes[j];
  });
  return Math.sqrt(off / all);
}

/** Downhill simplex: 8 numbers, a smooth error. */
function descend(f: (x: number[]) => number, start: number[], step: number[], rounds: number): { x: number[]; y: number } {
  const simplex = [start, ...start.map((_, i) => start.map((v, k) => (k === i ? v + step[k] : v)))].map(x => ({ x, y: f(x) }));
  for (let n = 0; n < rounds; n++) {
    simplex.sort((a, b) => a.y - b.y);
    const worst = simplex[simplex.length - 1], middle = start.map((_, k) => simplex.slice(0, -1).reduce((s, p) => s + p.x[k], 0) / (simplex.length - 1));
    const at = (r: number) => { const x = middle.map((m, k) => m + (worst.x[k] - m) * r); return { x, y: f(x) }; };
    const mirrored = at(-1);
    if (mirrored.y < simplex[0].y) { const further = at(-2); simplex[simplex.length - 1] = further.y < mirrored.y ? further : mirrored; }
    else if (mirrored.y < simplex[simplex.length - 2].y) simplex[simplex.length - 1] = mirrored;
    else {
      const nearer = at(0.5);
      if (nearer.y < worst.y) simplex[simplex.length - 1] = nearer;
      else for (let i = 1; i < simplex.length; i++) { const x = simplex[i].x.map((v, k) => (v + simplex[0].x[k]) / 2); simplex[i] = { x, y: f(x) }; }
    }
  }
  return simplex.sort((a, b) => a.y - b.y)[0];
}

/** Keeps the search from trading a sideways pull against a drag that does the same: per share of the travel it would explain. */
const PLAIN_FIRST = 0.03;
/** A better launch must beat the plain translation by this much of the travelled distance, or that one stays. */
const WORTH_IT = 0.05;

/** `volume`: the emitter's shape, when particles can leave it outward or inward. */
export function fitLaunch(f: Flights, start: Launch, volume: 'ball' | 'disc' | undefined): { launch: Launch; error: number; before: number } {
  const real = shape(f, f.particles.map(p => p.moves)), planar = volume === 'disc', before = shapeError(f, real, start, planar);
  const last = real[real.length - 1], seconds = f.ages[f.ages.length - 1], far = Math.max(0.05, length(last), length(last.slice(3)));
  const drift = length(last) > 1e-3 ? (last.slice(0, 3).map(v => v / length(last)) as Vec3) : start.direction;
  let best = { launch: start, error: before };
  for (const from of volume ? (['direction', 'outward', 'inward'] as const) : (['direction'] as const)) {
    for (const direction of from === 'direction' ? [start.direction, drift] : [start.direction]) {
      const launch = (x: number[]): Launch => {
        const a = Math.abs(x[1]), b = Math.abs(x[2]);
        return { from, direction, spread: Math.min(180, Math.abs(x[0])), speed: [Math.max(0, a - b), a + b], drag: Math.min(12, Math.abs(x[3])), pull: [x[4], x[5], x[6]] };
      };
      const go = (at: number[]) => descend(x => shapeError(f, real, launch(x), planar) + PLAIN_FIRST * length([0, 1, 2].map(k => x[4 + k] - start.pull[k])) * seconds ** 2 / far, at, [40, far / seconds, far / seconds / 2, 1, far / seconds ** 2, far / seconds ** 2, far / seconds ** 2], 260);
      const middle = (start.speed[0] + start.speed[1]) / 2;
      // Twice: a simplex that has flattened out finds the rest of the way from a fresh one.
      const first = go([from === start.from ? start.spread : 20, middle || far / seconds, (start.speed[1] - start.speed[0]) / 2, start.drag, ...start.pull]), again = go(first.x);
      const error = shapeError(f, real, launch(again.x), planar);
      if (error < best.error) best = { launch: launch(again.x), error };
    }
  }
  return best.error < before - WORTH_IT ? { ...best, before } : { launch: start, error: before, before };
}

/** Swaying less than this (cosine between a wave's direction and the launch's) is not worth turning the emitter for. */
const STEADY = 0.995;
/** Per wave, the direction that carries its particles where the editor's went by the end of the usual life. Undefined: one direction does. */
export function wanderOf(f: Flights, l: Launch): [number, Vec3][] | undefined {
  if (l.from !== 'direction' || f.waves.length < 2) return undefined;
  const j = f.ages.length - 1, t = f.ages[j], fall = l.drag > 1e-3 ? (t - (1 - Math.exp(-l.drag * t)) / l.drag) / l.drag : (t * t) / 2;
  const track: [number, Vec3][] = [];
  f.waves.forEach((tick, w) => {
    const ends = f.particles.filter(p => p.wave === w).flatMap(p => (p.moves[j] ? [p.moves[j]!] : []));
    if (ends.length < WAVE_LEAST / 2) return;
    const d = [0, 1, 2].map(k => ends.reduce((s, m) => s + m[k], 0) / ends.length - l.pull[k] * fall) as Vec3, n = length(d);
    if (n > 1e-3) track.push([tick, d.map(v => v / n) as Vec3]);
  });
  return track.length > 1 && track.some(([, d]) => d[0] * l.direction[0] + d[1] * l.direction[1] + d[2] * l.direction[2] < STEADY) ? track : undefined;
}

/** Stretched sprites point where they fly: a swirl copied as a slow pull inward turned them into the rays of a star. */
export function headingMatch(f: Flights, l: Launch, planar = false): number {
  const ours = flown(f, l, planar);
  let sum = 0, n = 0;
  f.particles.forEach((p, i) => p.moves.forEach((to, j) => {
    const from = j ? p.moves[j - 1] : [0, 0, 0], a = ours[i][j], b = j ? ours[i][j - 1] : [0, 0, 0];
    if (!to || !from || !a || !b) return;
    const real = to.map((v, k) => v - from[k]), copy = a.map((v, k) => v - b[k]), size = length(real) * length(copy);
    if (size > 1e-9) { sum += Math.abs(real[0] * copy[0] + real[1] * copy[1] + real[2] * copy[2]) / size; n++; }
  }));
  return n ? sum / n : 1;
}
