// A small 3D model for the comparison scenes, as a user would import it: a paper lantern with a picture on its sides and a
// plain red roof (two materials, one texture). Interface: writeLantern(file) writes a .glb.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const pad4 = n => (n + 3) & ~3;
const normalOf = (a, b, c) => {
  const u = b.map((v, i) => v - a[i]), w = c.map((v, i) => v - a[i]), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
  return n.map(v => v / l);
};
/** Flat-shaded polygons (each a fan) -> attribute arrays. */
function flat(polygons) {
  const position = [], normal = [], uv = [];
  for (const { corners, uvs } of polygons) for (let i = 1; i + 1 < corners.length; i++) for (const k of [0, i, i + 1]) {
    position.push(...corners[k]); normal.push(...normalOf(corners[0], corners[i], corners[i + 1])); uv.push(...(uvs?.[k] ?? [0, 0]));
  }
  return { position, normal, uv };
}

export function writeLantern(file) {
  const w = 0.3, h = 0.4, top = 0.75, ring = [[-w, w], [w, w], [w, -w], [-w, -w]];
  const sides = flat(ring.map(([x, z], i) => { const [x2, z2] = ring[(i + 1) % 4]; return { corners: [[x, -h, z], [x2, -h, z2], [x2, h, z2], [x, h, z]], uvs: [[0, 1], [1, 1], [1, 0], [0, 0]] }; }));
  const wide = ring.map(p => p.map(v => v * 1.35)), roof = flat([...wide.map(([x, z], i) => { const [x2, z2] = wide[(i + 1) % 4]; return { corners: [[x, h, z], [x2, h, z2], [0, top, 0]] }; }), { corners: wide.map(([x, z]) => [x, h, z]).reverse() }]);
  const chunks = [], views = [], accessors = [];
  let offset = 0;
  const view = bytes => { views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length }); chunks.push(Buffer.concat([bytes, Buffer.alloc(pad4(bytes.length) - bytes.length)])); offset += pad4(bytes.length); return views.length - 1; };
  const floats = (values, type, size) => {
    const column = k => values.filter((_, i) => i % size === k);
    accessors.push({ bufferView: view(Buffer.from(new Float32Array(values).buffer)), componentType: 5126, count: values.length / size, type, min: Array.from({ length: size }, (_, k) => Math.min(...column(k))), max: Array.from({ length: size }, (_, k) => Math.max(...column(k))) });
    return accessors.length - 1;
  };
  const primitive = (g, material) => ({ attributes: { POSITION: floats(g.position, 'VEC3', 3), NORMAL: floats(g.normal, 'VEC3', 3), TEXCOORD_0: floats(g.uv, 'VEC2', 2) }, material });
  const primitives = [primitive(sides, 0), primitive(roof, 1)];
  const image = view(readFileSync('assets/sprites/paper-cloth.png'));
  const json = {
    asset: { version: '2.0', generator: 'tools/feature-grid/make-model.mjs' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.8 } }, { pbrMetallicRoughness: { baseColorFactor: [0.6, 0.03, 0.02, 1], metallicFactor: 0, roughnessFactor: 0.6 } }],
    textures: [{ source: 0 }], images: [{ bufferView: image, mimeType: 'image/png' }], accessors, bufferViews: views, buffers: [{ byteLength: offset }],
  };
  const text = Buffer.from(JSON.stringify(json)), js = Buffer.concat([text, Buffer.alloc(pad4(text.length) - text.length, 0x20)]), bin = Buffer.concat(chunks), head = Buffer.alloc(20), mid = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + js.length + bin.length, 8); head.writeUInt32LE(js.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
  mid.writeUInt32LE(bin.length, 0); mid.writeUInt32LE(0x004e4942, 4);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.concat([head, js, mid, bin]));
}
