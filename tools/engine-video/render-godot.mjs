// Stage 2 (Godot): renders every effect of a compare spec as a full-length frame sequence with Godot's Movie Maker.
//   node --experimental-strip-types tools/build-godot-compare.mjs work/video/godot-project work/compare/spec.json
//   node tools/engine-video/render-godot.mjs [spec=work/compare/spec.json] [project=work/video/godot-project]
// -> work/video/godot/<name>/f########.png, frame N = tick N, for the effect's whole duration (60 fps).
// The Godot window opens off-screen (-4000,0). Godot: VFX_GODOT, else the console build in the user's Downloads.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [specPath = 'work/compare/spec.json', projectDir = 'work/video/godot-project'] = process.argv.slice(2);
const GODOT = process.env.VFX_GODOT ?? 'C:/Users/itonk/Downloads/Godot_v4.6.2-stable_win64.exe/Godot_v4.6.2-stable_win64_console.exe';
if (!existsSync(GODOT)) { console.error(`render-godot: Godot not found at ${GODOT} (set VFX_GODOT).`); process.exit(2); }
const project = resolve(projectDir), spec = JSON.parse(readFileSync(specPath, 'utf8'));
const run = (args, ms) => spawnSync(GODOT, args, { encoding: 'utf8', timeout: ms });

run(['--headless', '--path', project, '--import'], 300_000);
for (const e of spec) {
  const ticks = JSON.parse(readFileSync(e.doc, 'utf8')).durationTicks;
  const out = resolve('work/video/godot', e.name);
  rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
  run(['--path', project, '--write-movie', join(out, 'f.png'), '--fixed-fps', '60', '--quit-after', String(ticks + 1),
    '--resolution', '960x540', '--position', '-4000,0', '--', e.name], 600_000);
  const n = readdirSync(out).filter(f => f.endsWith('.png')).length;
  console.log(`${e.name}: ${n} frames (effect ${ticks} ticks)`);
}
