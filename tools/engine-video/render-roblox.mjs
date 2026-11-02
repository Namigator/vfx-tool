// Stage 2 (Roblox): exports each spec effect fresh, records it playing in Roblox Studio with the spec camera
// (tools/roblox-fidelity.mjs: matched camera, sync flash) and cuts the recording from tick 0 for the effect's length
// -> work/video/roblox/<name>.mp4.
//   node tools/engine-video/render-roblox.mjs [spec=work/compare/spec.json] [name-filter]
// Studio records the primary monitor: nobody may use the PC while it runs (about 2 min per effect); any window that
// comes to the front spoils that recording. Needs the vite dev server, rojo, ffmpeg and Roblox Studio.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [specPath = 'work/compare/spec.json', only] = process.argv.slice(2);
const spec = JSON.parse(readFileSync(specPath, 'utf8')).filter(e => !only || e.name.includes(only));
const VIEW = '1330:748:282:208'; // roblox-fidelity's default crop of the maximised Studio game view
mkdirSync('work/video/roblox', { recursive: true });
const pairs = spec.map(e => `${e.name}=${e.doc}`);
spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'tools/export-roblox-docs.mjs', 'work/video/roblox-pkg', ...pairs], { stdio: 'inherit' });
for (const e of spec) {
  const doc = JSON.parse(readFileSync(e.doc, 'utf8')), out = resolve('work/video/roblox-rec', e.name);
  const model = resolve('work/video/roblox-pkg', `${e.name}.rbxmx`);
  if (!existsSync(model)) { console.log(`${e.name}: no export`); continue; }
  const r = spawnSync(process.execPath, ['tools/roblox-fidelity.mjs', '--doc', e.doc, '--model', model, '--ticks', String(doc.durationTicks - 1),
    '--cam', e.camera.position.join(','), '--look', e.camera.target.join(','), '--fov', String(e.camera.fov ?? 50), '--out', out], { encoding: 'utf8' });
  const metrics = join(out, 'metrics.json');
  if (r.status || !existsSync(metrics)) { console.log(`${e.name}: recording failed\n${(r.stderr || r.stdout).slice(-600)}`); continue; }
  const t0 = JSON.parse(readFileSync(metrics, 'utf8')).syncFrame;
  // Frame t0 of the 60 fps recording is tick 0.
  const cut = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', join(out, 'roblox.mp4'), '-vf',
    `select='between(n\\,${t0}\\,${t0 + doc.durationTicks})',setpts=N/60/TB,crop=${VIEW},scale=960:540`, '-r', '60',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', resolve('work/video/roblox', `${e.name}.mp4`)], { encoding: 'utf8' });
  console.log(`${e.name}: ${cut.status ? `cut failed ${cut.stderr}` : `ok (sync frame ${t0})`}`);
}
