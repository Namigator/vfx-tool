// The Studio half of the film tools (run.mjs, hunt.mjs): clips -> place with the exported models -> film -> pictures per tick.
//   buildPlace(root, clips, out, labDir, script?) -> staged clips; writes <out>/VfxFilm-*.rbxl
//   filmPlace(out, staged) -> the film script's log; writes <out>/film/*.jpg
//   runPlace(out, seconds, film.ps1 switches) -> the same for at most `seconds`
//   cutFilm(out, aspect) -> { clip number (from 1): [ticks] }; writes <out>/roblox/<clip>-<tick>.png
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { robloxEffectFrom } from '../../src/export/roblox/fromPlan.ts';
import { exportFiles } from '../../src/export/exportFiles.node.ts';
import { writeRbxmx } from '../../src/export/roblox/rbxmx.ts';
import { effectPlayerSource } from '../../src/export/roblox/playerSource.node.ts';

const HERE = import.meta.dirname, STUDS = 1 / 0.28;
// Read once: a hunt builds its places minutes apart, and an edit in between filmed two different players.
// --server: the player draws as it does in a server Script, where it knows no camera (the film still runs on the client).
const PLAYER = effectPlayerSource().replaceAll('RunService:IsClient()', process.argv.includes('--server') ? 'false' : 'RunService:IsClient()'), SCRIPTS = Object.fromEntries(['Stage.client.luau', 'Fuzz.client.luau'].map(f => [f, readFileSync(join(HERE, f))]));
/** Ticks filmed after the last one asked for. */
const TAIL = 12;
const run = (cmd, a) => { const r = spawnSync(cmd, a, { encoding: 'utf8', maxBuffer: 1 << 28 }); if (r.status !== 0) throw new Error(`${cmd}: ${`${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim().slice(-1500)}`); return r.stdout; };

// Node finds the Windows Store stub before a pyenv shim (a .bat); cmd runs `python` as the terminal does.
let pythonExe;
export const python = a => run(pythonExe ??= process.env.PYTHON ?? run('cmd', ['/c', 'python', join(HERE, 'which-python.py')]).trim(), a);

const placeFile = out => join(out, `VfxFilm-${basename(dirname(out))}.rbxl`);

export function buildPlace(root, clips, out, labDir, script = 'Stage.client.luau') {
  const place = join(out, 'place');
  rmSync(place, { recursive: true, force: true });
  mkdirSync(join(place, 'models'), { recursive: true });
  writeFileSync(join(place, 'Stage.client.luau'), SCRIPTS[script]);
  const lab = labDir && join(labDir, 'Lab.luau'), server = labDir && join(labDir, 'Server.server.luau'), labModels = labDir && join(labDir, 'models');
  if (labModels && existsSync(labModels)) cpSync(labModels, join(place, 'models'), { recursive: true });
  const staged = clips.map((c, i) => {
    const base = { name: c.name, mood: c.mood ?? 'day', fov: c.fov ?? 45, ticks: Math.max(...c.ticks) + TAIL };
    if (c.lab) return { ...base, lab: c.lab, cam: c.cam, look: c.look };
    const file = resolve(root, c.doc), doc = JSON.parse(readFileSync(file, 'utf8')), r = robloxEffectFrom(doc, exportFiles(doc, root, dirname(file)).imported);
    if (!r.ok) throw new Error(`${c.name}: ${r.message}`);
    writeFileSync(join(place, 'models', `m${i + 1}.rbxmx`), writeRbxmx(r.value, { playerSource: PLAYER }));
    const source = doc.anchors.find(a => a.id === 'source')?.position ?? [0, 0, 0], studs = p => p.map((v, k) => (v - (k === 1 ? 0 : source[k])) * STUDS);
    return { ...base, model: `m${i + 1}`, cam: studs(c.cam), look: studs(c.look) };
  });
  writeFileSync(join(place, 'Clips.json'), JSON.stringify(staged));
  const extra = (file, name) => file && existsSync(file) ? (copyFileSync(file, join(place, name)), true) : false;
  writeFileSync(join(place, 'default.project.json'), JSON.stringify({ name: 'VfxFilm', tree: {
    $className: 'DataModel',
    ReplicatedStorage: { VfxFilmPlace: { $className: 'Folder' }, Clips: { $path: 'Clips.json' }, Models: { $path: 'models' }, ...(extra(lab, 'Lab.luau') ? { Lab: { $path: 'Lab.luau' } } : {}) },
    ...(extra(server, 'Server.server.luau') ? { ServerScriptService: { LabServer: { $path: 'Server.server.luau' } } } : {}),
    Players: { $properties: { CharacterAutoLoads: false } },
    StarterPlayer: { StarterPlayerScripts: { Stage: { $path: 'Stage.client.luau' } } },
  } }));
  run('rojo', ['build', join(place, 'default.project.json'), '-o', placeFile(out)]);
  return staged;
}

export const filmPlace = (out, staged) => runPlace(out, Math.ceil(staged.reduce((n, c) => n + c.ticks / 60 + 1, 25)));

export function runPlace(out, seconds, switches = []) {
  return run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(HERE, 'film.ps1'), '-Place', placeFile(out), '-Out', join(out, 'film'), '-Seconds', String(seconds), ...switches]).trim();
}

export function cutFilm(out, aspect) {
  const cuts = join(out, 'roblox');
  rmSync(cuts, { recursive: true, force: true });
  return JSON.parse(python([join(HERE, 'cut.py'), join(out, 'film'), cuts, String(aspect)]));
}
