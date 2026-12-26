#!/usr/bin/env node
// Option hunter: exports many effects and plays each in Roblox Studio in every way a game can ask for (Fuzz.client.luau).
//   node --experimental-strip-types tools/roblox-film/fuzz.mjs <library | folder with .json effects> [--only a,b] [--seconds 280]
// Prints one line per fault; exit code 1 = faults were found or the run did not finish.
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { effectsOf } from './effects.mjs';
import { buildPlace, runPlace } from './studio.mjs';

const ROOT = resolve(import.meta.dirname, '../..'), args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : args[i + 1]; };
const out = join(ROOT, 'work/roblox-film', `fuzz-${basename(args[0])}`, 'out');
mkdirSync(out, { recursive: true });
const effects = effectsOf(ROOT, args[0], join(out, 'docs'), opt('only', ''));
buildPlace(ROOT, effects.map(e => ({ name: e.name, doc: e.doc, cam: [0, 5, 20], look: [0, 0, 0], ticks: [0] })), out, null, 'Fuzz.client.luau');
const log = runPlace(out, Number(opt('seconds', '280')), ['-LogOnly']).replace(/\bm(\d+)\b/g, (m, i) => effects[i - 1]?.name ?? m);
writeFileSync(join(out, 'fuzz.log'), log);
const lines = log.split('\n').filter(l => /\[FILM\]|attempt to|not a valid/.test(l)).map(l => l.replace(/^.*?\[FILM\]/, '[FILM]').trim());
console.log(lines.join('\n') || log);
process.exitCode = /DONE \d+ models, 0 faults/.test(log) ? 0 : 1;
