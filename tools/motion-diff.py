"""Motion diff: compares how an effect moves and glows over time in the editor and in an engine, frame by frame.

  python tools/motion-diff.py <engine> [spec=work/compare/spec.json] [name-filter]

Inputs (from tools/engine-video/*): the editor clip work/video/tool/<name>.mp4 (frame N = tick N) and the engine's
frames work/video/<engine>/<name>/f########.png (frame N = tick N) or clip work/video/<engine>/<name>.mp4.
Per frame it measures the light the effect ADDS over its background (background = each pixel's darkest value over
the clip, so floors, backdrops and vignettes cancel out): brightness, lit area, the light's centre and its spread.
Then it compares the two curves and flags where they part:
  brightness / area  more than FACTOR x apart for MIN_RUN frames in a row
  position           the centres more than POS_TOL of the frame width apart for MIN_RUN frames
  timing             one side lags the other (best alignment of the brightness curves) or ends earlier/later
Writes work/motion-diff/<engine>/<name>.png (the curves, editor vs engine, flagged spans shaded) and
work/motion-diff/<engine>/summary.md + summary.json. Flags say WHERE to look; read the frames before calling a bug.
Limits: the editor clip has no floor, so light an engine throws onto its floor (point-light pools) counts as extra
light; glow/bloom differences show as brightness and area.
"""
import json, os, subprocess, sys
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

W, H = 192, 108            # analysis size (16:9); enough for blobs and centres, fast to decode
LIT = 0.04                 # a pixel is lit when the effect adds this much luma (0..1)
FACTOR, MIN_RUN = 1.6, 12  # brightness/area flagged beyond this ratio for this many frames (0.2 s)
POS_TOL = 0.06             # centre offset flagged beyond this share of the frame width
QUIET = 0.02               # frames where both sides add less than this share of the editor's peak are ignored
END_AREA, END_TOL, LAG_TOL = 0.002, 6, 3  # end = last tick with more than END_AREA of the frame lit; ticks of tolerance


def frames_of(src, start_number=0):
    """Decodes a clip or an image sequence to an (n, H, W) luma array in 0..1."""
    args = ["ffmpeg", "-v", "error"]
    if src.endswith(".png"):
        args += ["-framerate", "60", "-start_number", str(start_number)]
    args += ["-i", src, "-vf", f"scale={W}:{H}:flags=area,format=rgb24", "-f", "rawvideo", "-"]
    raw = subprocess.run(args, capture_output=True, check=True).stdout
    rgb = np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).astype(np.float32) / 255
    return rgb @ np.array([0.2126, 0.7152, 0.0722], np.float32)


def engine_source(engine, name):
    d = os.path.join("work/video", engine, name)
    clip = d + ".mp4"
    if os.path.exists(clip):
        return clip, 0
    pngs = sorted(f for f in os.listdir(d) if f.startswith("f") and f.endswith(".png")) if os.path.isdir(d) else []
    return (os.path.join(d, "f%08d.png"), int(pngs[0][1:9])) if pngs else (None, 0)


def measure(luma):
    """Per frame: added brightness, lit area, centre x/y (0..1 of the frame) and spread, from the added light."""
    added = np.clip(luma - luma.min(axis=0, keepdims=True), 0, None)
    ys, xs = np.mgrid[0:H, 0:W]
    out = []
    for a in added:
        s = a.sum()
        if s < 1e-6:
            out.append((0.0, 0.0, np.nan, np.nan, np.nan)); continue
        cx, cy = (a * xs).sum() / s, (a * ys).sum() / s
        spread = np.sqrt((a * ((xs - cx) ** 2 + (ys - cy) ** 2)).sum() / s) / W
        out.append((s / a.size, float((a > LIT).mean()), cx / W, cy / H, spread))
    return np.array(out)


def runs(mask):
    """[start, end) spans where mask is True for at least MIN_RUN frames."""
    spans, start = [], None
    for i, m in enumerate(list(mask) + [False]):
        if m and start is None: start = i
        if not m and start is not None:
            if i - start >= MIN_RUN: spans.append((start, i))
            start = None
    return spans


def compare(ed, en):
    n = min(len(ed), len(en))
    ed, en = ed[:n], en[:n]
    peak = max(ed[:, 0].max(), 1e-6)
    live = (ed[:, 0] > QUIET * peak) | (en[:, 0] > QUIET * peak)
    flags = []
    # Timing: the lag that best aligns the brightness curves, and where each side ends.
    a, b = ed[:, 0] / peak, en[:, 0] / max(en[:, 0].max(), 1e-6)
    lags = range(-20, 21)
    lag = max(lags, key=lambda k: float(np.dot(a[max(0, -k):n - max(0, k)], b[max(0, k):n - max(0, -k)])))
    if abs(lag) > LAG_TOL:
        flags.append({"kind": "timing", "what": f"engine runs {abs(lag)} ticks {'late' if lag > 0 else 'early'}", "span": [0, n]})
    # The end is the last tick with a visible lit area (absolute), not a share of each side's own peak: a brighter
    # flash in one engine would otherwise move its "end" earlier (Charge, 2026-11-02).
    end = lambda v: int(np.nonzero(v > END_AREA)[0].max()) if (v > END_AREA).any() else 0
    e_end, g_end = end(ed[:, 1]), end(en[:, 1])
    if abs(g_end - e_end) > END_TOL:
        flags.append({"kind": "ending", "what": f"engine fades out {abs(g_end - e_end)} ticks {'later' if g_end > e_end else 'earlier'} (tick {g_end} vs {e_end})", "span": sorted([e_end, g_end])})
    for col, label in ((0, "brightness"), (1, "lit area")):
        ratio = (en[:, col] + 1e-6) / (ed[:, col] + 1e-6)
        for lo, hi in runs(live & (ratio > FACTOR)):
            flags.append({"kind": label, "what": f"engine {label} {np.median(ratio[lo:hi]):.1f}x the editor", "span": [lo, hi]})
        for lo, hi in runs(live & (ratio < 1 / FACTOR)):
            flags.append({"kind": label, "what": f"engine {label} {np.median(ratio[lo:hi]):.2f}x the editor", "span": [lo, hi]})
    dist = np.hypot(en[:, 2] - ed[:, 2], (en[:, 3] - ed[:, 3]) * H / W)
    for lo, hi in runs(live & np.nan_to_num(dist > POS_TOL)):
        flags.append({"kind": "position", "what": f"light centre {np.nanmedian(dist[lo:hi]) * 100:.0f}% of the frame width off", "span": [lo, hi]})
    score = {"lag": lag, "end": [e_end, g_end],
             "brightness": float(np.median((en[live, 0] + 1e-6) / (ed[live, 0] + 1e-6))) if live.any() else 1.0,
             "area": float(np.median((en[live, 1] + 1e-6) / (ed[live, 1] + 1e-6))) if live.any() else 1.0,
             "position": float(np.nanmedian(dist[live])) if live.any() else 0.0}
    return n, flags, score


def chart(path, title, ed, en, flags, engine):
    n = min(len(ed), len(en))
    fig, axes = plt.subplots(4, 1, figsize=(9, 7), sharex=True)
    for ax, col, label in zip(axes, (0, 1, 2, 4), ("brightness added", "lit area", "centre x", "spread")):
        ax.plot(ed[:n, col], color="#d9d9d9", label="editor")
        ax.plot(en[:n, col], color="#ff4fc8", label=engine)
        ax.set_ylabel(label, fontsize=8)
        for f in flags:
            ax.axvspan(*f["span"], color="#ffcc00", alpha=0.12)
    axes[0].legend(fontsize=8, loc="upper right")
    axes[0].set_title(title, fontsize=10)
    axes[-1].set_xlabel("tick")
    for ax in axes:
        ax.set_facecolor("#16161a"); ax.tick_params(labelsize=7)
    fig.patch.set_facecolor("#0f0f12")
    for ax in axes:
        for s in ax.spines.values(): s.set_color("#444")
        ax.tick_params(colors="#bbb"); ax.yaxis.label.set_color("#bbb"); ax.xaxis.label.set_color("#bbb")
    axes[0].title.set_color("#eee")
    fig.tight_layout()
    fig.savefig(path, dpi=90)
    plt.close(fig)


def main():
    engine = sys.argv[1]
    spec = json.load(open(sys.argv[2] if len(sys.argv) > 2 else "work/compare/spec.json"))
    only = sys.argv[3] if len(sys.argv) > 3 else None
    out = os.path.join("work/motion-diff", engine)
    os.makedirs(out, exist_ok=True)
    results = []
    for e in spec:
        name = e["name"]
        if only and only not in name: continue
        src, first = engine_source(engine, name)
        tool = os.path.join("work/video/tool", name + ".mp4")
        if not src or not os.path.exists(tool):
            print(f"{name}: skipped (missing footage)"); continue
        ed = measure(frames_of(tool))
        en = measure(frames_of(src, first))
        if first:  # sequences that start after tick 0: pad so frame index = tick
            en = np.vstack([np.zeros((first, en.shape[1])), en])
        n, flags, score = compare(ed, en)
        chart(os.path.join(out, name + ".png"), f"{name}: editor vs {engine}", ed, en, flags, engine)
        results.append({"name": name, "frames": n, "score": score, "flags": flags})
        print(f"{name}: {len(flags)} flag(s)" + "".join(f"\n  - {f['what']} (ticks {f['span'][0]}-{f['span'][1]})" for f in flags))
    json.dump(results, open(os.path.join(out, "summary.json"), "w"), indent=1)
    md = [f"# Motion diff: editor vs {engine}", "", "| effect | brightness | lit area | centre off | lag | flags |", "|---|---:|---:|---:|---:|---|"]
    for r in results:
        s = r["score"]
        md.append(f"| {r['name']} | {s['brightness']:.2f}x | {s['area']:.2f}x | {s['position'] * 100:.0f}% | {s['lag']} | " + "; ".join(f["what"] for f in r["flags"]) + " |")
    open(os.path.join(out, "summary.md"), "w", encoding="utf-8").write("\n".join(md) + "\n")


if __name__ == "__main__":
    main()
