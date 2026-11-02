// Stage 2 (Unreal): exports each spec effect fresh, re-imports it into the Unreal lab project and renders every frame
// from tick 0 through Movie Render Queue (tools/unreal-check.mjs, VFX_UE_CAPTURE=mrq, editor stage) with the spec
// camera, then files the frames as work/video/unreal/<name>/f########.png (frame N = tick N).
//   node tools/engine-video/render-unreal.mjs [spec=work/compare/spec.json] [name-filter]
// The editor runs off-screen; a full set takes a while (about 2-4 min per effect).
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [specPath = 'work/compare/spec.json', only] = process.argv.slice(2);
const LAB = process.env.VFX_UE_PROJECT_DIR ?? 'F:/Dev2/UnrealVFXLab';
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const f1 = v => v.toFixed(1);
for (const e of spec) {
  if (only && !e.name.includes(only)) continue;
  const doc = JSON.parse(readFileSync(e.doc, 'utf8'));
  const name = e.name.toLowerCase(), pkg = resolve('work/video/unreal-pkg', name);
  rmSync(pkg, { recursive: true, force: true });
  if (spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'tools/unreal-export.mjs', e.doc, pkg], { encoding: 'utf8' }).status) {
    console.log(`${e.name}: export failed`); continue;
  }
  // Unreal world cm, actor at the Source, floor at Z 0; MRQ wants the horizontal FOV of a 16:9 frame.
  const src = doc.anchors.find(a => a.id === 'source').position;
  const ue = p => [p[0] - src[0], p[2] - src[2], p[1]].map(v => v * 100);
  const vfov = (e.camera.fov ?? 50) * Math.PI / 180, hfov = 2 * Math.atan(Math.tan(vfov / 2) * 16 / 9) * 180 / Math.PI;
  rmSync(join(LAB, 'Content/VFXStudio', name), { recursive: true, force: true });
  // Stale frames from the previous effect would pass for this one's when its capture fails (Helix, 2026-11-02).
  rmSync(resolve('work/unreal/cap/mrq'), { recursive: true, force: true });
  const r = spawnSync(process.execPath, ['tools/unreal-check.mjs', pkg, name], {
    encoding: 'utf8', timeout: 1_800_000,
    env: { ...process.env, VFX_UE_CAPTURE: 'mrq', VFX_LOOK: 'editor', VFX_UE_IMPORT_ARGS: '-VfxParticleTrails',
      VFX_UE_SECONDS: (doc.durationTicks / 60).toFixed(3), VFX_ACTOR_Z: f1(src[1] * 100), VFX_FLOOR_Z: '0',
      VFX_CAM_POS: ue(e.camera.position).map(f1).join(','), VFX_CAM_LOOK: ue(e.camera.target).map(f1).join(','), VFX_FOV: hfov.toFixed(2) },
  });
  const mrq = resolve('work/unreal/cap/mrq'), out = resolve('work/video/unreal', e.name);
  rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
  const pngs = existsSync(mrq) ? readdirSync(mrq).filter(f => /^f\.\d+\.png$/.test(f)) : [];
  for (const p of pngs) copyFileSync(join(mrq, p), join(out, `f${p.match(/\d+/)[0].padStart(8, '0')}.png`));
  console.log(`${e.name}: unreal-check exit ${r.status}, ${pngs.length}/${doc.durationTicks + 1} frames`);
  if (r.status) console.log(`${(r.stdout ?? '').split('\n').slice(-25).join('\n')}\n${(r.stderr ?? '').slice(-2000)}${r.error ? `\n${r.error.message}` : ''}`);
}
