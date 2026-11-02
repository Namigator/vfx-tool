// Stage 2 (Unity): exports each spec effect fresh, renders every tick in Unity (tools/unity-check.mjs, spec camera
// converted to Unity metres) and files the frames as work/video/unity/<name>/f########.png (frame N = tick N).
//   node tools/engine-video/render-unity.mjs [spec=work/compare/spec.json] [name-filter]
// Needs Unity Hub running (its licensing client holds the entitlement).
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [specPath = 'work/compare/spec.json', only] = process.argv.slice(2);
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const node = args => spawnSync(process.execPath, args, { encoding: 'utf8', stdio: 'inherit', env: { ...process.env, ...extraEnv } });
let extraEnv = {};
for (const e of spec) {
  if (only && !e.name.includes(only)) continue;
  const doc = JSON.parse(readFileSync(e.doc, 'utf8'));
  const pkg = resolve('work/video/unity-pkg', e.name);
  rmSync(pkg, { recursive: true, force: true });
  extraEnv = {};
  if (node(['--experimental-strip-types', '--no-warnings', 'tools/unity-export.mjs', e.doc, pkg]).status) { console.log(`${e.name}: export failed`); continue; }
  // Unity: origin at Source, Z flipped (left-handed).
  const s = doc.anchors.find(a => a.id === 'source').position;
  const u = p => [p[0] - s[0], p[1], -(p[2] - s[2])];
  extraEnv = { VFX_UNITY_CAM: [...u(e.camera.position), ...u(e.camera.target), e.camera.fov ?? 50].map(v => +v.toFixed(3)).join(',') };
  const ticks = Array.from({ length: doc.durationTicks + 1 }, (_, i) => i).join(',');
  const r = node(['tools/unity-check.mjs', pkg, ticks]);
  const effect = JSON.parse(readFileSync(join(pkg, 'effect.unity.json'), 'utf8')).name;
  const out = resolve('work/video/unity', e.name);
  rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
  let n = 0;
  for (let t = 0; t <= doc.durationTicks; t++) {
    const f = resolve('work/unity/frames', `${effect}-t${t}.png`);
    if (existsSync(f)) { copyFileSync(f, join(out, `f${String(t).padStart(8, '0')}.png`)); n++; }
  }
  console.log(`${e.name}: unity exit ${r.status}, ${n}/${doc.durationTicks + 1} frames`);
}
