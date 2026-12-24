#!/usr/bin/env node
// Feature grid stage 1: builds every case in tools/feature-grid/cases.mjs through the MCP server (same calls an agent
// makes) and saves work/feature-grid/docs/<id>.json. A case whose steps fail is reported and skipped; the rest go on.
//   node tools/feature-grid/build-docs.mjs [id-filter]
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CASES, MODEL, stepsFor } from './cases.mjs';
import { writeLantern } from './make-model.mjs';

const only = process.argv[2];
mkdirSync('work/feature-grid/docs', { recursive: true });
writeLantern(MODEL);
const c = new Client({ name: 'feature-grid', version: '0' });
await c.connect(new StdioClientTransport({ command: 'node', args: ['--experimental-strip-types', '--no-warnings', 'mcp/vfx-mcp.ts'] }));
/** Imported files go next to the saved scene, where every loader looks for them. */
const bringAssets = file => {
  for (const { source } of JSON.parse(readFileSync(file, 'utf8')).assets) if (source.kind === 'bundle') {
    const to = join(dirname(file), source.path);
    mkdirSync(dirname(to), { recursive: true }); copyFileSync(join('work/mcp', source.path), to);
  }
};
const failed = {};
for (const fc of CASES) {
  if (only && !only.split(',').some(x => fc.id.includes(x))) continue;
  for (const [name, args] of stepsFor(fc)) {
    const r = await c.callTool({ name, arguments: args });
    if (r.isError) { failed[fc.id] = `${name} ${JSON.stringify(args).slice(0, 160)}: ${r.content.map(x => x.text).join(' ').slice(0, 300)}`; break; }
  }
  if (!failed[fc.id]) bringAssets(`work/feature-grid/docs/${fc.id}.json`);
  console.log(`${failed[fc.id] ? 'FAIL' : 'ok  '} ${fc.id}${failed[fc.id] ? ' - ' + failed[fc.id] : ''}`);
}
await c.close();
writeFileSync('work/feature-grid/build-failures.json', JSON.stringify(failed, null, 1));
process.exit(Object.keys(failed).length ? 1 : 0);
