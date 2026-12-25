// Builds the helper people add to their AI app (docs/connect-ai.md) and puts it beside the site's pages:
//   node --experimental-strip-types tools/build-bridge.mjs [outDir=dist]
//   <outDir>/mcp.tgz          what `npx -y <site>/mcp.tgz` runs
//   <outDir>/vfx-studio.mcpb  the same helper as a Claude Desktop extension
// The files that go into both stay in work/bridge/package, where the helper can also be run directly.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { zipSync } from 'fflate';
import { createEditorTools } from '../src/agent/editorTools.ts';
import { SITE_URL } from '../src/feedback.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url))), OUT = resolve(ROOT, process.argv[2] ?? 'dist'), PKG = join(ROOT, 'work', 'bridge', 'package');
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const description = 'Lets an AI app build game effects in the open VFX Studio browser tab.';

rmSync(PKG, { recursive: true, force: true });
mkdirSync(PKG, { recursive: true });
mkdirSync(OUT, { recursive: true });
const built = await build({
  configFile: false, root: ROOT, logLevel: 'warn', publicDir: false,
  ssr: { noExternal: true, target: 'node' },
  build: { ssr: join(ROOT, 'mcp/bridge/main.ts'), outDir: PKG, emptyOutDir: false, target: 'node20', minify: true, rollupOptions: { output: { entryFileNames: 'index.mjs' } } },
});

/** The licences of the open-source packages inside the bundle must travel with it. */
function licences() {
  const dirs = new Set(built.output.flatMap(o => Object.keys(o.modules ?? {})).flatMap(id => /^.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+/.exec(id)?.[0] ?? []));
  return [...dirs].sort().map(dir => {
    const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), file = readdirSync(dir).find(f => /^licen[cs]e/i.test(f));
    if (!file) throw new Error(`${p.name} has no licence file to include.`);
    return `${p.name} ${p.version} (${p.license})\n\n${readFileSync(join(dir, file), 'utf8').trim()}\n`;
  }).join(`\n${'-'.repeat(72)}\n\n`);
}

const json = v => `${JSON.stringify(v, null, 2)}\n`, text = s => new TextEncoder().encode(s);
const bundle = readFileSync(join(PKG, 'index.mjs'), 'utf8').replace(/^#!.*\n/, '');
const files = {
  'index.mjs': text(`#!/usr/bin/env node\n${bundle}`),
  'tools.json': text(JSON.stringify({ version, page: SITE_URL, tools: createEditorTools(/** @type {any} */ ({ userComponents: {} })).list })),
  'THIRD-PARTY.txt': text(licences()),
  'package.json': text(json({ name: 'vfx-studio-mcp', version, description, type: 'module', bin: { 'vfx-studio-mcp': 'index.mjs' }, engines: { node: '>=20' }, homepage: SITE_URL, license: 'UNLICENSED' })),
};
for (const [name, bytes] of Object.entries(files)) writeFileSync(join(PKG, name), bytes);

/** A tar entry (ustar). npm wants everything under package/. */
function tarEntry(name, bytes) {
  const h = Buffer.alloc(512), octal = (v, at, len) => h.write(v.toString(8).padStart(len - 1, '0'), at);
  h.write(`package/${name}`, 0); octal(0o755, 100, 8); octal(0, 108, 8); octal(0, 116, 8); octal(bytes.length, 124, 12); octal(0, 136, 12);
  h.fill(' ', 148, 156); h.write('0', 156); h.write('ustar\x0000', 257, 'latin1');
  octal(h.reduce((a, b) => a + b, 0), 148, 7);
  return Buffer.concat([h, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512)]);
}
writeFileSync(join(OUT, 'mcp.tgz'), gzipSync(Buffer.concat([...Object.entries(files).map(([n, b]) => tarEntry(n, b)), Buffer.alloc(1024)])));

const manifest = {
  manifest_version: '0.3', name: 'vfx-studio', display_name: 'VFX Studio', version, description,
  long_description: 'Ask for fire, lightning, spells or impacts. VFX Studio opens in your browser and Claude builds the effect there while you watch. Export to Roblox, Godot, Unity and Unreal.',
  author: { name: 'VFX Studio', url: SITE_URL }, homepage: SITE_URL,
  server: { type: 'node', entry_point: 'index.mjs', mcp_config: { command: 'node', args: ['${__dirname}/index.mjs'], env: {} } },
  tools_generated: true, compatibility: { platforms: ['win32', 'darwin', 'linux'], runtimes: { node: '>=20' } },
};
writeFileSync(join(OUT, 'vfx-studio.mcpb'), zipSync({ ...files, 'manifest.json': text(json(manifest)) }, { level: 9 }));
console.log(`Helper ${version}: ${join(OUT, 'mcp.tgz')} and vfx-studio.mcpb (${Math.round(files['index.mjs'].length / 1024)} KB of code)`);
