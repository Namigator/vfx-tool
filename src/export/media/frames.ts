// Still frames of an effect at chosen ticks, rendered offscreen in this page (browser only: needs WebGL). Used by the AI
// panel and by the tools an outside AI app calls on the open editor.
import type { EffectDocumentV2, Vec3 } from '../../model/types.ts';
import { PreviewViewport } from '../../render/PreviewViewport.ts';
import type { FramePointSet } from '../../render/RibbonGeometry.ts';
import { soloMask } from '../../graph/solo.ts';
import { loadDocumentIntoViewport } from './source.ts';
import { renderCurrentFrame } from './render.ts';
import { pause } from './pause.ts';

export type FrameOptions = {
  width: number; height: number;
  /** Which ticks the automatic camera must fit: only the rendered ones, or the whole effect (frames of one effect then compare). */
  fit: 'ticks' | 'whole';
  glow?: boolean; background?: 'dark' | 'light'; solo?: string[];
  orbit?: { yaw: number; pitch: number; distance?: number };
  camera?: { position: Vec3; target: Vec3; fov?: number };
  signal?: AbortSignal;
};
export type Frame = { tick: number; rgba: Uint8ClampedArray };

const FIT_SAMPLES = 24;
/** Bounds of the last whole-effect fit. Measuring them is most of a call's work, and a hidden tab gets little processor time. */
let lastFit: { key: string; bounds: FramePointSet[] } | null = null;

export async function renderFrames(doc: EffectDocumentV2, ticks: number[], o: FrameOptions): Promise<Frame[]> {
  const check = () => { if (o.signal?.aborted) throw new Error('AI render cancelled.'); };
  check();
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${o.width}px;height:${o.height}px;pointer-events:none`;
  document.body.append(host);
  let vp: PreviewViewport | undefined, failure = '';
  const seek = (tick: number) => { check(); if (!vp!.exportSeek(tick)) throw new Error(failure || 'Draft simulation failed.'); };
  try {
    vp = new PreviewViewport(host, { onError: e => { failure = e.map(x => x.message).join('\n'); } });
    const loaded = loadDocumentIntoViewport(vp, doc);
    if (!loaded.ok) throw new Error(loaded.message);
    if (o.solo?.length) vp.setSoloMask(soloMask(doc, new Set(o.solo)));
    if (o.glow === false) vp.setGlow(false);
    if (o.background === 'light') vp.setBackground('light');
    vp.beginExport(o.width, o.height);
    const deadline = Date.now() + 15000;
    while (!vp.texturesReady()) { check(); if (Date.now() > deadline) throw new Error('Draft textures did not load within 15 seconds.'); await pause(50); }
    if (o.camera) vp.setCameraPose(o.camera.position, o.camera.target, o.camera.fov);
    else {
      if (o.orbit) vp.orbitCamera(o.orbit.yaw, o.orbit.pitch, 1);
      const step = Math.max(1, Math.ceil(doc.durationTicks / FIT_SAMPLES));
      const fitTicks = o.fit === 'ticks' ? ticks : [...Array.from({ length: Math.ceil(doc.durationTicks / step) }, (_, i) => i * step), doc.durationTicks - 1];
      const key = o.fit === 'whole' ? JSON.stringify([doc, o.solo ?? []]) : '';
      let bounds: FramePointSet[] = [];
      if (key && lastFit?.key === key) bounds = lastFit.bounds;
      else for (const tick of fitTicks) { seek(tick); vp.exportBounds(bounds); }
      if (key) lastFit = { key, bounds };
      vp.exportFit(bounds);
      const k = o.orbit?.distance;
      if (k && k !== 1) {
        const p = vp.cameraPose(), away = (i: 0 | 1 | 2) => p.target[i] + (p.position[i] - p.target[i]) * k;
        vp.setCameraPose([away(0), away(1), away(2)], p.target);
      }
    }
    const frames: Frame[] = [];
    for (const tick of ticks) {
      seek(tick);
      frames.push({ tick, rgba: renderCurrentFrame(vp, { background: o.background ?? 'dark', glow: o.glow !== false }) });
      await pause(0);
    }
    if (failure) throw new Error(failure);
    return frames;
  } finally { vp?.dispose(); host.remove(); }
}
