// Waits that keep their length while the tab is hidden. Browsers slow page timers in a hidden tab to one a second and,
// after five minutes, one a minute; an AI app usually covers the editor, so its renders would crawl. Worker timers are exempt.
let worker: Worker | null = null;
let next = 0;
const waiting = new Map<number, () => void>();

export function pause(ms: number): Promise<void> {
  if (typeof document === 'undefined' || !document.hidden || typeof Worker === 'undefined') return new Promise(r => setTimeout(r, ms));
  if (!worker) {
    worker = new Worker(URL.createObjectURL(new Blob(['onmessage=e=>setTimeout(()=>postMessage(e.data[0]),e.data[1])'], { type: 'text/javascript' })));
    worker.onmessage = e => { const id = e.data as number; waiting.get(id)?.(); waiting.delete(id); };
  }
  const id = next++;
  return new Promise(r => { waiting.set(id, r); worker!.postMessage([id, ms]); });
}
