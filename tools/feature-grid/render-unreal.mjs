#!/usr/bin/env node
// Feature grid stage 2 (Unreal): exports every case as an Unreal package (work/feature-grid/unreal-pkg/<id>/, report.json
// = the IR report), then imports + renders them in groups, one editor start per group, with Movie Render Queue
// (tools/unreal-capture-mrq.py: fixed 1/60 s, editor look) and the grid camera -> work/feature-grid/unreal/<id>.png.
//   node --experimental-strip-types tools/feature-grid/render-unreal.mjs [id-filter]    FG_RESUME=1 skips cases already rendered
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { unrealEffectFrom } from '../../src/export/unreal/fromPlan.ts';
import { exportFiles } from '../../src/export/exportFiles.node.ts';
import { runEditor } from '../unreal-editor.mjs';
import { presentTextures } from '../export-textures.mjs';
import { buildUnrealPackage } from '../../src/export/unreal/package.ts';
import { CAMERA, CASES, DEFAULT_TICK, STAGE } from './cases.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const G = join(ROOT, 'work/feature-grid');
const LAB = process.env.VFX_UE_TEST_PROJECT ? resolve(process.env.VFX_UE_TEST_PROJECT, '..') : 'F:/Dev2/UnrealVFXLab';
const only = process.argv[2];
const GROUP = 12; // a crash loses the rest of its group

// Tool metres -> Unreal world cm with the actor at the Source and the floor at Z 0: ue = (x - sx, z - sz, y) * 100.
const s = STAGE.source, ue = p => [p[0] - s[0], p[2] - s[2], p[1]].map(v => (v * 100).toFixed(1)).join(',');
const vfov = CAMERA.fov * Math.PI / 180, hfov = (2 * Math.atan(Math.tan(vfov / 2) * 16 / 9) * 180 / Math.PI).toFixed(2);
mkdirSync(join(G, 'unreal'), { recursive: true });
const jobs = [];
for (const c of CASES) {
  if (only && !only.split(',').some(x => c.id.includes(x))) continue;
  const doc = join(G, 'docs', `${c.id}.json`), dst = join(G, 'unreal', `${c.id}.png`);
  if (!existsSync(doc)) { console.log(`skip ${c.id} (no doc)`); continue; }
  if (process.env.FG_RESUME && existsSync(dst)) { console.log(`have ${c.id}`); continue; }
  const name = `fg_${c.id.replace(/-/g, '_')}`, pkg = join(G, 'unreal-pkg', name);
  rmSync(pkg, { recursive: true, force: true }); mkdirSync(join(pkg, 'Textures'), { recursive: true });
  // The importer fails on a system with no sprite emitter: the empty plate is the point case with every particle invisible.
  const d = JSON.parse(readFileSync(c.id === 'empty' ? join(G, 'docs', 'shape-point.json') : doc, 'utf8')), { imported, texture } = exportFiles(d, ROOT, join(G, 'docs')), r = unrealEffectFrom(d, imported);
  if (c.id === 'empty' && r.ok) for (const e of r.value.emitters) e.opacityOverLife = e.opacityOverLife.map(k => ({ ...k, v: 0 }));
  // report.json lives at unreal-pkg/<id>/ for the scorer; the package itself at unreal-pkg/<name>/.
  const rdir = join(G, 'unreal-pkg', c.id); mkdirSync(rdir, { recursive: true });
  if (!r.ok) { writeFileSync(join(rdir, 'report.json'), JSON.stringify({ exportError: r.message })); console.log(`EXPORT FAIL ${c.id}`); continue; }
  writeFileSync(join(rdir, 'report.json'), JSON.stringify({ report: r.value.report }));
  const bytes = presentTextures(r.value.textures, t => texture(t, r.value.importedTextures));
  for (const f of buildUnrealPackage(r.value, bytes)) { mkdirSync(join(pkg, f.path, ".."), { recursive: true }); writeFileSync(join(pkg, f.path), f.bytes); }
  if (!process.env.FG_SKIP_IMPORT) rmSync(join(LAB, 'Content/VFXStudio', name), { recursive: true, force: true });
  const tick = c.tick ?? DEFAULT_TICK, dest = `/Game/VFXStudio/${name}`, frames = join(G, 'unreal-frames', c.id);
  rmSync(dst, { force: true }); rmSync(frames, { recursive: true, force: true });
  // FG_SKIP_IMPORT=1 renders what an earlier run imported (stage or camera changes only).
  jobs.push({ id: c.id, dst, tick, ...(process.env.FG_SKIP_IMPORT ? {} : { package: pkg, dest }), system: `${dest}/NS_${r.value.name.replace(/[^A-Za-z0-9_]/g, '_')}`, seconds: tick / 60, frames });
}
// One editor start imports and renders a group: starting it takes longer (5+ minutes on a busy PC) than a scene does.
let bad = 0;
for (let i = 0; i < jobs.length; i += GROUP) {
  const group = jobs.slice(i, i + GROUP), list = join(G, 'unreal-jobs.json'), t0 = Date.now();
  writeFileSync(list, JSON.stringify(group));
  const run = runEditor(join(ROOT, 'tools/unreal-capture-mrq.py'), {
    VFX_JOBS: list, VFX_LOOK: 'editor', VFX_ACTOR_Z: (s[1] * 100).toFixed(1), VFX_FLOOR_Z: '0', VFX_CAM_POS: ue(CAMERA.position), VFX_CAM_LOOK: ue(CAMERA.target), VFX_FOV: hfov,
  }, (15 + 5 * group.length) * 60_000);
  for (const j of group) {
    const last = existsSync(j.frames) ? readdirSync(j.frames).filter(f => f.endsWith('.png')).sort().at(-1) : undefined;
    if (last && Number(last.match(/(\d+)\.png$/)[1]) >= j.tick) { copyFileSync(join(j.frames, last), j.dst); console.log(`ok   ${j.id} t${j.tick}`); }
    else { bad++; console.log(`FAIL ${j.id}: no picture (editor exit ${run.status}); see VFXCAP lines in the test project's Saved/Logs`); }
  }
  console.log(`${group.length} scenes in ${Math.round((Date.now() - t0) / 1000)} s`);
}
process.exit(bad ? 1 : 0);
