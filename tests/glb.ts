// A tiny 3D model file for tests.
/** Minimal GLB: one triangle (3 float3 positions) plus optional JSON overrides. */
export function glb(extra: Record<string, unknown> = {}): Uint8Array {
  const bin = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const json: Record<string, unknown> = {
    asset: { version: '2.0' }, buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0, ...extra,
  };
  let js = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (js.length % 4)) % 4;
  js = Uint8Array.from([...js, ...new Array(pad).fill(0x20)]);
  const total = 12 + 8 + js.length + 8 + 36, out = new Uint8Array(total), v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true); v.setUint32(4, 2, true); v.setUint32(8, total, true);
  v.setUint32(12, js.length, true); v.setUint32(16, 0x4e4f534a, true); out.set(js, 20);
  v.setUint32(20 + js.length, 36, true); v.setUint32(24 + js.length, 0x004e4942, true); out.set(new Uint8Array(bin.buffer), 28 + js.length);
  return out;
}
