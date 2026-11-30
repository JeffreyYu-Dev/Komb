"""Generate the game's pixel art: tiles, players, effects, buttons, icons and lobby UI.

Two pixel sizes, both saved scaled up with nearest-neighbour:
  - In-game art (game_art.py) is drawn on a 24px grid at 2x, so a tile is
    TILE = 48 px (src/shared/map.ts).
  - UI art (this file) is drawn on a coarser grid at 3x.
Effects (fx/*.js) are pixelfx effects, rendered to sprite sheets with a
pixelfx checkout (https://github.com/patch-gg/pixelfx):

    git clone https://github.com/patch-gg/pixelfx ../pixelfx   # once
    python3 tools/pixel-art/generate.py [--pixelfx ../pixelfx]

Without a pixelfx checkout the effect sheets already in the repo are kept.
Writes to src/public/assets/pixel-art/ (served by Vite at /assets/pixel-art/).
"""

from __future__ import annotations

import argparse
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).parent))
import game_art as ga  # noqa: E402
import health_art as ha  # noqa: E402

SCALE = 3  # UI art
GAME_SCALE = 2  # in-game art: 24px native -> 48px tiles
ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "src" / "public" / "assets" / "pixel-art"

# ---------------------------------------------------------------- palette ---


def hx(s: str) -> tuple[int, int, int, int]:
    s = s.lstrip("#")
    return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16), 255)


INK = hx("1b1426")  # outline used everywhere
INK_SOFT = hx("2e2340")
WHITE = hx("fff8ec")
SHADOW = (27, 20, 38, 90)  # translucent drop shadow
CLEAR = (0, 0, 0, 0)

PLAYER_COLORS = ("red", "blue", "green", "yellow")

BUTTONS = {
    "primary": (hx("4cb850"), hx("8ee375"), hx("2c7a3b")),
    "secondary": (hx("3b7de0"), hx("74b6ff"), hx("27509e")),
    "danger": (hx("e2483c"), hx("ff8467"), hx("a32a35")),
    "neutral": (hx("8d8aa3"), hx("bdbad0"), hx("5d5a74")),
}

PANEL = hx("f4e6c8")
PANEL_LIGHT = hx("fff6e0")
PANEL_DARK = hx("d7c29a")
PANEL_DEEP = hx("a88f68")


# ---------------------------------------------------------------- helpers ---


def canvas(w: int, h: int) -> Image.Image:
    return Image.new("RGBA", (w, h), CLEAR)


def rect(img: Image.Image, x: int, y: int, w: int, h: int, c) -> None:
    if w > 0 and h > 0:
        ImageDraw.Draw(img).rectangle([x, y, x + w - 1, y + h - 1], fill=c)


def px(img: Image.Image, x: int, y: int, c) -> None:
    if 0 <= x < img.width and 0 <= y < img.height:
        img.putpixel((x, y), c)


def outline_rect(img, x, y, w, h, fill, edge=INK) -> None:
    rect(img, x, y, w, h, edge)
    rect(img, x + 1, y + 1, w - 2, h - 2, fill)


def rounded(img, x, y, w, h, fill, edge=INK) -> None:
    """Outlined rectangle with 1px clipped corners."""
    outline_rect(img, x, y, w, h, fill, edge)
    for cx, cy in ((x, y), (x + w - 1, y), (x, y + h - 1), (x + w - 1, y + h - 1)):
        px(img, cx, cy, CLEAR)
    for cx, cy in ((x + 1, y + 1), (x + w - 2, y + 1), (x + 1, y + h - 2), (x + w - 2, y + h - 2)):
        px(img, cx, cy, edge)


def stamp(img, pattern: list[str], colors: dict, ox: int, oy: int) -> None:
    for y, row in enumerate(pattern):
        for x, ch in enumerate(row):
            if ch in colors:
                px(img, ox + x, oy + y, colors[ch])


def save(img: Image.Image, rel: str, scale: int = SCALE) -> None:
    path = OUT / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    img.resize((img.width * scale, img.height * scale), Image.NEAREST).save(path)


# ---------------------------------------------------------------- buttons ---


def button(colors, w: int, h: int, state: str) -> Image.Image:
    """Chunky button with a 2px "depth" edge. Text is drawn by the game.

    Safe 9-slice insets (native px): left/right 4, top 4, bottom 5.
    """
    base, light, dark = colors
    if state == "disabled":
        base, light, dark = hx("9a96ab"), hx("b8b4c8"), hx("6d6982")
    if state == "hover":
        base, light = light, WHITE
    img = canvas(w, h)
    depth = 1 if state == "pressed" else 3
    top = 3 - depth  # pressed buttons sit lower
    # depth edge
    rounded(img, 0, top + 1, w, h - top - 1, dark)
    # face
    face_h = h - top - depth
    rounded(img, 0, top, w, face_h, base)
    rect(img, 2, top + 1, w - 4, 1, light)  # top shine
    px(img, 1, top + 2, light)
    rect(img, 2, top + face_h - 2, w - 4, 1, dark)  # inner bottom shade
    return img


ICONS = {
    "play": ["X.....", "XX....", "XXX...", "XXXX..", "XXX...", "XX....", "X....."],
    "check": [".....XX", "....XX.", "X..XX..", "XXXX...", ".XX...."],
    "close": ["XX...XX", ".XX.XX.", "..XXX..", ".XX.XX.", "XX...XX"],
    "back": ["..X....", ".XX....", "XXXXXXX", ".XX....", "..X...."],
    "crown": ["X..X..X", "XX.X.XX", "XXXXXXX", "XXXXXXX", ".XXXXX."],
    "lock": [".XXX.", "X...X", "X...X", "XXXXX", "XX.XX", "XXXXX"],
    "gear": ["..X.X..", ".XXXXX.", "XXX.XXX", ".X...X.", "XXX.XXX", ".XXXXX.", "..X.X.."],
    "user": ["..XXX..", ".XXXXX.", "..XXX..", ".......", ".XXXXX.", "XXXXXXX"],
    "home": ["...X...", "..XXX..", ".XXXXX.", "XXXXXXX", ".XX.XX.", ".XX.XX."],
    "exit": ["XXXX...", "X..X...", "X..X.X.", "X..XXXX", "X..X.X.", "XXXX..."],
}


def icon(name: str, color) -> Image.Image:
    pat = ICONS[name]
    w, h = max(len(r) for r in pat), len(pat)
    img = canvas(10, 10)
    ox, oy = (10 - w) // 2, (10 - h) // 2
    # 1px ink outline around the glyph
    for y, row in enumerate(pat):
        for x, ch in enumerate(row):
            if ch == "X":
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        px(img, ox + x + dx, oy + y + dy, INK)
    stamp(img, pat, {"X": color}, ox, oy)
    return img


# --------------------------------------------------------------- lobby UI ---


def panel(size: int = 24) -> Image.Image:
    """Parchment panel for 9-slicing. Insets: 6px each side (native)."""
    img = canvas(size, size)
    rounded(img, 0, 0, size, size, PANEL_DEEP)
    rounded(img, 0, 0, size, size - 2, PANEL)
    rect(img, 2, 1, size - 4, 1, PANEL_LIGHT)
    rect(img, 1, 2, 1, size - 6, PANEL_LIGHT)
    rect(img, 2, size - 4, size - 4, 1, PANEL_DARK)
    # inner inset border
    rect(img, 3, 3, size - 6, 1, PANEL_DARK)
    rect(img, 3, size - 6, size - 6, 1, PANEL_LIGHT)
    rect(img, 3, 3, 1, size - 8, PANEL_DARK)
    rect(img, size - 4, 3, 1, size - 8, PANEL_LIGHT)
    # corner rivets
    for x, y in ((2, 2), (size - 3, 2), (2, size - 5), (size - 3, size - 5)):
        px(img, x, y, PANEL_DEEP)
    return img


def bg_pattern() -> Image.Image:
    """Seamless 32x32 tile for menu/lobby page backgrounds."""
    img = canvas(32, 32)
    a, b = hx("2e2340"), hx("362a4b")
    rect(img, 0, 0, 32, 32, a)
    for y in range(0, 32, 16):
        for x in range(0, 32, 16):
            if (x + y) // 16 % 2 == 0:
                rect(img, x, y, 16, 16, b)
    for x, y in ((7, 7), (23, 23)):  # little sparkle dots
        px(img, x, y, hx("4a3c63"))
        px(img, x + 1, y, hx("4a3c63"))
        px(img, x, y + 1, hx("4a3c63"))
    return img


def player_portrait(color: str) -> Image.Image:
    """28x28 lobby avatar (game scale): the Sprout's front pose in a parchment badge."""
    img = canvas(28, 28)
    rounded(img, 0, 0, 28, 28, PANEL_LIGHT)
    rect(img, 1, 20, 26, 6, PANEL_DARK)
    rect(img, 1, 26, 26, 1, PANEL_DEEP)
    px(img, 1, 26, INK)
    px(img, 26, 26, INK)
    img.alpha_composite(ga.player_frame(color, "down", "idle0"), (2, -1))
    return img


def lobby_background(w: int = 320, h: int = 180) -> Image.Image:
    """Arena-themed backdrop (saved at 3x): sky, clouds, hills and a strip of real tiles."""
    rnd = random.Random(42)
    img = canvas(w, h)
    sky = [hx("8fd3ff"), hx("a6dcff"), hx("bde6ff"), hx("d3efff")]
    band = h // 2 // len(sky)
    for i, c in enumerate(sky):
        rect(img, 0, i * band, w, band + 1, c)
    rect(img, 0, len(sky) * band, w, h, sky[-1])

    def cloud(x, y):
        d = ImageDraw.Draw(img)
        for cx, cy, r in ((0, 3, 4), (5, 0, 6), (13, 2, 4), (18, 4, 3)):
            d.ellipse([x + cx, y + cy, x + cx + r * 2, y + cy + r * 2], fill=WHITE)
        rect(img, x + 2, y + 10, 21, 1, hx("e3f3ff"))

    for x, y in ((18, 14), (200, 24), (120, 8), (268, 6)):
        cloud(x, y)

    d = ImageDraw.Draw(img)
    for x0, r in ((-20, 64), (90, 80), (220, 72)):
        d.ellipse([x0, 92, x0 + r * 2, 92 + r * 2], fill=hx("8fcf7a"))
    for x0, r in ((20, 60), (160, 72), (270, 54)):
        d.ellipse([x0, 108, x0 + r * 2, 108 + r * 2], fill=hx("6fb85c"))

    T = ga.T
    floor_y = h - 2 * T
    grounds = [ga.ground_tile(s) for s in range(4)]
    for x in range(0, w, T):
        img.alpha_composite(grounds[(x // T) % 4], (x, floor_y))
        img.alpha_composite(grounds[(x // T + 2) % 4], (x, floor_y + T))
    box = ga.box_tile()
    # two pairs of joined walls
    for x, mask in ((0, ga.E), (T, ga.W), (w - 2 * T, ga.E), (w - T, ga.W)):
        img.alpha_composite(ga.wall_tile(mask), (x, floor_y - 12))
    for x in (60, 84, 212, 236):
        img.alpha_composite(box, (x, floor_y - 10 + rnd.choice((0, 0, 2))))
    poses = (("red", "right", 118), ("blue", "down", 140), ("green", "down", 164), ("yellow", "left", 186))
    for name, d_, x in poses:
        img.alpha_composite(ga.player_frame(name, d_, "idle0"), (x, floor_y + 4))
    return img


# ---------------------------------------------------------------- effects ---

# Effect sheets: (output name, effect id under fx/, options).
FX_SHEETS = [
    ("bomb", "bomb", {}),
    ("bomb_hot", "bomb", {"hot": 1}),
    *[(f"blast_{part.replace('-', '_')}", "blast", {"part": part}) for part in ("center", "arm-h", "arm-v", "end-r", "end-u", "end-d")],
    ("crate_break", "crate-break", {}),
    *[(f"pickup_{k}", "pickup", {"kind": k}) for k in ("radius", "speed", "bombs", "kick")],
    # a collect burst in each power-up's colours (ramps match fx/pickup.js)
    *[(f"collect_{k}", "collect", {"palette": ramp}) for k, ramp in {
        "radius": ["#3a0a0e", "#701a14", "#a8301a", "#e0561e", "#ff8a2a", "#ffc46a", "#fff3a6"],
        "speed": ["#24160a", "#5e3a0c", "#a8680f", "#e8a218", "#ffd23c", "#fff08a", "#ffffff"],
        "bombs": ["#140a26", "#2b1252", "#481c88", "#6b2cc0", "#9a48ec", "#c684ff", "#ecc8ff"],
    }.items()],
    ("hit", "hit", {}),
    *[
        (f"spawn_{c}", "spawn", {"palette": [f"#{''.join(f'{v:02x}' for v in col[:3])}" for col in ga.PLAYER_RAMPS[c]]})
        for c in PLAYER_COLORS
    ],
]


def render_fx(pixelfx: Path, manifest: dict) -> None:
    """Render each effect with pixelfx, scale it to game size and record it."""
    fx_dir = pixelfx / "src" / "fx" / "poptag"
    if fx_dir.exists():
        shutil.rmtree(fx_dir)
    shutil.copytree(Path(__file__).parent / "fx", fx_dir)
    out = OUT / "fx"
    shutil.rmtree(out, ignore_errors=True)  # drop sheets for effects that were removed
    out.mkdir(parents=True)
    with tempfile.TemporaryDirectory() as tmp:
        for name, fx_id, opts in FX_SHEETS:
            dest = Path(tmp) / name
            cmd = ["node", "tools/render.mjs", f"poptag/{fx_id}", "--sheet", "--bg", "none", "--out", str(dest)]
            if opts:
                cmd += ["--opts", json.dumps(opts)]
            subprocess.run(cmd, cwd=pixelfx, check=True, stdout=subprocess.DEVNULL)
            meta = json.loads(next(dest.rglob("*.json")).read_text())["meta"]["pixelfx"]
            sheet = Image.open(next(p for p in dest.rglob("*.png") if p.name != "contact.png"))
            sheet.resize((sheet.width * GAME_SCALE, sheet.height * GAME_SCALE), Image.NEAREST).save(out / f"{name}.png")
            fw, fh = meta["frameSize"]
            manifest["fx"][name] = {
                "path": f"assets/pixel-art/fx/{name}.png",
                "frameWidth": fw * GAME_SCALE,
                "frameHeight": fh * GAME_SCALE,
                "frames": meta["frames"],
                "fps": meta["fps"],
                "loop": meta["loop"],
                # where the effect's anchor sits in the frame, as a 0..1 origin
                "originX": meta["pivot"][0] / fw,
                "originY": meta["pivot"][1] / fh,
            }
            print(f"  fx {name}: {meta['frames']} frames")


def hud_icons(manifest: dict) -> None:
    """Still ability icons for the HUD: the first frame of each pickup token."""
    for kind in ("radius", "speed", "bombs", "kick"):
        info = manifest["fx"].get(f"pickup_{kind}")
        if not info:
            continue
        sheet = Image.open(OUT / "fx" / f"pickup_{kind}.png")
        fw, fh = info["frameWidth"], info["frameHeight"]
        cx, cy = round(info["originX"] * fw), round(info["originY"] * fh) - 2 * GAME_SCALE
        half = 11 * GAME_SCALE
        sheet.crop((cx - half, cy - half, cx + half, cy + half)).save(OUT / "ui" / f"hud_{kind}.png")
        manifest["files"][f"hud_{kind}"] = {"path": f"assets/pixel-art/ui/hud_{kind}.png"}


def health_art(manifest: dict) -> None:
    """Hearts, the dizzy pose and the heart-break and KO effects (health_art.py)."""
    def rec(key, rel, **meta):
        manifest["files"][key] = {"path": f"assets/pixel-art/{rel}", **meta}

    for full in (True, False):
        kind = "full" if full else "empty"
        save(ha.heart(full), f"ui/heart_{kind}.png", GAME_SCALE)
        rec(f"heart_{kind}", f"ui/heart_{kind}.png")
        save(ha.pip(full), f"players/pip_{kind}.png", GAME_SCALE)
        rec(f"pip_{kind}", f"players/pip_{kind}.png")
    for name in PLAYER_COLORS:
        save(ha.hurt_sheet(name), f"players/hurt_{name}.png", GAME_SCALE)
        rec(
            f"hurt_{name}", f"players/hurt_{name}.png",
            frameWidth=ga.FW * GAME_SCALE, frameHeight=ga.FH * GAME_SCALE, frames=ha.HURT_FRAMES,
        )

    def fx(name, sheet, meta):
        (OUT / "fx").mkdir(parents=True, exist_ok=True)
        save(sheet, f"fx/{name}.png", GAME_SCALE)
        fw, fh = meta["frameSize"]
        manifest["fx"][name] = {
            "path": f"assets/pixel-art/fx/{name}.png",
            "frameWidth": fw * GAME_SCALE,
            "frameHeight": fh * GAME_SCALE,
            "frames": meta["frames"],
            "fps": meta["fps"],
            "loop": meta["loop"],
            "originX": meta["pivot"][0] / fw,
            "originY": meta["pivot"][1] / fh,
        }

    fx("heart_break", *ha.heart_break_sheet())
    for name in PLAYER_COLORS:
        fx(f"ko_{name}", *ha.ko_sheet(name))


# ------------------------------------------------------------------- main ---


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pixelfx", default=os.environ.get("PIXELFX", str(ROOT.parent / "pixelfx")))
    args = ap.parse_args()

    old = OUT / "manifest.json"
    manifest: dict = {"tileSize": ga.T * GAME_SCALE, "files": {}, "fx": {}}
    if old.exists():  # keep effect entries when pixelfx isn't available
        manifest["fx"] = json.loads(old.read_text()).get("fx", {})

    def rec(key, rel, **meta):
        manifest["files"][key] = {"path": f"assets/pixel-art/{rel}", **meta}

    # Remove art from the previous (16px) set that no longer exists.
    for stale in ("tiles", "players", "lobby"):
        shutil.rmtree(OUT / stale, ignore_errors=True)

    # Tiles. The first three match Tile in map.ts (0 ground, 1 wall, 2 box);
    # then the ground with a block's shadow from above, then more ground
    # variants and their shadowed versions.
    grounds = [ga.ground_tile(s) for s in range(4)]
    order = [grounds[0], ga.wall_tile(0), ga.box_tile(grounds[0]), ga.shadowed(grounds[0])]
    order += grounds[1:] + [ga.shadowed(g) for g in grounds[1:]]
    # then the 16 connected walls, by neighbour mask (N=1, E=2, S=4, W=8)
    order += ga.wall_variants()
    tileset = canvas(ga.T * len(order), ga.T)
    for i, t in enumerate(order):
        tileset.alpha_composite(t, (i * ga.T, 0))
    save(tileset, "tiles/tileset.png", GAME_SCALE)
    rec(
        "tileset", "tiles/tileset.png", frameWidth=48, frameHeight=48,
        order=["ground", "wall", "box", "ground_shadow", "ground_1", "ground_2", "ground_3",
               "ground_1_shadow", "ground_2_shadow", "ground_3_shadow",
               *[f"wall_{m}" for m in range(16)]],
    )

    # Players: rows down/left/right/up; cols idle0 idle1 walk0..walk3.
    for name in PLAYER_COLORS:
        save(ga.player_sheet(name), f"players/player_{name}.png", GAME_SCALE)
        rec(
            f"player_{name}", f"players/player_{name}.png",
            frameWidth=ga.FW * GAME_SCALE, frameHeight=ga.FH * GAME_SCALE,
            rows=list(ga.DIRS), cols=list(ga.PLAYER_FRAMES),
        )
        save(player_portrait(name), f"players/portrait_{name}.png", GAME_SCALE)
        rec(f"portrait_{name}", f"players/portrait_{name}.png")
    save(ga.aim_arrow(), "players/aim.png", GAME_SCALE)
    rec("aim", "players/aim.png")

    # Buttons: 64x18 native -> 192x54. 9-slice insets x3: l/r 12, top 12, bottom 15.
    for variant, colors in BUTTONS.items():
        for state in ("normal", "hover", "pressed", "disabled"):
            if state == "disabled" and variant != "neutral":
                continue
            rel = f"ui/button_{variant}_{state}.png"
            save(button(colors, 64, 18, state), rel)
            rec(f"button_{variant}_{state}", rel, nineSlice={"left": 12, "right": 12, "top": 12, "bottom": 15})
    for state in ("normal", "hover", "pressed"):
        rel = f"ui/button_square_{state}.png"
        save(button(BUTTONS["secondary"], 18, 18, state), rel)
        rec(f"button_square_{state}", rel)
    for name in ICONS:
        save(icon(name, WHITE), f"ui/icon_{name}.png")
        rec(f"icon_{name}", f"ui/icon_{name}.png")

    save(panel(), "ui/panel.png")
    rec("panel", "ui/panel.png", nineSlice={"left": 18, "right": 18, "top": 18, "bottom": 24})
    save(lobby_background(), "lobby/background.png")
    rec("lobby_background", "lobby/background.png", note="960x540")
    save(bg_pattern(), "ui/bg_pattern.png")
    rec("bg_pattern", "ui/bg_pattern.png", note="seamless, repeat it")

    pixelfx = Path(args.pixelfx)
    if (pixelfx / "tools" / "render.mjs").exists():
        print(f"rendering effects with {pixelfx}")
        manifest["fx"] = {}
        render_fx(pixelfx, manifest)
    else:
        print(f"no pixelfx checkout at {pixelfx}: keeping the effect sheets already here")
    hud_icons(manifest)
    health_art(manifest)

    text = json.dumps(manifest, indent=2) + "\n"
    (OUT / "manifest.json").write_text(text)
    # The game imports a copy (Vite won't import JSON from public/).
    gen = ROOT / "src" / "generated" / "pixel-art-manifest.json"
    gen.parent.mkdir(parents=True, exist_ok=True)
    gen.write_text(text)
    print(f"wrote {len(manifest['files'])} assets and {len(manifest['fx'])} effects to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
