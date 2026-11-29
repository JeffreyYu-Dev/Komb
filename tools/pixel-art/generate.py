"""Generate the game's pixel art: tiles, players, buttons, icons and lobby UI.

All art is drawn on a small native grid (16px per tile) and saved scaled up
with nearest-neighbour, so every texture lines up with TILE = 48 in
src/shared/map.ts.

    python3 tools/pixel-art/generate.py

Writes to src/public/assets/pixel-art/ (served by Vite at /assets/pixel-art/).
"""

from __future__ import annotations

import json
import random
from pathlib import Path

from PIL import Image, ImageDraw

SCALE = 3  # native 16px -> 48px game tiles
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

GRASS = hx("5aa04c")
GRASS_DARK = hx("4a8c41")
GRASS_LIGHT = hx("7cc05e")
GRASS_SPECK = hx("3f7a3a")

STONE = hx("7483a3")
STONE_LIGHT = hx("a3b1cc")
STONE_TOP = hx("c3cee2")
STONE_DARK = hx("4e5874")
STONE_DEEP = hx("394159")

WOOD = hx("c9803f")
WOOD_LIGHT = hx("e8a960")
WOOD_DARK = hx("8f5228")
WOOD_DEEP = hx("6a3a1f")
NAIL = hx("f3d9a4")

# Player colour sets: body, light, shadow, sprout
PLAYERS = {
    "red": (hx("e2483c"), hx("ff8467"), hx("a32a35"), hx("6cc24a")),
    "blue": (hx("3b7de0"), hx("74b6ff"), hx("27509e"), hx("6cc24a")),
    "green": (hx("49b54f"), hx("8ee375"), hx("2c7a3b"), hx("f0c23a")),
    "yellow": (hx("f0c23a"), hx("ffe789"), hx("b5832a"), hx("6cc24a")),
}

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


# ------------------------------------------------------------------ tiles ---


def ground_tile(seed: int) -> Image.Image:
    rnd = random.Random(seed)
    img = canvas(16, 16)
    rect(img, 0, 0, 16, 16, GRASS)
    # Subtle darker edge so the grid reads without hard lines.
    rect(img, 0, 15, 16, 1, GRASS_DARK)
    rect(img, 15, 0, 1, 16, GRASS_DARK)
    for _ in range(5):
        px(img, rnd.randrange(1, 14), rnd.randrange(1, 14), GRASS_SPECK)
    for _ in range(2):  # little tufts
        x, y = rnd.randrange(2, 12), rnd.randrange(3, 13)
        px(img, x, y, GRASS_LIGHT)
        px(img, x + 2, y, GRASS_LIGHT)
        px(img, x + 1, y - 1, GRASS_LIGHT)
        px(img, x + 1, y, GRASS_DARK)
    return img


def wall_tile() -> Image.Image:
    """Indestructible stone pillar, drawn in 3/4 view (top cap + front)."""
    img = canvas(16, 16)
    rect(img, 0, 0, 16, 16, INK)
    # top cap
    rect(img, 1, 1, 14, 5, STONE_TOP)
    rect(img, 1, 1, 14, 1, WHITE)
    rect(img, 13, 2, 2, 4, STONE_LIGHT)
    px(img, 4, 3, STONE_LIGHT)
    px(img, 9, 4, STONE_LIGHT)
    # front face: two courses of bricks
    rect(img, 1, 6, 14, 9, STONE)
    rect(img, 1, 6, 14, 1, STONE_DARK)  # lip shadow under cap
    rect(img, 1, 10, 14, 1, STONE_DARK)  # mortar line
    rect(img, 6, 7, 1, 3, STONE_DARK)
    rect(img, 10, 11, 1, 4, STONE_DARK)
    rect(img, 3, 11, 1, 4, STONE_DARK)
    # brick highlights
    for x, y in ((2, 7), (7, 7), (4, 11), (11, 11)):
        rect(img, x, y, 2, 1, STONE_LIGHT)
    rect(img, 1, 14, 14, 1, STONE_DEEP)
    return img


def box_tile() -> Image.Image:
    """Breakable wooden crate."""
    img = canvas(16, 16)
    rect(img, 1, 1, 14, 14, INK)
    # lid (top) band
    rect(img, 2, 2, 12, 3, WOOD_LIGHT)
    rect(img, 2, 2, 12, 1, NAIL)
    # front planks
    rect(img, 2, 5, 12, 9, WOOD)
    rect(img, 2, 5, 12, 1, WOOD_DARK)
    rect(img, 2, 9, 12, 1, WOOD_DARK)
    # diagonal brace
    for i in range(8):
        y = 12 - (i * 6) // 7
        px(img, 4 + i, y, WOOD_DEEP)
        px(img, 4 + i, y + 1, WOOD_LIGHT)
    # frame posts
    rect(img, 2, 5, 2, 9, WOOD_DARK)
    rect(img, 12, 5, 2, 9, WOOD_DARK)
    px(img, 2, 5, WOOD_LIGHT)
    px(img, 12, 5, WOOD_LIGHT)
    # nails
    for x, y in ((3, 3), (12, 3), (3, 12), (12, 12)):
        px(img, x, y, NAIL)
    rect(img, 2, 13, 12, 1, WOOD_DEEP)
    return img


def box_break_frames() -> list[Image.Image]:
    """Crate splintering apart, 4 frames."""
    base = box_tile()
    frames = [base]
    rnd = random.Random(7)
    for step in (1, 2, 3):
        f = canvas(16, 16)
        # shrink and scatter chunks of the crate outward
        for cy in range(0, 16, 4):
            for cx in range(0, 16, 4):
                chunk = base.crop((cx, cy, cx + 4, cy + 4))
                dx = (cx - 6) // 3 * step
                dy = (cy - 6) // 3 * step + step
                if rnd.random() < 0.18 * step:
                    continue
                f.alpha_composite(chunk, (max(0, min(12, cx + dx)), max(0, min(12, cy + dy))))
        frames.append(f)
    return frames


# ---------------------------------------------------------------- players ---
# "Sprout" - a round seed creature with a leaf on its head. Original design.

DIRS = ("down", "left", "right", "up")


def player_frame(colors, direction: str, frame: int) -> Image.Image:
    body, light, shade, sprout = colors
    img = canvas(16, 16)
    bob = 1 if frame in (1, 2) else 0  # body dips on walk frames

    # ground shadow
    rect(img, 4, 14, 8, 2, SHADOW)
    rect(img, 3, 15, 10, 1, CLEAR)
    rect(img, 4, 15, 8, 1, SHADOW)

    # feet (stride on walk frames)
    # On a stride one foot lifts (1px tall) while the other stays planted.
    lh, rh = 2, 2
    if frame == 1:
        lh = 1
    elif frame == 2:
        rh = 1
    lx, rx = (5, 9) if direction in ("left", "right") else (4, 9)
    if frame == 1 and direction in ("left", "right"):
        lx -= 1
    if frame == 2 and direction in ("left", "right"):
        rx += 1
    rect(img, lx, 13, 3, lh, INK)
    rect(img, rx, 13, 3, rh, INK)

    oy = 3 + bob
    # body: rounded blob 12x10 with outline
    shape = [
        "...XXXXXX...",
        ".XXbbbbbbXX.",
        "XbbLLbbbbbbX",
        "XbLLbbbbbbbX",
        "XbLbbbbbbbsX",
        "XbbbbbbbbbsX",
        "XbbbbbbbbssX",
        "XsbbbbbbbssX",
        ".XssbbbbssX.",
        "..XXXXXXXX..",
    ]
    stamp(img, shape, {"X": INK, "b": body, "L": light, "s": shade}, 2, oy)

    # sprout on top
    # The leaf trails behind the head when facing sideways.
    leaf = {"X": INK, "g": sprout}
    if direction == "left":
        stamp(img, ["..XXX", ".XggX", "..XX.", "..X.."], leaf, 6, oy - 3)
    elif direction == "right":
        stamp(img, ["XXX..", "XggX.", ".XX..", "..X.."], leaf, 5, oy - 3)
    else:
        stamp(img, ["XX...XX", "XgX.XgX", ".XXXXX.", "...X..."], leaf, 4, oy - 3)

    # face
    eye = {"W": WHITE, "P": INK, "c": hx("ff9fb0")}
    if direction == "down":
        stamp(img, ["WW..WW", "WP..PW"], eye, 5, oy + 3)
        stamp(img, ["c....c"], eye, 4 + 1, oy + 6)
        px(img, 7, oy + 6, INK)
        px(img, 8, oy + 6, INK)
    elif direction == "left":
        stamp(img, ["WW.WW", "PW.PW"], eye, 3, oy + 3)
        px(img, 4, oy + 6, eye["c"])
    elif direction == "right":
        stamp(img, ["WW.WW", "WP.WP"], eye, 8, oy + 3)
        px(img, 11, oy + 6, eye["c"])
    else:  # up: back of the head, just a soft highlight
        rect(img, 9, oy + 2, 2, 1, light)
    return img


def player_sheet(colors) -> Image.Image:
    """Rows: down, left, right, up. Cols: idle, walk A, walk B, walk A again."""
    sheet = canvas(16 * 4, 16 * len(DIRS))
    for r, d in enumerate(DIRS):
        for c, f in enumerate((0, 1, 0, 2)):
            sheet.alpha_composite(player_frame(colors, d, f), (c * 16, r * 16))
    return sheet


def player_portrait(colors) -> Image.Image:
    """24x24 lobby avatar: front pose framed in a rounded badge."""
    img = canvas(24, 24)
    rounded(img, 0, 0, 24, 24, PANEL_LIGHT)
    rect(img, 1, 16, 22, 7, PANEL_DARK)
    px(img, 1, 22, CLEAR)
    px(img, 22, 22, CLEAR)
    rounded(img, 0, 0, 24, 24, CLEAR)  # redraw outline over the fill
    # keep inner fills
    inner = canvas(24, 24)
    rect(inner, 2, 2, 20, 14, PANEL_LIGHT)
    rect(inner, 2, 16, 20, 6, PANEL_DARK)
    inner.alpha_composite(img)
    inner.alpha_composite(player_frame(colors, "down", 0), (4, 5))
    return inner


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


def slot(state: str, colors=None) -> Image.Image:
    """Lobby player slot, 64x20. States: empty, filled, ready."""
    w, h = 64, 20
    img = canvas(w, h)
    if state == "empty":
        rounded(img, 0, 0, w, h, PANEL_DARK, PANEL_DEEP)
        # dashed inner line
        for x in range(4, w - 4, 3):
            px(img, x, 3, PANEL_DEEP)
            px(img, x, h - 4, PANEL_DEEP)
        for y in range(4, h - 4, 3):
            px(img, 3, y, PANEL_DEEP)
            px(img, w - 4, y, PANEL_DEEP)
        img.alpha_composite(icon("user", PANEL_DEEP), (27, 5))
        return img
    rounded(img, 0, 0, w, h, PANEL_DEEP)
    rounded(img, 0, 0, w, h - 2, PANEL_LIGHT)
    rect(img, 1, h - 4, w - 2, 1, PANEL_DARK)
    if colors:
        # coloured stripe and mini avatar
        rect(img, 2, 2, 3, h - 6, colors[0])
        img.alpha_composite(player_frame(colors, "down", 0), (6, 0))
    if state == "ready":
        badge = canvas(14, 12)
        rounded(badge, 0, 0, 14, 12, BUTTONS["primary"][0])
        badge.alpha_composite(icon("check", WHITE), (2, 1))
        img.alpha_composite(badge, (w - 17, 3))
    return img


def lobby_background(w: int = 240, h: int = 135) -> Image.Image:
    """Arena-themed backdrop: sky, clouds, hills and a strip of tiles."""
    rnd = random.Random(42)
    img = canvas(w, h)
    sky = [hx("8fd3ff"), hx("a6dcff"), hx("bde6ff"), hx("d3efff")]
    band = h // 2 // len(sky)
    for i, c in enumerate(sky):
        rect(img, 0, i * band, w, band + 1, c)
    rect(img, 0, len(sky) * band, w, h, sky[-1])

    def cloud(x, y, s):
        for cx, cy, r in ((0, 2, 3), (4, 0, 4), (9, 1, 3), (12, 3, 2)):
            ImageDraw.Draw(img).ellipse(
                [x + cx * s, y + cy * s, x + (cx + r * 2) * s, y + (cy + r * 2) * s], fill=WHITE
            )
        rect(img, x + 1 * s, y + 6 * s, 15 * s, 1, hx("e3f3ff"))

    cloud(14, 10, 1)
    cloud(150, 18, 1)
    cloud(92, 6, 1)
    cloud(200, 4, 1)

    # far and near hills
    d = ImageDraw.Draw(img)
    for x0, r, c in ((-20, 50, hx("8fcf7a")), (70, 60, hx("8fcf7a")), (170, 55, hx("8fcf7a"))):
        d.ellipse([x0, 70, x0 + r * 2, 70 + r * 2], fill=c)
    for x0, r, c in ((20, 45, hx("6fb85c")), (120, 55, hx("6fb85c")), (210, 40, hx("6fb85c"))):
        d.ellipse([x0, 82, x0 + r * 2, 82 + r * 2], fill=c)

    # arena floor strip made from the real tiles
    floor_y = h - 32
    grounds = [ground_tile(s) for s in range(4)]
    for x in range(0, w, 16):
        img.alpha_composite(grounds[(x // 16) % 4], (x, floor_y))
        img.alpha_composite(grounds[(x // 16 + 2) % 4], (x, floor_y + 16))
    wall, box = wall_tile(), box_tile()
    for x in (0, 16, w - 32, w - 16):
        img.alpha_composite(wall, (x, floor_y - 8))
    for x in (48, 64, 160, 176, 192):
        img.alpha_composite(box, (x, floor_y - 6 + rnd.choice((0, 0, 2))))
    # the four sprouts hanging out on the floor
    for i, (name, x) in enumerate((("red", 92), ("blue", 112), ("green", 132), ("yellow", 146))):
        d_ = ("right", "down", "down", "left")[i]
        img.alpha_composite(player_frame(PLAYERS[name], d_, 0), (x - 4 + i * 2, floor_y + 6))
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


# ------------------------------------------------------------------- main ---


def main() -> None:
    manifest: dict = {"scale": SCALE, "tileSize": 16 * SCALE, "files": {}}

    def rec(key, rel, **meta):
        save_meta = {"path": f"assets/pixel-art/{rel}", **meta}
        manifest["files"][key] = save_meta

    # Tiles. tileset.png order matches Tile in map.ts: 0 ground, 1 wall, 2 box.
    grounds = [ground_tile(s) for s in range(4)]
    tileset = canvas(16 * 3, 16)
    # The crate has a 1px transparent margin, so it sits on grass here.
    box_on_ground = grounds[0].copy()
    box_on_ground.alpha_composite(box_tile())
    for i, t in enumerate((grounds[0], wall_tile(), box_on_ground)):
        tileset.alpha_composite(t, (i * 16, 0))
    save(tileset, "tiles/tileset.png")
    rec("tileset", "tiles/tileset.png", frameWidth=48, frameHeight=48, order=["ground", "wall", "box"])

    for i, g in enumerate(grounds):
        save(g, f"tiles/ground_{i}.png")
    rec("ground", "tiles/ground_0.png", variants=[f"tiles/ground_{i}.png" for i in range(4)])
    save(wall_tile(), "tiles/wall.png")
    rec("wall", "tiles/wall.png")
    save(box_tile(), "tiles/box.png")
    rec("box", "tiles/box.png")
    brk = canvas(16 * 4, 16)
    for i, f in enumerate(box_break_frames()):
        brk.alpha_composite(f, (i * 16, 0))
    save(brk, "tiles/box_break.png")
    rec("boxBreak", "tiles/box_break.png", frameWidth=48, frameHeight=48, frames=4)

    # Players
    for name, colors in PLAYERS.items():
        save(player_sheet(colors), f"players/player_{name}.png")
        rec(
            f"player_{name}",
            f"players/player_{name}.png",
            frameWidth=48,
            frameHeight=48,
            rows=list(DIRS),
            cols=["idle", "walkA", "idle", "walkB"],
        )
        save(player_portrait(colors), f"players/portrait_{name}.png")
        rec(f"portrait_{name}", f"players/portrait_{name}.png")

    # Buttons: 64x18 native -> 192x54. 9-slice insets x3: l/r 12, top 12, bottom 15.
    for variant, colors in BUTTONS.items():
        for state in ("normal", "hover", "pressed", "disabled"):
            if state == "disabled" and variant != "neutral":
                continue
            rel = f"ui/button_{variant}_{state}.png"
            save(button(colors, 64, 18, state), rel)
            rec(f"button_{variant}_{state}", rel, nineSlice={"left": 12, "right": 12, "top": 12, "bottom": 15})
    # Square icon button
    for state in ("normal", "hover", "pressed"):
        rel = f"ui/button_square_{state}.png"
        save(button(BUTTONS["secondary"], 18, 18, state), rel)
        rec(f"button_square_{state}", rel)

    for name in ICONS:
        save(icon(name, WHITE), f"ui/icon_{name}.png")
        rec(f"icon_{name}", f"ui/icon_{name}.png")

    # Lobby
    save(panel(), "ui/panel.png")
    rec("panel", "ui/panel.png", nineSlice={"left": 18, "right": 18, "top": 18, "bottom": 24})
    save(slot("empty"), "lobby/slot_empty.png")
    rec("slot_empty", "lobby/slot_empty.png")
    for name, colors in PLAYERS.items():
        save(slot("filled", colors), f"lobby/slot_{name}.png")
        save(slot("ready", colors), f"lobby/slot_{name}_ready.png")
        rec(f"slot_{name}", f"lobby/slot_{name}.png")
        rec(f"slot_{name}_ready", f"lobby/slot_{name}_ready.png")
    save(lobby_background(), "lobby/background.png", scale=4)
    rec("lobby_background", "lobby/background.png", note="960x540")
    save(bg_pattern(), "ui/bg_pattern.png")
    rec("bg_pattern", "ui/bg_pattern.png", note="seamless, repeat it")

    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"wrote {len(manifest['files'])} assets to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
