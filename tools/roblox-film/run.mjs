#!/usr/bin/env node
// Editor vs Roblox, several effects in one Studio run, while the PC stays usable (roblox-fidelity.mjs films the whole
// monitor instead, one effect per run).
//   node --experimental-strip-types tools/roblox-film/run.mjs <clips.json> [--out <clips.json folder>/out] [--editor http://127.0.0.1:5174] [--keep-film]
//   --keep-film: cut and lay out the last film again instead of filming
// clips.json: [{ name, doc | lab, cam: [x,y,z], look: [x,y,z] (editor metres; studs for a lab clip), ticks: [..], mood?: day|grass|dark, fov? }]
//   A `lab` clip runs that function of <clips.json folder>/Lab.luau instead of an effect; models/*.rbxmx there go along.
// Stages: build (docs -> models + place) | film.ps1 | cut.py | editor frames at the ticks the film caught | sheet.png.
// Needs: rojo, Roblox Studio, python with Pillow and numpy; the dev server and Chrome for the editor half.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { robloxEffectFrom } from '../../src/export/roblox/fromPlan.ts';
import { exportFiles } from '../../src/export/exportFiles.node.ts';
import { writeRbxmx } from '../../src/export/roblox/rbxmx.ts';
import { effectPlayerSource } from '../../src/export/roblox/playerSource.node.ts';
import { captureRun } from '../captureStatus.node.ts';

const ROOT = resolve(import.meta.dirname, '../..'), HERE = import.meta.dirname, args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i < 0 ? d : args[i + 1]; };
const clips = JSON.parse(readFileSync(args[0], 'utf8')), editor = opt('editor', 'http://127.0.0.1:5174');
const out = resolve(opt('out', join(ROOT, 'work/roblox-film', basename(dirname(resolve(args[0]))), 'out')));
const H = 420, ASPECT = 4 / 3, W = Math.round(H * ASPECT), S = 1 / 0.28;
const run = (cmd, a) => { const r = spawnSync(cmd, a, { encoding: 'utf8', maxBuffer: 1 << 28 }); if (r.status !== 0) throw new Error(`${cmd}: ${(r.stderr || r.stdout || '').slice(-900)}`); return r.stdout; };

// Node finds the Windows Store stub before a pyenv shim (a .bat); cmd runs `python` as the terminal does.
const pythonExe = process.env.PYTHON ?? run('cmd', ['/c', 'python', join(HERE, 'which-python.py')]).trim();
const python = a => run(pythonExe, a);

const place = join(out, 'place');
rmSync(place, { recursive: true, force: true });
mkdirSync(join(place, 'models'), { recursive: true });
copyFileSync(join(HERE, 'Stage.client.luau'), join(place, 'Stage.client.luau'));
const labFile = join(dirname(resolve(args[0])), 'Lab.luau'), labModels = join(dirname(labFile), 'models');
if (existsSync(labModels)) cpSync(labModels, join(place, 'models'), { recursive: true });
const staged = clips.map((c, i) => {
  const base = { name: c.name, mood: c.mood ?? 'day', fov: c.fov ?? 45, ticks: Math.max(...c.ticks) + 12 };
  if (c.lab) return { ...base, lab: c.lab, cam: c.cam, look: c.look };
  const doc = JSON.parse(readFileSync(resolve(ROOT, c.doc), 'utf8')), r = robloxEffectFrom(doc, exportFiles(doc, ROOT, dirname(resolve(ROOT, c.doc))).imported);
  if (!r.ok) throw new Error(`${c.name}: ${r.message}`);
  writeFileSync(join(place, 'models', `m${i + 1}.rbxmx`), writeRbxmx(r.value, { playerSource: effectPlayerSource() }));
  const source = doc.anchors.find(a => a.id === 'source')?.position ?? [0, 0, 0], studs = p => p.map((v, k) => (v - (k === 1 ? 0 : source[k])) * S);
  return { ...base, model: `m${i + 1}`, cam: studs(c.cam), look: studs(c.look) };
});
writeFileSync(join(place, 'Clips.json'), JSON.stringify(staged));
if (existsSync(labFile)) copyFileSync(labFile, join(place, 'Lab.luau'));
writeFileSync(join(place, 'default.project.json'), JSON.stringify({ name: 'VfxFilm', tree: {
  $className: 'DataModel',
  ReplicatedStorage: { Clips: { $path: 'Clips.json' }, Models: { $path: 'models' }, ...(existsSync(labFile) ? { Lab: { $path: 'Lab.luau' } } : {}) },
  Players: { $properties: { CharacterAutoLoads: false } },
  StarterPlayer: { StarterPlayerScripts: { Stage: { $path: 'Stage.client.luau' } } },
} }));
const rbxl = join(out, `VfxFilm-${basename(dirname(out))}.rbxl`);
run('rojo', ['build', join(place, 'default.project.json'), '-o', rbxl]);

const seconds = Math.ceil(staged.reduce((n, c) => n + c.ticks / 60 + 1, 25)), film = join(out, 'film'), cuts = join(out, 'roblox');
if (!args.includes('--keep-film')) console.log(run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(HERE, 'film.ps1'), '-Place', rbxl, '-Out', film, '-Seconds', String(seconds)]).trim());
rmSync(cuts, { recursive: true, force: true });
const caught = JSON.parse(python([join(HERE, 'cut.py'), film, cuts, String(ASPECT)]));

const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(existsSync);
const jobs = [], rows = [], slug = f => basename(f ?? '').split('.')[0], jobKey = c => [...c.cam, ...c.look, c.fov ?? 45].join('_');
clips.forEach((c, i) => {
  const have = caught[i + 1] ?? [];
  if (!have.length) { console.log(`no pictures of ${c.name}`); return; }
  const near = t => have.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a)), png = t => join(out, 'editor', `${slug(c.doc)}-${t}-${jobKey(c)}.png`);
  rows.push({ name: `${c.name} (${c.mood ?? 'day'})`, shots: c.ticks.map(t => ({ tick: near(t), roblox: join(cuts, `${i + 1}-${near(t)}.png`), editor: c.lab ? null : png(t) })) });
  // The editor has one room: clips of one effect in several Roblox moods share its pictures.
  if (!c.lab) for (const t of c.ticks) if (!jobs.some(j => j.png === png(t))) jobs.push({ png: png(t), tick: t, query: `doc=${encodeURIComponent('/' + c.doc)}&tick=${t}&cam=${c.cam.join(',')}&look=${c.look.join(',')}&fov=${c.fov ?? 45}` });
});
mkdirSync(join(out, 'editor'), { recursive: true });
// Each headless Chrome needs its own profile folder to run beside the others.
await Promise.all([0, 1, 2, 3].map(async n => {
  for (let j; (j = jobs.shift());) {
    rmSync(j.png, { force: true });
    // A Chrome beside three others now and then misses its time budget: once more, then it is a real failure.
    for (let attempt = 0; ; attempt++) {
      const capture = captureRun(ROOT, j.tick, editor);
      await new Promise(done => spawn(chrome, ['--headless=new', '--hide-scrollbars', `--user-data-dir=${join(out, `chrome${n}`)}`, `--window-size=${W},${H}`, '--virtual-time-budget=20000', `--screenshot=${j.png}`, `${editor}/capture.html?${j.query}&run=${capture.run}`], { timeout: 60_000, stdio: 'ignore' }).on('exit', done));
      try { capture.check(j.png); break; } catch (error) { if (attempt) throw error; }
    }
  }
}));
writeFileSync(join(out, 'rows.json'), JSON.stringify(rows));
python([join(HERE, 'sheet.py'), join(out, 'rows.json'), join(out, 'sheet.png')]);
console.log(join(out, 'sheet.png'));
