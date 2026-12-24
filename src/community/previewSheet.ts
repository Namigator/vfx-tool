// Renders the moving picture of a shared effect (browser only): a WebP sheet of evenly spaced frames, framed like
// Export media. Used by the Share dialog and, through capture-media.html, by the MCP server.
import { renderMedia, type MediaHooks } from '../export/media/render.ts';
import type { EffectDocumentV2 } from '../model/types.ts';
import { pickFrames } from './previewFrames.ts';
import type { PreviewGrid } from './share.ts';

const WIDTH = 240, HEIGHT = 180, RENDERED = 60;
/** Brighter than the empty dark arena, whose brightest channel is 18. */
const LIT = 40;

function litPixels(px: Uint8ClampedArray): number {
  let n = 0;
  for (let o = 0; o < px.length; o += 4) if (Math.max(px[o], px[o + 1], px[o + 2]) > LIT) n++;
  return n;
}

export async function renderPreviewSheet(doc: EffectDocumentV2, hooks: MediaHooks = {}): Promise<{ grid: PreviewGrid; webp: Uint8Array }> {
  const media = await renderMedia(doc, { format: 'spritesheet', width: WIDTH, height: HEIGHT, background: 'dark', fps: Math.min(60, (60 * RENDERED) / doc.durationTicks) }, hooks);
  const all = await createImageBitmap(new Blob([media.files[0].bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const draw = (frame: number, x: number, y: number) => ctx.drawImage(all, (frame % media.sidecar!.columns) * WIDTH, Math.floor(frame / media.sidecar!.columns) * HEIGHT, WIDTH, HEIGHT, x, y, WIDTH, HEIGHT);
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const lit = media.ticks.map((_, i) => { draw(i, 0, 0); return litPixels(ctx.getImageData(0, 0, WIDTH, HEIGHT).data); });
  const { frames, columns, rows, first, last } = pickFrames(lit);
  canvas.width = columns * WIDTH;
  canvas.height = rows * HEIGHT;
  frames.forEach((frame, i) => draw(frame, (i % columns) * WIDTH, Math.floor(i / columns) * HEIGHT));
  all.close();
  const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/webp', 0.82));
  // Safari silently answers with a PNG here.
  if (blob?.type !== 'image/webp') throw new Error('This browser cannot make the preview picture; use Chrome or Edge.');
  const durationTicks = (media.ticks[last + 1] ?? doc.durationTicks) - media.ticks[first];
  return { grid: { columns, rows, frameWidth: WIDTH, frameHeight: HEIGHT, durationTicks }, webp: new Uint8Array(await blob.arrayBuffer()) };
}
