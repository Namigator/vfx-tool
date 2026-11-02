// Stage 3: one review video per engine: for each spec effect, the editor (left) beside the engine (right), labelled,
// all effects back to back. Inputs come from the earlier stages:
//   editor  work/video/tool/<name>.mp4
//   engine  work/video/<engine>/<name>/f########.png (frame N = tick N) or work/video/<engine>/<name>.mp4
//   node tools/engine-video/compose.mjs <engine> [spec=work/compare/spec.json]  -> work/video/<engine>-vs-editor.mp4
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [engine, specPath = 'work/compare/spec.json'] = process.argv.slice(2);
if (!engine) { console.error('usage: compose.mjs <engine> [spec]'); process.exit(2); }
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const LABEL = { godot: 'Godot 4', unreal: 'Unreal Engine 5', unity: 'Unity 6', roblox: 'Roblox' }[engine] ?? engine;
const FONT = 'C\\:/Windows/Fonts/segoeuib.ttf';
const tmp = resolve('work/video/tmp', engine); mkdirSync(tmp, { recursive: true });
const ff = args => { const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { encoding: 'utf8' }); if (r.status) throw new Error(r.stderr); };
const text = (t, x, y, size) => `drawtext=fontfile='${FONT}':text='${t}':x=${x}:y=${y}:fontsize=${size}:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=8`;

const parts = [];
for (const e of spec) {
  const tool = resolve('work/video/tool', `${e.name}.mp4`);
  const frames = resolve('work/video', engine, e.name, 'f%08d.png'), clip = resolve('work/video', engine, `${e.name}.mp4`);
  // Frame sequences may start after tick 0 (Unity writes from tick 1); ffmpeg starts at the first one.
  const dir = resolve('work/video', engine, e.name);
  const first = existsSync(dir) ? readdirSync(dir).filter(f => /^f\d{8}\.png$/.test(f)).sort()[0] : undefined;
  const engineInput = existsSync(clip) ? ['-i', clip] : first ? ['-framerate', '60', '-start_number', String(Number(first.slice(1, 9))), '-i', frames] : null;
  if (!existsSync(tool) || !engineInput) { console.log(`${e.name}: skipped (missing ${existsSync(tool) ? engine : 'editor'} footage)`); continue; }
  const out = join(tmp, `${e.name}.mp4`);
  // Both sides scaled to 960x540, held on their last frame so the shorter one does not cut the pair short.
  ff(['-i', tool, ...engineInput, '-filter_complex',
    `[0:v]scale=960:540,setsar=1,fps=60,tpad=stop_mode=clone:stop_duration=1,${text('Editor', 16, 16, 28)}[a];` +
    `[1:v]scale=960:540,setsar=1,fps=60,tpad=stop_mode=clone:stop_duration=1,${text(LABEL, 16, 16, 28)}[b];` +
    `[a][b]hstack=inputs=2,${text(e.name.replace(/^Arcane/, 'Arcane '), '(w-text_w)/2', 'h-56', 30)}[v]`,
    '-map', '[v]', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-r', '60', out]);
  parts.push(out);
  console.log(`${e.name}: ok`);
}
if (!parts.length) { console.error('nothing to compose'); process.exit(1); }
const list = join(tmp, 'list.txt');
writeFileSync(list, parts.map(p => `file '${p.replace(/\\/g, '/')}'`).join('\n'));
const final = resolve('work/video', `${engine}-vs-editor.mp4`);
ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', final]);
console.log(`wrote ${final}`);
