"""Roblox film, stage 5: one row per clip, editor above Roblox for every tick.

usage: python sheet.py <rows.json> <sheet.png>      rows: [{name, shots: [{tick, roblox, editor|null}]}]
"""
import json
import sys

from PIL import Image, ImageDraw, ImageFont

W, H, BAR = 480, 360, 22
rows = json.load(open(sys.argv[1], encoding='utf8'))
font = ImageFont.truetype('arialbd.ttf', 15)
strips = []
for row in rows:
    lab = row['shots'][0]['editor'] is None
    strip = Image.new('RGB', (W * len(row['shots']), BAR + H * (1 if lab else 2)), '#101014')
    draw = ImageDraw.Draw(strip)
    for i, s in enumerate(row['shots']):
        draw.text((i * W + 6, 2), f"{row['name']}  tick {s['tick']}", 'white', font)
        for k, path in enumerate([s['roblox']] if lab else [s['editor'], s['roblox']]):
            strip.paste(Image.open(path).convert('RGB').resize((W, H), Image.LANCZOS), (i * W, BAR + k * H))
            draw.text((i * W + 6, BAR + k * H + 4), 'ROBLOX' if lab or k else 'EDITOR', '#FFD34D', font)
    strips.append(strip)
sheet = Image.new('RGB', (max(s.width for s in strips), sum(s.height + 6 for s in strips)), '#C02020')
y = 0
for s in strips:
    sheet.paste(s, (0, y))
    y += s.height + 6
sheet.save(sys.argv[2])
