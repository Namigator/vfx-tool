#!/usr/bin/env node
// Writes a Godot export package for an included component or a saved effect document (no MCP server needed):
//   node --experimental-strip-types tools/godot-export.mjs <component-id | doc.json> [outDir=work/godot/<component-id>]
// Then: node tools/godot-check.mjs <outDir> [seconds]
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { insertComponent } from '../src/graph/components.ts';
import { unrealEffectFrom } from '../src/export/unreal/fromPlan.ts';
import { exportFiles } from '../src/export/exportFiles.node.ts';
import { writeTextures } from './export-textures.mjs';
import { godotReadme, godotReportMarkdown, godotSceneFrom } from '../src/export/godot/scene.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const id = process.argv[2];
if (!id) { console.error('usage: node --experimental-strip-types tools/godot-export.mjs <component-id | doc.json> [outDir]'); process.exit(2); }
const out = resolve(process.argv[3] ?? join(ROOT, 'work', 'godot', id));
const doc = id.endsWith('.json') ? JSON.parse(readFileSync(id, 'utf8')) : { ...insertComponent(createBlankDocument(`godot-${id}`, id), id, undefined, { group: true }).doc, name: id };
const { imported, texture } = exportFiles(doc, ROOT, dirname(resolve(id)));
const r = unrealEffectFrom(doc, imported);
if (!r.ok) { console.error(r.message); process.exit(1); }
const g = godotSceneFrom(r.value);
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'Textures'), { recursive: true });
writeFileSync(join(out, `${g.name}.tscn`), g.tscn);
writeFileSync(join(out, 'README.md'), godotReadme(g));
writeFileSync(join(out, 'report.md'), godotReportMarkdown(g));
for (const f of g.files) { mkdirSync(dirname(join(out, f.path)), { recursive: true }); writeFileSync(join(out, f.path), f.text); }
writeTextures(join(out, 'Textures'), g.textures, t => texture(t, r.value.importedTextures));
console.log(`${out}: ${g.name}.tscn, ${r.value.emitters.length} emitters, ${r.value.ribbons.length} ribbon layers, ${r.value.lights.length} lights, ${g.files.length} extra file(s)`);
