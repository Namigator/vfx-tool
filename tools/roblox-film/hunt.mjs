#!/usr/bin/env node
// Fault hunter: films many effects in Roblox Studio, renders the same ticks in the editor, and lists the effects whose
// pictures differ most (light, size, place, colour, missing or extra moments) plus every script error Studio logged.
//   node --experimental-strip-types tools/roblox-film/hunt.mjs <library | folder with .json effects> [--only a,b] [--per-film 27]
//     [--out work/roblox-film/hunt-<set>] [--editor http://127.0.0.1:5174] [--keep-editor] [--keep-film] [--light] [--server]
//   --keep-*: reuse that half of the last run.   --light: a light grey room, where smoke and shadow show.
//   --server: ribbons drawn as when a server Script plays the effect.
// Stages: effects.json | editor sheets (Chrome) | film + cut per batch (studio.mjs) | compare.py -> report.json, worst.png.
// Exit code 1 = something was flagged.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { chromeEval } from '../../mcp/chromeEval.ts';
import { effectsOf } from './effects.mjs';
import { buildPlace, cutFilm, filmPlace, python } from './studio.mjs';

const ROOT = resolve(import.meta.dirname, '../..'), args = process.argv.slice(2), set = args[0];
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : args[i + 1]; }, has = n => args.includes(`--${n}`);
const light = has('light'), editor = opt('editor', 'http://127.0.0.1:5174');
const out = resolve(ROOT, opt('out', `work/roblox-film/hunt-${basename(set)}${light ? '-light' : ''}`));
/** The film's clip code has 5 bits, its tick code 10. */
const perFilm = Math.min(31, Number(opt('per-film', '27'))), MAX_TICK = 1000;
/** The editor's pictures are rendered larger and scaled down: its hairlines come out dotted at film size. */
const SHOTS = 8, W = 320, H = 240, FINER = 3, AT_ONCE = 4;
mkdirSync(join(out, 'editor'), { recursive: true });

const effects = effectsOf(ROOT, set, join(out, 'docs'), opt('only', ''));

const chrome = [process.env.VFX_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p => p && existsSync(p));
const problems = [];
const half = e => join(out, 'editor', `${e.name}.json`);
const todo = effects.filter(e => !(has('keep-editor') && existsSync(half(e)) && existsSync(join(out, 'editor', `${e.name}-bare.png`))));
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let e; (e = todo.shift());) {
    const end = Math.min(e.duration, MAX_TICK), step = Math.max(1, Math.min(60, end / SHOTS));
    // Half a step in: the first tick of most effects is empty.
    const request = { format: 'spritesheet', width: W * FINER, height: H * FINER, startTick: Math.floor(step / 2), endTick: end, fps: Math.max(1, 60 / step), background: light ? 'light' : 'dusk', presentation: false, camera: 'fit' };
    try {
      // Also without its bloom, which Roblox particles never get: anything between the two is a fair copy.
      const [r, bare] = await chromeEval({ chrome, gpu: true, timeoutMs: 120_000, readyTitle: 'MEDIA READY', url: `${editor}/capture-media.html?doc=/${e.doc}`, script: `const q = ${JSON.stringify(request)}; return [await window.__vfxMedia.run(q), await window.__vfxMedia.run({ ...q, glow: false })];` });
      for (const [kind, one] of [['', r], ['-bare', bare]]) writeFileSync(join(out, 'editor', `${e.name}${kind}.png`), Buffer.from(one.files.find(f => f.mime === 'image/png').base64, 'base64'));
      writeFileSync(half(e), JSON.stringify({ ticks: r.ticks, camera: r.camera, columns: r.sidecar.columns }));
    } catch (error) { problems.push({ name: e.name, problem: `editor: ${error.message}` }); }
  }
}));

const rows = [];
const ready = effects.filter(e => existsSync(half(e))).map(e => ({ ...e, ...JSON.parse(readFileSync(half(e), 'utf8')) }));
for (let b = 0; b * perFilm < ready.length; b++) {
  const batch = ready.slice(b * perFilm, (b + 1) * perFilm), dir = join(out, `film${b}`, 'out');
  mkdirSync(dir, { recursive: true });
  const clips = batch.map(e => ({ name: e.name, doc: e.doc, cam: e.camera.position, look: e.camera.target, fov: e.camera.fov, ticks: e.ticks, mood: light ? 'light' : 'dusk' }));
  if (!has('keep-film') || !existsSync(join(dir, 'caught.json'))) {
    try {
      const log = filmPlace(dir, buildPlace(ROOT, clips, dir));
      writeFileSync(join(dir, 'film.log'), log);
      writeFileSync(join(dir, 'caught.json'), JSON.stringify(cutFilm(dir, W / H)));
    } catch (error) { problems.push({ name: `film ${b}`, problem: error.message }); continue; }
  }
  for (const line of readFileSync(join(dir, 'film.log'), 'utf8').split('\n')) if (/ERROR|attempt to|not a valid member|EffectPlayer/.test(line)) problems.push({ name: `film ${b}`, problem: line.trim() });
  const caught = JSON.parse(readFileSync(join(dir, 'caught.json'), 'utf8'));
  batch.forEach((e, i) => rows.push({ name: e.name, editor: join(out, 'editor', `${e.name}.png`), bare: join(out, 'editor', `${e.name}-bare.png`), columns: e.columns, ticks: e.ticks, seen: caught[i + 1] ?? [], roblox: join(dir, 'roblox', `${i + 1}-`) }));
}
writeFileSync(join(out, 'rows.json'), JSON.stringify({ width: W, height: H, finer: FINER, light, rows }));
console.log(python([join(import.meta.dirname, 'compare.py'), join(out, 'rows.json'), join(out, 'report.json'), join(out, 'worst.png')]).trim());
for (const p of problems) console.log(`PROBLEM ${p.name}: ${p.problem}`);
const flagged = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')).filter(r => r.flags.length).length;
console.log(`${flagged} of ${rows.length} flagged, ${problems.length} problems -> ${relative(ROOT, join(out, 'worst.png'))}`);
process.exitCode = flagged || problems.length ? 1 : 0;
