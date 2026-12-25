"""Roblox film, stage 3: sorts the window pictures by the clip and tick code they show.

usage: python cut.py <film dir> <out dir> <aspect>
Writes <out dir>/<clip>-<tick>.png (the game view cut to `aspect` around its centre) and prints a JSON map {clip: [ticks]}.
"""
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Lock

import numpy as np
from PIL import Image

film, out, aspect = Path(sys.argv[1]), Path(sys.argv[2]), float(sys.argv[3])
out.mkdir(parents=True, exist_ok=True)
taken, lock = set(), Lock()


def corners(a):
    m = (a[..., 0] > 215) & (a[..., 1] < 60) & (a[..., 2] > 215)
    ys, xs = np.nonzero(m)
    return (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1) if len(xs) > 100 else None


def read(path):
    try:
        im = Image.open(path).convert('RGB')
    except OSError:  # the last picture can be cut short when filming stops
        return None
    a = np.asarray(im)
    box = corners(a)
    if not box or box[2] - box[0] < 300:
        return None
    x0, y0, x1, y1 = box
    # Display scaling makes a cell a broken number of pixels, so its size comes from the two ends of the strip.
    row = np.nonzero((a[y0 + 4, x0:x0 + 600, 0] > 180) & (a[y0 + 4, x0:x0 + 600, 1] < 90) & (a[y0 + 4, x0:x0 + 600, 2] > 180))[0]
    cell = (row.max() + 1) / 18
    bits = [int(a[y0 + int(cell / 2), x0 + int(cell * (i + 1.5))].mean() > 127) for i in range(16)]
    if sum(bits[:15]) % 2 != bits[15]:
        return None
    value = int(''.join(map(str, bits[:15])), 2)
    clip, tick = value >> 10, value & 1023
    if clip == 0:
        return None
    with lock:  # two pictures of one tick, saved by two threads at once, made a broken file
        if (clip, tick) in taken:
            return None
        taken.add((clip, tick))
    w, h = x1 - x0, y1 - y0
    cw = min(w, round(h * aspect))
    left = x0 + (w - cw) // 2
    im.crop((left, y0, left + cw, y1)).save(out / f'{clip}-{tick}.png', compress_level=1)
    return clip, tick


with ThreadPoolExecutor(8) as pool:
    found = [f for f in pool.map(read, sorted(film.glob('*.jpg'))) if f]
clips = {}
for clip, tick in found:
    clips.setdefault(clip, set()).add(tick)
print(json.dumps({c: sorted(t) for c, t in sorted(clips.items())}))
