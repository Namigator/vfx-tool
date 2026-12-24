// export/exportFiles.node.ts: what the command-line exporters and the MCP server read from disk for an engine export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMeshAsset } from '../src/assets/importMesh.ts';
import { exportFiles } from '../src/export/exportFiles.node.ts';
import { createBlankDocument } from '../src/graph/fixtures.ts';

const star = new Uint8Array(readFileSync('mcp/examples/assets/star.glb'));

test('an imported model next to the document reaches the export, a missing one is undefined', async () => {
  const r = await createMeshAsset(star, 'star.glb');
  assert.ok(r.ok);
  const doc = createBlankDocument();
  doc.assets.push(r.value.asset);
  const dir = mkdtempSync(join(tmpdir(), 'vfx-export-'));
  try {
    assert.equal(exportFiles(doc, '.', dir).imported(r.value.asset.sha256), undefined);
    mkdirSync(dirname(join(dir, r.value.path)), { recursive: true });
    writeFileSync(join(dir, r.value.path), star);
    assert.deepEqual(exportFiles(doc, '.', dir).imported(r.value.asset.sha256), star);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('included sprites come from the project folder', () => {
  const { texture } = exportFiles(createBlankDocument(), '.', '.');
  assert.deepEqual(texture('paper-cloth.png'), new Uint8Array(readFileSync('assets/sprites/paper-cloth.png')));
  assert.equal(texture('no-such-sprite.png'), undefined);
});
