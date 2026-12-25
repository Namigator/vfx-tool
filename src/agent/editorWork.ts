// The parts of the outside-AI tools that need a browser: the bundled guide, rendering, and files in and out.
import type { AssetReference, EffectDocumentV2 } from '../model/types.ts';
import type { MediaRequest } from '../export/media/render.ts';
import { loadSounds as fetchSounds } from '../audio/sampleLoader.ts';
import { createTextureAsset } from '../assets/importTexture.ts';
import { createMeshAsset } from '../assets/importMesh.ts';
import { registerAssetUrl } from '../assets/assetUrls.ts';
import { putAssetBytes } from '../model/assetStore.ts';
import { documentFileName } from '../model/persistence.ts';
import { jsonExportWarning } from '../model/packBuiltins.ts';
import { fromBase64, toBase64 } from '../model/base64.ts';
import { encodePngRgba } from '../export/media/png.ts';
import { renderFrames, type FrameOptions } from '../export/media/frames.ts';
import { exportPack, stagePack, storePackFiles } from '../editor/packFiles.ts';
import { createGuide, type GuideQuery } from './guide.ts';
import { describeFrameStats, grid, rgbaFrameStats } from './pictures.ts';
import type { Content } from './documentTools.ts';
import type { EditorResult } from './editorTools.ts';
import type { FileIn, FileOut } from './protocol.ts';

export const bytesOf = (f: FileIn) => fromBase64(f.base64);
export const loadSounds = (ids: string[]) => fetchSounds(ids);

const text = (t: string): Content => ({ type: 'text', text: t });
const png = (rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Content => ({ type: 'image', data: toBase64(encodePngRgba(rgba, w, h)), mimeType: 'image/png' });

let guideReady: Promise<ReturnType<typeof createGuide>> | null = null;
export async function guide(q: GuideQuery): Promise<string> {
  guideReady ??= (async () => {
    const modules = import.meta.glob('../../docs/ai-guide/**/*.md', { query: '?raw', import: 'default' });
    const files = new Map(await Promise.all(Object.entries(modules).map(async ([path, load]) => [path.replace(/^.*docs\/ai-guide\//, ''), String(await load()).replace(/\r\n/g, '\n')] as const)));
    return createGuide({ read: rel => files.get(rel), recipes: () => [...files.keys()].flatMap(k => /^recipes\/(.+)\.md$/.exec(k)?.[1] ?? []).sort() });
  })();
  guideReady.catch(() => { guideReady = null; }); // a failed download is retried next time
  return (await guideReady)(q);
}

type Look = Pick<FrameOptions, 'glow' | 'background' | 'solo' | 'orbit' | 'camera'>;

export async function frames(d: EffectDocumentV2, a: Look & { ticks: number[]; width?: number; height?: number }): Promise<EditorResult> {
  const { ticks, width = 768, height = 432, ...look } = a;
  const shots = await renderFrames(d, ticks, { ...look, width, height, fit: 'whole' });
  return { content: [text(shots.map(f => describeFrameStats(f.tick, rgbaFrameStats(f.rgba))).join('\n')), ...shots.map(f => png(f.rgba, width, height))] };
}

export async function contactSheet(d: EffectDocumentV2, a: Look & { count?: number; ticks?: number[]; columns?: number }): Promise<EditorResult> {
  const { count = 8, columns = 4, ticks = Array.from({ length: count }, (_, i) => Math.round((i / (count - 1)) * (d.durationTicks - 1))), ...look } = a;
  const w = 480, h = 270, shots = await renderFrames(d, ticks, { ...look, width: w, height: h, fit: 'whole' });
  const sheet = grid(shots.map(f => ({ w, h, px: new Uint8Array(f.rgba) })), columns);
  return { content: [text(`Ticks ${ticks.join(', ')}, left to right, top to bottom.\n${shots.map(f => describeFrameStats(f.tick, rgbaFrameStats(f.rgba))).join('\n')}`), png(sheet.px, sheet.w, sheet.h)] };
}

async function store(asset: AssetReference, mime: string, bytes: Uint8Array<ArrayBuffer>): Promise<AssetReference> {
  const blob = new Blob([bytes], { type: mime });
  const stored = await putAssetBytes(asset.sha256, mime, blob);
  registerAssetUrl(asset.sha256, URL.createObjectURL(blob));
  if (!stored.ok) throw new Error(`The file could not be kept in this browser: ${stored.message}`);
  return asset;
}

export async function storeTexture(f: FileIn, role: 'color' | 'mask' | 'normal' | 'noise', flipbook?: { rows: number; columns: number }): Promise<AssetReference> {
  const bytes = bytesOf(f), r = await createTextureAsset(bytes, { filename: f.name, role, ...(flipbook ? { flipbook } : {}) });
  if (!r.ok) throw new Error(r.message);
  return store(r.value.asset, r.value.header.mime, bytes);
}

export async function storeMesh(f: FileIn, scale: number): Promise<{ asset: AssetReference; triangles: number }> {
  const bytes = bytesOf(f), r = await createMeshAsset(bytes, f.name, scale);
  if (!r.ok) throw new Error(r.message);
  return { asset: await store(r.value.asset, 'model/gltf-binary', bytes), triangles: r.value.summary.triangles };
}

export async function openPack(f: FileIn): Promise<{ doc: EffectDocumentV2; notes: string[] }> {
  const staged = await stagePack(new File([bytesOf(f)], f.name)), unsaved = await storePackFiles(staged);
  return { doc: staged.doc, notes: [...staged.summary, ...(unsaved ? [`Its imported files could not be kept in this browser: ${unsaved}`] : [])] };
}

export function saveJson(d: EffectDocumentV2): EditorResult {
  const warning = jsonExportWarning(d);
  return { content: [text(warning ? `Warning: ${warning}` : `Saved "${d.name}".`)], files: [{ path: documentFileName(d), base64: toBase64(new TextEncoder().encode(JSON.stringify(d, null, 2))) }] };
}

const EXPORTS = {
  roblox: async () => (await import('../editor/exportRoblox.ts')).exportRobloxFiles,
  godot: async () => (await import('../editor/exportGodot.ts')).exportGodotZip,
  unity: async () => (await import('../editor/exportUnity.ts')).exportUnityZip,
  unreal: async () => (await import('../editor/exportUnreal.ts')).exportUnrealZip,
  pack: async () => exportPack,
};

export async function exportEffect(kind: keyof typeof EXPORTS, d: EffectDocumentV2): Promise<EditorResult> {
  const made = await (await EXPORTS[kind]())(d), files: FileOut[] = [];
  for (const f of [made, ...('more' in made && Array.isArray(made.more) ? made.more as { blob: Blob; fileName: string }[] : [])]) {
    const bytes = new Uint8Array(await f.blob.arrayBuffer());
    // An AI app wants the files in place, not a zip to unpack.
    if (f.fileName.endsWith('.zip')) {
      const { unzipSync } = await import('fflate'), inside = Object.entries(unzipSync(bytes)).filter(([path]) => !path.endsWith('/'));
      const oneRoot = new Set(inside.map(([path]) => (path.includes('/') ? path.split('/')[0] : ''))), prefix = oneRoot.size === 1 && !oneRoot.has('') ? '' : `${f.fileName.replace(/\.zip$/, '')}/`;
      for (const [path, data] of inside) files.push({ path: prefix + path, base64: toBase64(data) });
    } else files.push({ path: f.fileName, base64: toBase64(bytes) });
  }
  return { content: [text(made.summary)], files };
}

export async function exportMedia(d: EffectDocumentV2, a: MediaRequest & { size?: number }): Promise<EditorResult> {
  const { size, orbit, camera, ...rest } = a, { renderMedia, previewPicture, safeBaseName } = await import('../export/media/render.ts');
  const r = await renderMedia(d, {
    ...rest, ...(size ? { width: a.width ?? size, height: a.height ?? size } : {}), ...(camera ? { camera } : orbit ? { orbit } : {}), name: safeBaseName(d.name || d.id),
  });
  const pic = previewPicture(r);
  return {
    content: [
      text([`${r.frameCount} frame(s) of ${r.width}x${r.height} at ${r.fps} fps as ${r.container}.`, ...r.notes].join('\n')),
      { type: 'image', data: toBase64(pic.png), mimeType: 'image/png' },
    ],
    files: r.files.map(f => ({ path: f.name, base64: toBase64(f.bytes) })),
  };
}
