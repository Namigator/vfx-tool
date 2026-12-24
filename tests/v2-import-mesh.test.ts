import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeshAsset, inspectGlb } from '../src/assets/importMesh.ts';
import { createBlankDocument } from '../src/graph/fixtures.ts';
import { validateDocument } from '../src/model/document.ts';
import { createRegistry } from '../src/graph/registry.ts';
import { glb } from './glb.ts';

test('GLB inspection: counts triangles; rejects cameras, lights, animation, external URIs and unsupported required extensions', () => {
  const ok = inspectGlb(glb());
  assert.ok(ok.ok && ok.value.triangles === 1 && ok.value.primitives === 1);
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ cameras: [{ type: 'perspective' }] }, /cameras/],
    [{ animations: [{ channels: [], samplers: [] }] }, /animations/],
    [{ extensionsUsed: ['KHR_lights_punctual'] }, /lights/],
    [{ buffers: [{ byteLength: 36, uri: 'mesh.bin' }] }, /external/],
    [{ extensionsRequired: ['KHR_draco_mesh_compression'] }, /KHR_draco_mesh_compression/],
  ];
  for (const [extra, re] of cases) { const r = inspectGlb(glb(extra)); assert.ok(!r.ok && re.test(r.message), JSON.stringify(extra)); }
  assert.ok(inspectGlb(glb({ extensionsRequired: ['KHR_materials_unlit'] })).ok, 'unlit is allowed');
  const big = inspectGlb(glb({ accessors: [{ bufferView: 0, componentType: 5126, count: 3 * 60_000, type: 'VEC3' }] }));
  assert.ok(!big.ok && /triangles/.test(big.message));
  assert.ok(!inspectGlb(new TextEncoder().encode('solid stl')).ok);
});

test('mesh asset: content-hash id, scale in the interpretation, valid in a document', async () => {
  const r = await createMeshAsset(glb(), 'rock.glb', 0.01);
  if (!r.ok) assert.fail(r.message);
  assert.equal(r.value.asset.kind, 'mesh');
  assert.equal(r.value.path, `assets/${r.value.asset.sha256}.glb`);
  const other = await createMeshAsset(glb(), 'rock.glb', 1);
  assert.ok(other.ok && other.value.asset.id !== r.value.asset.id && other.value.asset.sha256 === r.value.asset.sha256);
  const v = validateDocument({ ...createBlankDocument(), assets: [r.value.asset] }, { registry: createRegistry() });
  assert.ok(v.ok, JSON.stringify(!v.ok && v.errors));
});
