// The shape, colours and pictures inside a GLB, read without three.js so exporters can run anywhere (the preview uses
// three's GLTFLoader). In: bytes that passed importMesh.inspectGlb. Out: plain triangles placed as in the file's scene, in
// file units, one part per picture (surfaces without one share a part), and the embedded picture files.
type Json = Record<string, unknown>;
type M4 = number[]; // column-major

/** Three numbers per vertex (uv: two, from the bottom left), three vertices per triangle. `colors` are linear RGB. */
export type GlbPart = { positions: number[]; normals: number[]; uvs: number[]; colors: number[]; picture?: number };
export type GlbPicture = { mime: string; bytes: Uint8Array };
export type GlbModel = { parts: GlbPart[]; pictures: GlbPicture[] };

const arr = (v: unknown): Json[] => (Array.isArray(v) ? v as Json[] : []);
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const FULL: Record<number, number> = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

const mul = (a: M4, b: M4): M4 => Array.from({ length: 16 }, (_, i) => { const c = i >> 2, r = i & 3; return a[r] * b[c * 4] + a[r + 4] * b[c * 4 + 1] + a[r + 8] * b[c * 4 + 2] + a[r + 12] * b[c * 4 + 3]; });
function localMatrix(n: Json): M4 {
  if (Array.isArray(n.matrix)) return n.matrix as number[];
  const [x, y, z, w] = (n.rotation as number[]) ?? [0, 0, 0, 1], [sx, sy, sz] = (n.scale as number[]) ?? [1, 1, 1], [tx, ty, tz] = (n.translation as number[]) ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

export function readGlb(b: Uint8Array): GlbModel | undefined {
  try { return read(b); } catch { return undefined; }
}

function read(b: Uint8Array): GlbModel {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength), jsonLength = view.getUint32(12, true);
  const g = JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + jsonLength))) as Json;
  const bin = 20 + jsonLength + 8, views = arr(g.bufferViews), accessors = arr(g.accessors);

  const slice = (index: number): Uint8Array => { const v = views[index], at = bin + Number(v.byteOffset ?? 0); return b.subarray(at, at + Number(v.byteLength)); };
  function values(index: number): { n: number; width: number; at: (i: number, k: number) => number } {
    const a = accessors[index], width = WIDTH[a.type as string], type = a.componentType as number, n = Number(a.count);
    if (a.sparse || a.bufferView === undefined) throw new Error('sparse data');
    const v = views[a.bufferView as number], start = bin + Number(v.byteOffset ?? 0) + Number(a.byteOffset ?? 0), stride = Number(v.byteStride ?? 0) || width * BYTES[type], full = a.normalized ? FULL[type] : 1;
    const get = type === 5126 ? (o: number) => view.getFloat32(o, true) : type === 5125 ? (o: number) => view.getUint32(o, true) : type === 5123 ? (o: number) => view.getUint16(o, true)
      : type === 5122 ? (o: number) => view.getInt16(o, true) : type === 5121 ? (o: number) => view.getUint8(o) : (o: number) => view.getInt8(o);
    return { n, width, at: (i, k) => get(start + i * stride + k * BYTES[type]) / full };
  }

  const pictures: GlbPicture[] = arr(g.images).map(im => ({ mime: String(im.mimeType ?? 'image/png'), bytes: slice(im.bufferView as number) }));
  const materials = arr(g.materials), textures = arr(g.textures), parts = new Map<number, GlbPart>();

  function primitive(p: Json, m: M4): void {
    const at = p.attributes as Record<string, number>, pos = values(at.POSITION), nor = at.NORMAL === undefined ? undefined : values(at.NORMAL), uv = at.TEXCOORD_0 === undefined ? undefined : values(at.TEXCOORD_0), col = at.COLOR_0 === undefined ? undefined : values(at.COLOR_0);
    const pbr = (p.material === undefined ? {} : materials[p.material as number].pbrMetallicRoughness ?? {}) as Json, base = (pbr.baseColorFactor as number[]) ?? [1, 1, 1, 1];
    const tex = (pbr.baseColorTexture as Json | undefined)?.index as number | undefined, picture = tex === undefined || !uv ? undefined : textures[tex].source as number | undefined;
    const key = picture ?? -1, part = parts.get(key) ?? { positions: [], normals: [], uvs: [], colors: [], ...(picture === undefined ? {} : { picture }) };
    parts.set(key, part);
    const ix = p.indices === undefined ? undefined : values(p.indices as number), count = ix ? ix.n : pos.n, corner = (i: number) => (ix ? ix.at(i, 0) : i), mode = p.mode ?? 4;
    const tris: [number, number, number][] = [];
    if (mode === 5) for (let i = 0; i + 2 < count; i++) tris.push(i % 2 ? [corner(i + 1), corner(i), corner(i + 2)] : [corner(i), corner(i + 1), corner(i + 2)]);
    else if (mode === 6) for (let i = 1; i + 1 < count; i++) tris.push([corner(0), corner(i), corner(i + 1)]);
    else for (let i = 0; i + 2 < count; i += 3) tris.push([corner(i), corner(i + 1), corner(i + 2)]);
    // Normals turn with the cofactors of the matrix, which also holds for uneven scaling. A mirrored node flips its triangles.
    const c = [m[5] * m[10] - m[6] * m[9], m[6] * m[8] - m[4] * m[10], m[4] * m[9] - m[5] * m[8], m[2] * m[9] - m[1] * m[10], m[0] * m[10] - m[2] * m[8], m[1] * m[8] - m[0] * m[9], m[1] * m[6] - m[2] * m[5], m[2] * m[4] - m[0] * m[6], m[0] * m[5] - m[1] * m[4]];
    const mirrored = m[0] * c[0] + m[1] * c[1] + m[2] * c[2] < 0 ? -1 : 1;
    for (const t of tris) {
      const tri = mirrored < 0 ? [t[0], t[2], t[1]] : t, q = tri.map(i => { const x = pos.at(i, 0), y = pos.at(i, 1), z = pos.at(i, 2); return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]; });
      const e = [0, 1, 2].map(k => q[1][k] - q[0][k]), f = [0, 1, 2].map(k => q[2][k] - q[0][k]), flat = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
      tri.forEach((i, k) => {
        const n = nor ? [0, 1, 2].map(r => mirrored * (c[r] * nor.at(i, 0) + c[r + 3] * nor.at(i, 1) + c[r + 6] * nor.at(i, 2))) : flat, l = Math.hypot(n[0], n[1], n[2]) || 1;
        part.positions.push(q[k][0], q[k][1], q[k][2]);
        part.normals.push(n[0] / l, n[1] / l, n[2] / l);
        part.uvs.push(uv ? uv.at(i, 0) : 0, uv ? 1 - uv.at(i, 1) : 0);
        for (let r = 0; r < 3; r++) part.colors.push(base[r] * (col ? col.at(i, r) : 1));
      });
    }
  }

  const nodes = arr(g.nodes), meshes = arr(g.meshes), scene = arr(g.scenes)[Number(g.scene ?? 0)];
  const visit = (index: number, parent: M4): void => {
    const n = nodes[index], m = mul(parent, localMatrix(n));
    if (n.mesh !== undefined) for (const p of arr(meshes[n.mesh as number].primitives)) primitive(p, m);
    for (const child of (n.children as number[]) ?? []) visit(child, m);
  };
  const identity: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const root of (scene?.nodes as number[]) ?? nodes.map((_, i) => i)) visit(root, identity);
  return { parts: [...parts.values()], pictures };
}
