"""Fault hunter, last stage: scores Roblox pictures against the editor's.

usage: python compare.py <rows.json> <report.json> <worst.png>
rows.json: {width, height, finer: how much larger the editor's pictures are, light, rows: [{name, editor: sheet.png, bare: the same without bloom, columns, ticks, seen: [ticks filmed], roblox: path prefix}]}
report.json: [{name, flags, light, size, shift, colour, match, shots}], most different first. Prints one line per effect.
"""
import json
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image, ImageDraw, ImageFont

job = json.load(open(sys.argv[1], encoding='utf8'))
W, H, F = job['width'], job['height'], job.get('finer', 1)
YY, XX = np.mgrid[0:H, 0:W]
# The film's code strip and corner square.
MASK = np.ones((H, W), bool)
MASK[:10, :70] = False
MASK[-8:, -10:] = False


def linear(im):
    a = np.asarray(im, np.float32) / 255
    return np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)


def seen(a):
    """What the effect changed: the picture without its own empty background."""
    edge = np.concatenate([a[12:-12, :3].reshape(-1, 3), a[12:-12, -3:].reshape(-1, 3)])
    d = a - np.median(edge, axis=0)
    return np.where(np.abs(d).max(axis=2, keepdims=True) > 0.006, d, 0) * MASK[..., None]


def blur(a):
    small = a[:H // 16 * 16, :W // 16 * 16].reshape(H // 16, 16, W // 16, 16, 3).mean(axis=(1, 3))
    return small


def measure(d):
    v = np.abs(d).max(axis=2)
    total = float(v.sum())
    if total < 1e-3:
        return {'total': 0.0}
    cx, cy = float((v * XX).sum() / total), float((v * YY).sum() / total)
    return {'total': total, 'area': int((v > 0.03).sum()), 'cx': cx, 'cy': cy,
            'spread': float(np.sqrt((v * ((XX - cx) ** 2 + (YY - cy) ** 2)).sum() / total)), 'rgb': np.abs(d).reshape(-1, 3).sum(axis=0)}


LATE = 6  # ticks a film picture may be off: Studio draws about every 4th, and a flash lives for 3


def shape(d):
    v = blur(d).ravel()
    return np.sign(v) * np.sqrt(np.abs(v))


def match(x, y):
    return float((x * y).sum() / max(1e-9, np.sqrt((x * x).sum() * (y * y).sum())))


def filmed(row, tick, wanted):
    """Of the film's pictures around `tick`, the one most like the editor's: a bolt that strikes between two of them is not missing."""
    near = sorted((t for t in row['seen'] if abs(t - tick) <= LATE), key=lambda t: abs(t - tick))[:3]
    ims = [Image.open(f"{row['roblox']}{t}.png").convert('RGB').resize((W, H), Image.BOX) for t in near]
    found = [(im, seen(linear(im))) for im in ims]
    aim = shape(wanted)
    # The nearest one keeps its place unless another is clearly closer to the editor's.
    return max(enumerate(found), key=lambda f: match(aim, shape(f[1][1])) - 0.05 * f[0])[1] if found else None


def beyond(v, a, b):
    """How many times v is outside the range a..b (1 = inside)."""
    lo, hi = min(a, b), max(a, b)
    return round(v / max(lo, 1e-3), 2) if v < lo else round(v / max(hi, 1e-3), 2) if v > hi else 1.0


def compare(row):
    sheet, bare = (Image.open(row[k]).convert('RGB') for k in ('editor', 'bare'))
    shots, e_all, b_all, r_all = [], [], [], []
    for i, tick in enumerate(row['ticks']):
        x, y = i % row['columns'] * W * F, i // row['columns'] * H * F
        e_im, bare_im = (s.crop((x, y, x + W * F, y + H * F)).resize((W, H), Image.BOX) for s in (sheet, bare))
        wanted = seen(linear(e_im))
        got = filmed(row, tick, wanted)
        if not got:
            continue
        shots.append((tick, e_im, got[0]))
        e_all.append(wanted)
        b_all.append(seen(linear(bare_im)))
        r_all.append(got[1])
    out = {'name': row['name'], 'flags': [], 'shots': [s[0] for s in shots]}
    if not shots:
        out['flags'].append('no pictures')
        return out, 99, shots
    e, n, r = ([measure(d) for d in part] for part in (e_all, b_all, r_all))
    e_sum, r_sum = sum(m['total'] for m in e), sum(m['total'] for m in r)
    peak = max(max(m['total'] for m in e), 1e-3)
    score = 0.0
    if e_sum < 5:
        if r_sum > 200:
            out['flags'].append('Roblox shows something, the editor nothing')
            score += 5
        return out, score, shots
    out['light'] = beyond(r_sum, e_sum, sum(m['total'] for m in n))
    out['size'] = beyond(*(max(1, sum(m.get('area', 0) for m in part)) for part in (r, e, n)))
    both = [(a, b, c) for a, b, c in zip(e, r, n) if a['total'] > peak * 0.1 and b['total'] > 1 and c['total'] > 0]
    if both:
        w = np.array([a['total'] for a, _, _ in both])
        out['shift'] = round(float(np.average([min(np.hypot(a['cx'] - b['cx'], a['cy'] - b['cy']) for a in (a, c)) / H for a, b, c in both], weights=w)), 3)
        out['spread'] = round(float(np.average([beyond(b['spread'], a['spread'], c['spread']) for a, b, c in both], weights=w)), 2)
        cr = sum(b['rgb'] for _, b, _ in both)
        out['colour'] = round(min(float(np.abs(c / c.sum() - cr / cr.sum()).sum()) for c in (sum(b[k]['rgb'] for b in both) for k in (0, 2))), 3)
    x, z, y = (np.concatenate([shape(d) for d in part]) for part in (e_all, b_all, r_all))
    out['match'] = round(max(match(v, y) for v in (x, z)), 2)
    missing = [s[0] for s, a, b in zip(shots, n, r) if a['total'] > peak * 0.15 and b['total'] < a['total'] * 0.12]
    extra = [s[0] for s, a, b in zip(shots, e, r) if b['total'] > peak * 0.3 and a['total'] < b['total'] * 0.08]
    off = lambda v, lo, hi: max(0.0, np.log2(lo / max(v, 1e-3)), np.log2(max(v, 1e-3) / hi))
    for key, lo, hi, low, high in (('light', 0.55, 1.8, 'too dark', 'too bright'), ('size', 0.55, 1.8, 'covers too little', 'covers too much'), ('spread', 0.75, 1.33, 'too small', 'too large')):
        v = off(out.get(key, 1), lo, hi)
        if v:
            out['flags'].append(f"{low if out[key] < lo else high} (x{out[key]})")
            score += 0.5 + v
    if out.get('shift', 0) > 0.07:
        out['flags'].append(f"in another place ({out['shift']} of the height)")
        score += 0.5 + out['shift'] * 5
    if out.get('colour', 0) > 0.2:
        out['flags'].append(f"another colour ({out['colour']})")
        score += 0.5 + out['colour'] * 2
    if out['match'] < 0.8:
        out['flags'].append(f"another shape (match {out['match']})")
        score += 0.5 + (0.8 - out['match']) * 4
    if missing:
        out['flags'].append(f'nothing to see at ticks {missing}')
        score += len(missing)
    if extra:
        out['flags'].append(f'still visible at ticks {extra}')
        score += len(extra) * 0.5
    return out, score + (1 - out['match']), shots


with ThreadPoolExecutor(8) as pool:
    results = sorted(pool.map(compare, job['rows']), key=lambda r: -r[1])
json.dump([{**r[0], 'score': round(r[1], 2)} for r in results], open(sys.argv[2], 'w', encoding='utf8'), indent=1)
for out, score, _ in results:
    print(f"{score:5.1f} {out['name']:<28} light {out.get('light', '-')} size {out.get('size', '-')} spread {out.get('spread', '-')} shift {out.get('shift', '-')} colour {out.get('colour', '-')} match {out.get('match', '-')}  {'; '.join(out['flags'])}")

BAR, SHOWN, PER = 18, 12, 6
font = ImageFont.truetype('arialbd.ttf', 13)
for page in range((len(results) + SHOWN - 1) // SHOWN):
    part = results[page * SHOWN:(page + 1) * SHOWN]
    sheet = Image.new('RGB', (W * PER // 1, (H * 2 // 2 + BAR + 4) * len(part)), '#101014')
    draw = ImageDraw.Draw(sheet)
    for k, (out, score, shots) in enumerate(part):
        y = k * (H + BAR + 4)
        draw.text((4, y + 1), f"{out['name']}  score {score:.1f}  {'; '.join(out['flags'])[:200]}   (editor above, Roblox below)", 'white', font)
        # Half-size pictures: twelve ticks' worth of width, up to eight used.
        for i, (tick, e_im, r_im) in enumerate(shots[:12]):
            for j, im in enumerate((e_im, r_im)):
                sheet.paste(im.resize((W // 2, H // 2), Image.LANCZOS), (i * (W // 2), y + BAR + j * (H // 2)))
            draw.text((i * (W // 2) + 3, y + BAR + 2), str(tick), '#FFD34D', font)
    sheet.save(sys.argv[3] if page == 0 else sys.argv[3].replace('.png', f'-{page + 1}.png'))
