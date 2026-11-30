"""In-game pixel art on a 24px native grid (shown at 2x, so a tile is 48px).

Tiles and the Sprout characters, lit from the top left like the pixelfx
effects: hard ramp steps, 1px ink outlines, a rim of reflected light.
"""

from __future__ import annotations

import math
import random

from PIL import Image

T = 24  # native tile size
CLEAR = (0, 0, 0, 0)


def hx(s: str, a: int = 255) -> tuple[int, int, int, int]:
    s = s.lstrip("#")
    return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16), a)


INK = hx("1b1426")
WHITE = hx("fff8ec")

LIGHT = (-0.55, -0.65, 0.52)  # top-left, towards the viewer
_n = math.sqrt(sum(c * c for c in LIGHT))
LIGHT = tuple(c / _n for c in LIGHT)


def canvas(w: int, h: int) -> Image.Image:
    return Image.new("RGBA", (w, h), CLEAR)


def px(img, x, y, c):
    if 0 <= x < img.width and 0 <= y < img.height:
        img.putpixel((int(x), int(y)), c)


def rect(img, x, y, w, h, c):
    for j in range(int(y), int(y + h)):
        for i in range(int(x), int(x + w)):
            px(img, i, j, c)


def blend(img, x, y, c, a):
    """Mix colour c over the pixel at (x, y) with alpha a (keeps the pixel's alpha)."""
    if not (0 <= x < img.width and 0 <= y < img.height):
        return
    r, g, b, al = img.getpixel((x, y))
    if al == 0:
        img.putpixel((x, y), (c[0], c[1], c[2], int(255 * a)))
        return
    img.putpixel((x, y), (round(r + (c[0] - r) * a), round(g + (c[1] - g) * a), round(b + (c[2] - b) * a), al))


def step(ramp, u):
    """The ramp colour for u in 0..1: hard steps, no blending."""
    return ramp[max(0, min(len(ramp) - 1, int(u * len(ramp))))]


def value_noise(seed: int, size: int, cell: int):
    """Tileable value noise over a size x size square, as a function (x, y) -> 0..1."""
    rnd = random.Random(seed)
    n = size // cell
    grid = [[rnd.random() for _ in range(n)] for _ in range(n)]

    def f(x, y):
        gx, gy = x / cell, y / cell
        x0, y0 = int(gx) % n, int(gy) % n
        x1, y1 = (x0 + 1) % n, (y0 + 1) % n
        tx, ty = gx - int(gx), gy - int(gy)
        tx, ty = tx * tx * (3 - 2 * tx), ty * ty * (3 - 2 * ty)
        a = grid[y0][x0] + (grid[y0][x1] - grid[y0][x0]) * tx
        b = grid[y1][x0] + (grid[y1][x1] - grid[y1][x0]) * tx
        return a + (b - a) * ty

    return f


# ------------------------------------------------------------------ tiles ---

GRASS = [hx(c) for c in ("2f6b35", "3f8a3c", "4f9e44", "62b04e", "84c95e")]
FLOWERS = [hx("fff3c8"), hx("ffd26a"), hx("ff9fb0")]

STONE = [hx(c) for c in ("2c3047", "3e4560", "55607e", "6f7c9c", "93a1bf", "bfcbe0")]
MOSS = [hx("3f7a3a"), hx("5a9e48")]

WOOD = [hx(c) for c in ("4a2a14", "6a3e1e", "8e5a2c", "b47a40", "d6a060", "efc68a")]
IRON = [hx(c) for c in ("2e3648", "4a5468", "6e7a90", "9aa6ba")]


# One shared, tileable texture field for every ground variant, so any two
# grass tiles meet without a seam; variants only differ in interior details.
_GRASS_FIELD = value_noise(3, T, 8)
_GRASS_FINE = value_noise(9, T, 4)


def ground_tile(seed: int) -> Image.Image:
    """Grass: soft patches of three greens, blade tufts, the odd flower."""
    rnd = random.Random(seed)
    img = canvas(T, T)
    for y in range(T):
        for x in range(T):
            n = _GRASS_FIELD(x, y) * 0.8 + _GRASS_FINE(x, y) * 0.2
            img.putpixel((x, y), GRASS[1] if n < 0.36 else GRASS[2] if n < 0.64 else GRASS[3])
    # details stay off the edges so neighbours still line up
    for _ in range(4):
        x, y = rnd.randrange(3, T - 5), rnd.randrange(4, T - 3)
        px(img, x, y - 1, GRASS[4])
        px(img, x + 2, y - 1, GRASS[4])
        px(img, x + 1, y - 2, GRASS[4])
        px(img, x + 1, y, GRASS[0])
        px(img, x, y, GRASS[1])
        px(img, x + 2, y, GRASS[1])
    for _ in range(5):
        px(img, rnd.randrange(2, T - 2), rnd.randrange(2, T - 2), GRASS[0])
    if seed % 2 == 1:  # a flower on every other variant
        x, y = rnd.randrange(5, T - 6), rnd.randrange(5, T - 6)
        c = FLOWERS[seed % len(FLOWERS)]
        for dx, dy in ((0, -1), (-1, 0), (1, 0), (0, 1)):
            px(img, x + dx, y + dy, c)
        px(img, x, y, FLOWERS[1] if c != FLOWERS[1] else WHITE)
        px(img, x, y + 2, GRASS[0])
    return img


def shadowed(ground: Image.Image) -> Image.Image:
    """Ground with the soft shadow cast by a block in the tile above."""
    img = ground.copy()
    for y in range(9):
        a = 0.55 if y < 6 else 0.55 - (y - 5) * 0.15
        for x in range(T):
            blend(img, x, y, INK, a)
    return img


# Wall neighbour bits: which sides have another wall (off the map counts as wall).
N, E, S, W = 1, 2, 4, 8
TOP_H = 14  # rows of top face above the front face, when the front shows


def wall_tile(mask: int = 0) -> Image.Image:
    """A stone wall cell in 3/4 view that joins its wall neighbours.

    Two faces: a pale top face lit from the top left, and a darker brick front
    face that shows only where the cell below is open. Outlines and bevels
    are drawn only on sides that meet open ground, and the stone texture and
    brick bond line up across cells, so a run of walls reads as one mass.
    """
    img = canvas(T, T)
    front = not (mask & S)
    top_bottom = TOP_H if front else T  # top face rows [0, top_bottom)

    # --- top face
    # paving slabs, 12px rows in a staggered bond; seams sit on the same
    # grid in every cell, so they run on unbroken across a wall
    rect(img, 0, 0, T, top_bottom, STONE[4])
    rnd = random.Random(100 + mask)
    for row_y in (0, 12):
        joints = (4, 16) if row_y == 0 else (10, 22)
        for y in range(row_y, min(row_y + 12, top_bottom)):
            for jx in joints:
                px(img, jx, y, STONE[3])
        if row_y + 11 < top_bottom:
            rect(img, 0, row_y + 11, T, 1, STONE[3])  # seam under the row
            rect(img, 0, row_y + 12 if row_y + 12 < top_bottom else row_y + 11, 0, 0, STONE[5])
        for jx in joints:  # lit edge on the slab after each joint
            for y in range(row_y, min(row_y + 11, top_bottom)):
                px(img, jx + 1, y, STONE[5]) if (y - row_y) % 5 == 0 else None
    # a few worn flecks
    for _ in range(3):
        x, y = rnd.randrange(3, T - 4), rnd.randrange(3, max(4, top_bottom - 3))
        px(img, x, y, STONE[5])
    # bevels where the top face meets open ground: lit on the north and west,
    # shaded on the east; ink outline outside them
    if not mask & N:
        rect(img, 0, 0, T, 1, INK)
        rect(img, 0, 1, T, 1, WHITE)
    if not mask & W:
        rect(img, 0, 0, 1, top_bottom, INK)
        rect(img, 1, 1 if not mask & N else 0, 1, top_bottom - (1 if not mask & N else 0), STONE[5])
    if not mask & E:
        rect(img, T - 1, 0, 1, top_bottom, INK)
        rect(img, T - 2, 1 if not mask & N else 0, 1, top_bottom - (1 if not mask & N else 0), STONE[3])
    # round the exposed outer corners
    if not mask & N and not mask & W:
        px(img, 0, 0, CLEAR)
        px(img, 1, 1, INK)
    if not mask & N and not mask & E:
        px(img, T - 1, 0, CLEAR)
        px(img, T - 2, 1, INK)

    if not front:
        return img

    # --- the edge between the faces: a bright lip, then the shadow under it
    rect(img, 0, TOP_H - 1, T, 1, STONE[5])
    rect(img, 0, TOP_H, T, 1, STONE[0])
    # --- front face: two courses of running-bond bricks, joints every 12px so
    # they continue into neighbouring walls
    fy0, fy1 = TOP_H + 1, T - 1
    rect(img, 0, fy0, T, fy1 - fy0, STONE[2])
    courses = [(fy0, 4, (0, 12)), (fy0 + 4, 4, (6, 18))]
    for y0, h, joints in courses:
        rect(img, 0, y0, T, 1, STONE[3])  # each course lit along its top
        rect(img, 0, y0 + h - 1, T, 1, STONE[1])  # and shaded along its bottom
        for jx in joints:
            rect(img, jx, y0, 1, h, STONE[0])
            px(img, jx + 1, y0, STONE[4])
    rect(img, 0, fy1 - 1, T, 1, STONE[1])
    rect(img, 0, fy1, T, 1, INK)  # base outline on the ground
    if not mask & W:
        rect(img, 0, TOP_H - 1, 1, T - TOP_H + 1, INK)
    if not mask & E:
        rect(img, T - 1, TOP_H - 1, 1, T - TOP_H + 1, INK)
    # moss creeping up at the base here and there
    for x in rnd.sample(range(2, T - 2), 3):
        px(img, x, fy1 - 1, MOSS[x % 2])
        if x % 3 == 0:
            px(img, x, fy1 - 2, MOSS[1])
    return img


def wall_variants() -> list[Image.Image]:
    """All 16 neighbour masks, in mask order (mask = N|E|S|W bits)."""
    return [wall_tile(m) for m in range(16)]


def box_tile(ground: Image.Image | None = None) -> Image.Image:
    """Breakable crate in 3/4 view: a plank lid on top, a plank front below."""
    img = ground.copy() if ground else canvas(T, T)
    if ground:  # contact shadow on the grass
        for x in range(2, T - 1):
            blend(img, x, T - 1, INK, 0.5)
        for y in range(5, T - 1):
            blend(img, T - 1, y, INK, 0.3)
    x0, y0, x1, y1 = 1, 1, T - 2, T - 2  # outline box, inclusive
    lid_bottom = 11  # last row of the lid (top face)
    rect(img, x0, y0, x1 - x0 + 1, y1 - y0 + 1, INK)
    # lid: three planks running left to right, lit edge on each
    rect(img, x0 + 1, y0 + 1, x1 - x0 - 1, lid_bottom - y0, WOOD[4])
    for py in (y0 + 1, y0 + 4, y0 + 7):
        rect(img, x0 + 1, py, x1 - x0 - 1, 1, WOOD[5])
        rect(img, x0 + 1, py + 2, x1 - x0 - 1, 1, WOOD[3])
    for gx, gy in ((6, 3), (14, 6), (9, 9), (17, 3)):
        rect(img, gx, gy, 2, 1, WOOD[3])
    # the lip where the lid meets the front, and the shadow under it
    rect(img, x0 + 1, lid_bottom, x1 - x0 - 1, 1, WOOD[5])
    rect(img, x0 + 1, lid_bottom + 1, x1 - x0 - 1, 1, WOOD[0])
    # front: vertical planks in shade
    fy0, fy1 = lid_bottom + 2, y1 - 1
    rect(img, x0 + 1, fy0, x1 - x0 - 1, fy1 - fy0 + 1, WOOD[2])
    for px0 in (x0 + 1, x0 + 7, x0 + 13):
        rect(img, px0, fy0, 1, fy1 - fy0 + 1, WOOD[3])
        rect(img, px0 + 5, fy0, 1, fy1 - fy0 + 1, WOOD[1])
        rect(img, px0 + 2, fy0 + 3, 2, 1, WOOD[1])
    rect(img, x0 + 1, fy1, x1 - x0 - 1, 1, WOOD[1])
    # iron corner brackets with rivets: on the lid's top corners and the base
    for cx, cy in ((x0 + 1, y0 + 1), (x1 - 3, y0 + 1), (x0 + 1, fy1 - 2), (x1 - 3, fy1 - 2)):
        rect(img, cx, cy, 3, 3, IRON[1])
        px(img, cx, cy, IRON[3])
        px(img, cx + 1, cy + 1, IRON[2])
        px(img, cx + 2, cy + 2, IRON[0])
    return img


# ---------------------------------------------------------------- players ---
# "Sprout": a round seed creature with a two-leaf sprout. Original design.

PLAYER_RAMPS = {
    #           outline-ish dark, shade,    base,     light,    highlight
    "red": [hx(c) for c in ("6a1424", "a32a35", "e2483c", "ff8467", "ffd0bc")],
    "blue": [hx(c) for c in ("1a2a66", "27509e", "3b7de0", "74b6ff", "d0ecff")],
    "green": [hx(c) for c in ("14502a", "2c7a3b", "49b54f", "8ee375", "e0ffc8")],
    "yellow": [hx(c) for c in ("7a4a12", "b5832a", "f0c23a", "ffe789", "fffbe0")],
}
LEAF = [hx(c) for c in ("1f5a2a", "3a8a3c", "6cc24a", "a8e070")]
LEAF_GOLD = [hx(c) for c in ("7a4a12", "c48412", "f0c23a", "ffe789")]  # on the green Sprout
CHEEK = hx("ff9fb0")
FEET = [INK, hx("3a2f4a")]

FW, FH = 24, 28  # frame size
DIRS = ("down", "left", "right", "up")


def sphere(img, cx, cy, rx, ry, ramp, rim=None):
    """A shaded ellipsoid with an ink outline, lit from LIGHT, quantized to the ramp."""
    pts = {}
    for y in range(int(cy - ry - 2), int(cy + ry + 2)):
        for x in range(int(cx - rx - 2), int(cx + rx + 2)):
            dx, dy = (x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry
            d2 = dx * dx + dy * dy
            if d2 <= 1:
                pts[(x, y)] = (dx, dy, d2)
    for (x, y), (dx, dy, d2) in pts.items():
        edge = any((x + ox, y + oy) not in pts for ox, oy in ((1, 0), (-1, 0), (0, 1), (0, -1)))
        if edge:
            px(img, x, y, INK)
            continue
        z = math.sqrt(max(0.0, 1 - d2))
        lam = max(0.0, dx * LIGHT[0] + dy * LIGHT[1] + z * LIGHT[2])
        c = step(ramp[1:4], min(0.999, lam * 1.25 - 0.05))
        # reflected light along the lower right rim
        near_edge = any((x + 2 * ox, y + 2 * oy) not in pts for ox, oy in ((1, 0), (0, 1)))
        if rim and near_edge and dx > 0.2 and dy > 0.15:
            c = rim
        px(img, x, y, c)
    return pts


def eye(img, x, y):
    """A tall ink eye with a white glint."""
    rect(img, x, y, 2, 3, INK)
    px(img, x, y, WHITE)


def player_frame(color: str, direction: str, frame: str, dizzy: bool = False) -> Image.Image:
    """frame: idle0 idle1 walk0 walk1 walk2 walk3. dizzy: X eyes and a wobbly
    mouth (front view only), for a knocked-down player."""
    ramp = PLAYER_RAMPS[color]
    leaf = LEAF_GOLD if color == "green" else LEAF
    img = canvas(FW, FH)
    ground = FH - 2  # feet rest here

    # pose: body squash/stretch and lift, feet offsets, leaf sway
    pose = {
        "idle0": (1.00, 1.00, 0, (0, 0), 0),
        "idle1": (1.04, 0.95, 0, (0, 0), 1),
        "walk0": (0.96, 1.05, 1, (-1, 1), -1),  # contact: stretched, up
        "walk1": (1.05, 0.94, 0, (0, 0), 0),  # down: squashed
        "walk2": (0.96, 1.05, 1, (1, -1), 1),
        "walk3": (1.05, 0.94, 0, (0, 0), 0),
    }[frame]
    sx, sy, lift, (fl, fr), sway = pose

    # ground shadow (translucent)
    for x in range(5, 19):
        u = abs(x + 0.5 - 12) / 7.5
        if u < 1:
            blend(img, x, ground, INK, 0.45 * (1 - u * u))
            if u < 0.7:
                blend(img, x, ground + 1, INK, 0.25 * (1 - u))

    # body
    rx, ry = 8.6 * sx, 7.6 * sy
    cy = ground - 3.0 - ry - lift
    cx = 12.0
    sphere(img, cx, cy, rx, ry, ramp, rim=ramp[3] if direction != "up" else ramp[2])
    top = int(cy - ry)

    # feet: rounded boots in the body's darkest shade, drawn over the body's base.
    # Sideways they stride along x; front/back the lifted one steps up.
    side = direction in ("left", "right")
    sgn = -1 if direction == "left" else 1

    def foot(x, y):
        rect(img, x, y, 5, 3, INK)
        px(img, x, y + 2, CLEAR if img.getpixel((x, y + 2))[3] == 0 else img.getpixel((x, y + 2)))
        rect(img, x + 1, y + 1, 3, 1, ramp[0])
        px(img, x + 1, y + 1, ramp[1])
        px(img, x, y + 2, INK)
        px(img, x + 4, y + 2, INK)

    if side:
        # walk0: feet spread mid-stride; walk2: passing, the front foot lifted
        if frame == "walk0":
            feet = ((4, 0), (14, 0))
        elif frame == "walk2":
            front = 1 if sgn > 0 else 0
            feet = tuple((x, 1 if i == front else 0) for i, x in enumerate((7, 11)))
        else:
            feet = ((6, 0), (12, 0))
        for x, up in feet:
            foot(x, ground - 3 - up)
    else:
        for i, off in enumerate((fl, fr)):
            fx = 6 if i == 0 else 13
            foot(fx, ground - 3 - (1 if off < 0 else 0))

    # specular highlight, top left
    if direction != "up":
        hx_, hy_ = int(cx - rx * 0.45), int(cy - ry * 0.5)
        px(img, hx_, hy_, ramp[4])
        px(img, hx_ + 1, hy_, ramp[4])
        px(img, hx_, hy_ + 1, ramp[4])

    # sprout: a stem and leaves that sway against the body's bob
    stem_x = int(cx) if not side else int(cx) - sgn
    px(img, stem_x, top, INK)
    px(img, stem_x, top - 1, leaf[0])
    px(img, stem_x, top - 2, leaf[1])

    def leaf_shape(x0, y0, mirror):
        rows = [".oo..", "ollo.", "olmmo", ".ommo", "..oo."]
        for j, row in enumerate(rows):
            for i, ch in enumerate(row):
                xi = x0 + (4 - i if mirror else i)
                c = {"o": INK, "l": leaf[3], "m": leaf[2]}.get(ch)
                if c:
                    px(img, xi, y0 + j, c)

    ly = top - 6
    if side:
        # one leaf trailing behind
        if sgn > 0:
            leaf_shape(stem_x - 5 + sway, ly + 1, False)
        else:
            leaf_shape(stem_x + 1 + sway, ly + 1, True)
    else:
        leaf_shape(stem_x - 5 + sway, ly + 1, False)
        leaf_shape(stem_x + 1 + sway, ly + 1, True)
    px(img, stem_x, top - 3, leaf[1])

    # face
    ey = int(cy - 1)
    if direction == "down" and dizzy:
        for ex in (int(cx) - 5, int(cx) + 2):
            for i in range(3):
                px(img, ex + i, ey - 1 + i, INK)
                px(img, ex + 2 - i, ey - 1 + i, INK)
        rect(img, int(cx) - 7, ey + 2, 2, 1, CHEEK)
        rect(img, int(cx) + 5, ey + 2, 2, 1, CHEEK)
        for i, dy in enumerate((1, 0, 0, 1)):
            px(img, int(cx) - 2 + i, ey + 3 + dy, INK)
    elif direction == "down":
        eye(img, int(cx) - 4, ey - 1)
        eye(img, int(cx) + 2, ey - 1)
        rect(img, int(cx) - 6, ey + 2, 2, 1, CHEEK)
        rect(img, int(cx) + 4, ey + 2, 2, 1, CHEEK)
        px(img, int(cx) - 1, ey + 3, INK)
        px(img, int(cx), ey + 3, INK)
    elif side:
        ex = int(cx) + 3 * sgn
        eye(img, ex - (1 if sgn < 0 else 0), ey - 1)
        eye(img, ex - 4 * sgn - (1 if sgn < 0 else 0), ey - 1)
        rect(img, ex + 2 * sgn - (1 if sgn < 0 else 0), ey + 2, 2, 1, CHEEK)
        px(img, ex - sgn, ey + 3, INK)
    else:  # up: the back, a darker seam where the leaves grow from
        px(img, int(cx), top + 2, ramp[1])
        px(img, int(cx), top + 3, ramp[1])
    return img


PLAYER_FRAMES = ("idle0", "idle1", "walk0", "walk1", "walk2", "walk3")


def player_sheet(color: str) -> Image.Image:
    """Rows: down, left, right, up. Cols: idle0, idle1, walk0..walk3."""
    sheet = canvas(FW * len(PLAYER_FRAMES), FH * len(DIRS))
    for r, d in enumerate(DIRS):
        for c, f in enumerate(PLAYER_FRAMES):
            sheet.alpha_composite(player_frame(color, d, f), (c * FW, r * FH))
    return sheet


def aim_arrow() -> Image.Image:
    """A white chevron pointing right (tinted in game)."""
    rows = [
        "XX....",
        "XWX...",
        "XWWX..",
        ".XWWX.",
        "..XWWX",
        ".XWWX.",
        "XWWX..",
        "XWX...",
        "XX....",
    ]
    img = canvas(6, 9)
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            if ch == "X":
                px(img, x, y, INK)
            elif ch == "W":
                px(img, x, y, WHITE)
    return img
