"""Charts for the SpacetimeDB vs SQL comparison (loadtest/compare.ts results).

    python loadtest/plot.py                      # newest result per backend
    python loadtest/plot.py results/a.json results/b.json

Writes loadtest/results/*.png. Needs matplotlib (see loadtest/README.md).
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import FuncFormatter, LogLocator, NullFormatter  # noqa: E402

HERE = Path(__file__).parent
RESULTS = HERE / "results"

# Validated categorical pair (blue, orange) on a white surface. Orange is under
# 3:1 contrast, so every line also carries a direct label.
STYLE = {
    "spacetime": {"color": "#257de0", "label": "SpacetimeDB"},
    "sql": {"color": "#f47230", "label": "FastAPI + SQLite"},
}
INK = "#191919"
INK_2 = "#666666"
GRID = "#e7e7e7"
AXIS = "#c2c2c2"


def load(paths: list[Path]) -> dict[str, dict]:
    runs: dict[str, dict] = {}
    for p in paths:
        data = json.loads(p.read_text())
        key = "spacetime" if data["backend"].startswith("spacetime") else "sql"
        data["_file"] = p.name
        runs[key] = data  # later files win
    return runs


def newest() -> list[Path]:
    out = []
    for prefix in ("sql-", "spacetime-"):
        files = sorted(RESULTS.glob(f"{prefix}*.json"))
        if files:
            out.append(files[-1])
    return out


def style_axes(ax, title: str, ylabel: str):
    ax.set_title(title, loc="left", fontsize=11, color=INK, fontweight="bold", pad=10)
    ax.set_ylabel(ylabel, color=INK_2, fontsize=9)
    ax.set_xlabel("bots (games of 4)", color=INK_2, fontsize=9)
    ax.grid(axis="y", color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)
    for side in ("top", "right", "left"):
        ax.spines[side].set_visible(False)
    ax.spines["bottom"].set_color(AXIS)
    ax.tick_params(colors=INK_2, labelsize=8, length=0)
    ax.set_xscale("log", base=2)
    ax.xaxis.set_major_formatter(FuncFormatter(lambda v, _: f"{v:g}"))


def series(run: dict, get) -> tuple[list[float], list[float]]:
    xs, ys = [], []
    for s in run["steps"]:
        v = get(s)
        if v is None or v != v:  # skip missing / NaN
            continue
        xs.append(s["bots"])
        ys.append(v)
    return xs, ys


def plot_metric(ax, runs, get, title, ylabel, log_y=False, fmt="{:.0f}"):
    style_axes(ax, title, ylabel)
    all_y = []
    ends = []  # (y, text) of each line's end, labelled once the scale is known
    for key, run in runs.items():
        st = STYLE[key]
        xs, ys = series(run, get)
        if not xs:
            continue
        all_y += ys
        ax.plot(xs, ys, color=st["color"], linewidth=2, marker="o", markersize=5,
                markeredgecolor="white", markeredgewidth=1.5, solid_capstyle="round")
        ends.append((xs[-1], ys[-1], f"{st['label']}  {fmt.format(ys[-1])}"))
    if log_y and all_y and max(all_y) / max(min(all_y), 1e-9) > 30:
        ax.set_yscale("log")
        ax.yaxis.set_major_locator(LogLocator(base=10, subs=(1, 2, 5)))
        ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: f"{v:g}"))
        ax.yaxis.set_minor_formatter(NullFormatter())
    else:
        ax.set_ylim(bottom=0)
    ax.margins(x=0.08)
    bots = sorted({s["bots"] for r in runs.values() for s in r["steps"]})
    ax.set_xticks([b for b in bots if b & (b - 1) == 0])  # powers of two; others crowd
    ax.xaxis.set_minor_locator(matplotlib.ticker.NullLocator())
    ax.set_xlim(bots[0] / 1.3, bots[-1] * 3.2)  # room for the end labels
    label_ends(ax, ends)


def label_ends(ax, ends):
    """Direct labels at each line's end (identity is never color alone),
    pushed apart vertically when two ends nearly meet."""
    ax.figure.canvas.draw()
    to_px = ax.transData.transform
    placed = sorted(((to_px((x, y))[1], x, y, t) for x, y, t in ends))
    gap = 13  # px between label centres
    offsets = [0.0] * len(placed)
    for i in range(1, len(placed)):
        prev = placed[i - 1][0] + offsets[i - 1]
        if placed[i][0] + offsets[i] - prev < gap:
            shift = (gap - (placed[i][0] - prev)) / 2
            offsets[i - 1] -= shift
            offsets[i] = prev + gap - shift - placed[i][0] + 0.0
    for (_, x, y, text), off in zip(placed, offsets):
        ax.annotate(text, (x, y), xytext=(7, off * 72 / ax.figure.dpi), textcoords="offset points",
                    va="center", fontsize=8, color=INK)


def offered_line(ax, runs):
    any_run = next(iter(runs.values()))
    xs = [s["bots"] for s in any_run["steps"]]
    ys = [s["offeredPerSec"] for s in any_run["steps"]]
    ax.plot(xs, ys, color=AXIS, linewidth=1.2, linestyle=(0, (4, 3)), zorder=0)
    ax.annotate("dashed: offered load", (xs[0], ys[-1]), xytext=(0, 0), textcoords="offset points",
                fontsize=8, color=INK_2, va="center")


PANELS = [
    ("rtt_p50", lambda s: s["rtt"]["p50"], "Move round trip, median", "ms", True, "{:.1f} ms"),
    ("rtt_p99", lambda s: s["rtt"]["p99"], "Move round trip, p99", "ms", True, "{:.0f} ms"),
    ("fanout_p50", lambda s: s["fanout"]["p50"], "Move reaches other players, median", "ms", True, "{:.1f} ms"),
    ("fanout_p99", lambda s: s["fanout"]["p99"], "Move reaches other players, p99", "ms", True, "{:.0f} ms"),
    ("throughput", lambda s: s["achievedPerSec"], "Moves committed per second", "moves / s", False, "{:.0f}/s"),
    ("server_cpu", lambda s: s["serverCpuCores"], "Server CPU", "cores busy", False, "{:.2f}"),
    ("server_mem", lambda s: s["serverRssMb"], "Server memory (RSS)", "MB", False, "{:.0f} MB"),
    ("cpu_per_1k", lambda s: (s["serverCpuCores"] * 1000 / s["achievedPerSec"]) if s["achievedPerSec"] else None,
     "Server CPU per 1,000 moves/s", "cores", False, "{:.2f}"),
]


def main():
    paths = [Path(a) for a in sys.argv[1:]] or newest()
    if not paths:
        sys.exit("no results in loadtest/results/")
    runs = load(paths)
    rate = next(iter(runs.values()))["config"]["rate"]
    subtitle = (f"{rate} moves/s per bot, 4 bots per game, same machine (localhost). "
                + " · ".join(f"{STYLE[k]['label']}: {r['_file']}" for k, r in runs.items()))

    # One overview sheet...
    fig, axes = plt.subplots(4, 2, figsize=(12, 15))
    for ax, (name, get, title, ylabel, log_y, fmt) in zip(axes.flat, PANELS):
        plot_metric(ax, runs, get, title, ylabel, log_y, fmt)
        if name == "throughput":
            offered_line(ax, runs)
    fig.suptitle("SpacetimeDB vs FastAPI + SQLite under load", x=0.06, y=0.985, ha="left", fontsize=15,
                 color=INK, fontweight="bold")
    fig.text(0.06, 0.962, subtitle, fontsize=8, color=INK_2)
    fig.tight_layout(rect=(0.02, 0, 1, 0.95), h_pad=3, w_pad=4)
    out = RESULTS / "overview.png"
    fig.savefig(out, dpi=150, facecolor="white")
    plt.close(fig)
    print(f"wrote {out}")

    # ...and each panel on its own.
    for name, get, title, ylabel, log_y, fmt in PANELS:
        fig, ax = plt.subplots(figsize=(7, 4.2))
        plot_metric(ax, runs, get, title, ylabel, log_y, fmt)
        if name == "throughput":
            offered_line(ax, runs)
        fig.tight_layout()
        fig.savefig(RESULTS / f"{name}.png", dpi=150, facecolor="white")
        plt.close(fig)
    print(f"wrote {len(PANELS)} panels to {RESULTS}")


if __name__ == "__main__":
    main()
