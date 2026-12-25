// Makes the Library's moving pictures: one WebP sheet per ready-made component, drawn by the editor's own renderer.
// Writes public/library/<id>.webp and src/editor/libraryPreviews.json ({ id: { grid, source } }), where `source` is a
// hash of the effect that was drawn, so a changed component is noticed (tests/library-previews.test.ts).
// Needs the dev server (npm run dev) and Chrome or Edge.
// Usage: npm run previews [-- --all | <id> ...]   (default: only missing or changed ones)
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { chromeEval } from '../../mcp/chromeEval.ts';
import type { PreviewGrid } from '../../src/community/share.ts';
import { COMPONENT_TEMPLATES } from '../../src/graph/components.ts';
import { presetDocument } from '../../src/graph/presetDocument.ts';
import { previewSource, type LibraryPreviews } from './previewSource.ts';

const LIST = 'src/editor/libraryPreviews.json', OUT = 'public/library', WORK = 'work/library', AT_ONCE = 3;
const EDITOR = process.env.VFX_EDITOR_URL ?? 'http://127.0.0.1:5174/';
const CHROME = [process.env.VFX_CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find(p => p && existsSync(p));
if (!CHROME) throw new Error('No Chrome or Edge found; set VFX_CHROME to its executable path.');

const args = process.argv.slice(2), all = args.includes('--all'), ids = args.filter(a => !a.startsWith('--'));
const known: LibraryPreviews = existsSync(LIST) ? JSON.parse(readFileSync(LIST, 'utf8')) : {};
mkdirSync(OUT, { recursive: true });
mkdirSync(WORK, { recursive: true });

const todo = COMPONENT_TEMPLATES.filter(t => (ids.length ? ids.includes(t.id) : all || known[t.id]?.source !== previewSource(t) || !existsSync(`${OUT}/${t.id}.webp`)));
const failed: string[] = [];
const next = async (): Promise<void> => {
  const t = todo.shift();
  if (!t) return;
  try {
    writeFileSync(`${WORK}/${t.id}.json`, JSON.stringify(presetDocument(t, `preset-${t.id}`)));
    const r = await chromeEval<{ grid: PreviewGrid; base64: string }>({
      chrome: CHROME, url: new URL(`capture-media.html?doc=/${WORK}/${t.id}.json`, EDITOR).href, readyTitle: 'MEDIA READY',
      script: 'return await window.__vfxMedia.communityPreview();', gpu: true, timeoutMs: 180_000,
    });
    const webp = Buffer.from(r.base64, 'base64');
    writeFileSync(`${OUT}/${t.id}.webp`, webp);
    known[t.id] = { grid: r.grid, source: previewSource(t) };
    console.log(`${t.id}  ${r.grid.columns}x${r.grid.rows}  ${(webp.length / 1024).toFixed(0)} KB`);
  } catch (e) { failed.push(t.id); console.error(`FAILED ${t.id}: ${e instanceof Error ? e.message : e}`); }
  return next();
};
await Promise.all(Array.from({ length: AT_ONCE }, next));

const kept: LibraryPreviews = {};
for (const t of COMPONENT_TEMPLATES) if (known[t.id]) kept[t.id] = known[t.id];
for (const id of Object.keys(known)) if (!kept[id]) rmSync(`${OUT}/${id}.webp`, { force: true });
writeFileSync(LIST, `{\n${Object.entries(kept).map(([id, p]) => `  ${JSON.stringify(id)}: ${JSON.stringify(p)}`).join(',\n')}\n}\n`);
process.exit(failed.length ? 1 : 0);
