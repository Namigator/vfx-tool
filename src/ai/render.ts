import type { EffectDocumentV2 } from '../model/types.ts';
import type { AiFrame } from './types.ts';
import { renderFrames } from '../export/media/frames.ts';
import { encodePngRgba } from '../export/media/png.ts';
import { toBase64 } from '../model/base64.ts';

const WIDTH = 384, HEIGHT = 216;

export async function renderAiFrames(doc: EffectDocumentV2, ticks: number[], signal?: AbortSignal): Promise<AiFrame[]> {
  const frames = await renderFrames(doc, ticks, { width: WIDTH, height: HEIGHT, fit: 'ticks', signal });
  return frames.map(f => ({ tick: f.tick, image: `data:image/png;base64,${toBase64(encodePngRgba(f.rgba, WIDTH, HEIGHT))}` }));
}
