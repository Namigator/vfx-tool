// Stage 1 (editor): writes MCP steps that render each spec effect from the editor as a 960x540 60 fps MP4 with the
// spec camera (dark background, glow on), then runs them. Needs the vite dev server on 127.0.0.1:5174.
//   node tools/engine-video/render-tool.mjs [spec=work/compare/spec.json]   -> work/video/tool/<name>.mp4
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const [specPath = 'work/compare/spec.json'] = process.argv.slice(2);
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
mkdirSync('work/video/tool', { recursive: true });
const steps = [];
for (const e of spec) {
  const id = JSON.parse(readFileSync(e.doc, 'utf8')).id;
  steps.push(['vfx_open_document', { path: e.doc }]);
  steps.push(['vfx_export_media', { docId: id, format: 'mp4', path: `work/video/tool/${e.name}.mp4`, width: 960, height: 540,
    fps: 60, background: 'dark', glow: true, floor: true, camera: e.camera }, true]);
}
writeFileSync('work/video/tool-steps.json', JSON.stringify(steps, null, 1));
const r = spawnSync(process.execPath, ['mcp/run-steps.mjs', 'work/video/tool-steps.json'], { encoding: 'utf8', stdio: 'inherit' });
process.exit(r.status ?? 1);
