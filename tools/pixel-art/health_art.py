"""Health art on the in-game 24px grid (saved at 2x by generate.py).

  - heart_full / heart_empty: HUD hearts (9x8).
  - pip_full / pip_empty: little hearts shown over a player's head after a hit (7x6).
  - hurt sheet: a knocked-down Sprout, dizzy, with stars circling its sprout.
  - heart_break: a heart pops up over the head, cracks and falls apart.
  - ko: an eliminated Sprout bursts into a puff of smoke and its ghost floats off.

Effects are drawn frame by frame here instead of with pixelfx, in the same
style: hard ramp steps, ink outlines, a white hero frame, ending empty.
"""

from __future__ import annotations

import math
import random

from PIL import Image

import game_art as ga
from game_art import INK, WHITE, canvas, hx, px, rect, blend

HEART = [hx(c) for c in ("6a1424", "a32a35", "e2483c", "ff8467", "ffd0bc")]
HEART_EMPTY = [hx(c) for c in ("1b1426", "2e2340", "4a3c63", "5d5a74", "8d8aa3")]
STAR = [hx(c) for c in ("a8680f", "e8a218", "ffd23c", "fff08a")]
SMOKE = [hx(c) for c in ("5d5a74", "8d8aa3", "bdbad0", "e4e1f0")]
GHOST = [hx(c) for c in ("8d8aa3", "c9c5dc", "eeeaf8")]

BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]]


def stamp(img, rows, colors, ox=0, oy=0):
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            c = colors.get(ch)
            if c:
                px(img, ox + x, oy + y, c)


def dither(img: Image.Image, keep: float) -> Image.Image:
    """Fade by dropping pixels on a 4x4 Bayer pattern: keep=1 all, 0 none."""
    out = img.copy()
    for y in range(out.height):
        for x in range(out.width):
            if out.getpixel((x, y))[3] and (BAYER[y % 4][x % 4] + 0.5) / 16 >= keep:
                out.putpixel((x, y), (0, 0, 0, 0))
    return out


# ----------------------------------------------------------------- hearts ---

HEART_ROWS = [
    ".OOO.OOO.",
    "OHLMOMMMO",
    "OLMMMMMMO",
    "OMMMMMMDO",
    ".OMMMMDO.",
    "..OMMDO..",
    "...ODO...",
    "....O....",
]

PIP_ROWS = [
    ".OO.OO.",
    "OHMOMMO",
    "OMMMMDO",
    ".OMMDO.",
    "..ODO..",
    "...O...",
]


def heart_colors(ramp):
    return {"O": INK, "D": ramp[1], "M": ramp[2], "L": ramp[3], "H": ramp[4]}


def heart(full: bool = True) -> Image.Image:
    img = canvas(9, 8)
    stamp(img, HEART_ROWS, heart_colors(HEART if full else HEART_EMPTY))
    return img


def pip(full: bool = True) -> Image.Image:
    img = canvas(7, 6)
    stamp(img, PIP_ROWS, heart_colors(HEART if full else HEART_EMPTY))
    return img


# ------------------------------------------------------------- dizzy pose ---

HURT_FRAMES = 4


def small_star(img, x, y, c, big=False):
    """A 3x3 plus (5x5 with tips when big) with an ink outline."""
    pts = [(0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)]
    if big:
        pts += [(2, 0), (-2, 0), (0, 2), (0, -2)]
    for dx, dy in pts:
        for ox, oy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            if (dx + ox, dy + oy) not in pts:
                px(img, x + dx + ox, y + dy + oy, INK)
    for dx, dy in pts:
        px(img, x + dx, y + dy, c)
    px(img, x, y, STAR[3])


def hurt_sheet(color: str) -> Image.Image:
    """HURT_FRAMES frames in a row: the front pose, squashed, with X eyes and
    three stars circling over its head (behind the sprout when on the far side)."""
    sheet = canvas(ga.FW * HURT_FRAMES, ga.FH)
    for f in range(HURT_FRAMES):
        body = ga.player_frame(color, "down", "idle1" if f % 2 else "walk1", dizzy=True)
        frame = canvas(ga.FW, ga.FH)
        stars = []
        for i in range(3):
            a = (f / HURT_FRAMES + i / 3) * math.tau
            sx, sy = 12 + math.cos(a) * 8, 4 + math.sin(a) * 2
            stars.append((math.sin(a), round(sx), round(sy), i == 0))
        for depth, x, y, big in sorted(stars):
            if depth < 0:  # far side: behind the body
                small_star(frame, x, y, STAR[1])
        frame.alpha_composite(body)
        for depth, x, y, big in sorted(stars):
            if depth >= 0:
                small_star(frame, x, y, STAR[2], big)
        sheet.alpha_composite(frame, (f * ga.FW, 0))
    return sheet


# ------------------------------------------------------------ heart break ---

HB_W, HB_H = 32, 30  # frame; anchor at the bottom centre (16, 30)
HB_FRAMES = 12


def heart_break_sheet() -> tuple[Image.Image, dict]:
    """A heart pops up, a white crack runs down it, the halves tip apart and fall."""
    big = heart(True)
    # the crack: a zigzag down the middle (column per row)
    crack = [4, 4, 5, 4, 3, 4, 4, 4]
    left, right = canvas(9, 8), canvas(9, 8)
    for y in range(8):
        for x in range(9):
            c = big.getpixel((x, y))
            if c[3]:
                (left if x < crack[y] or (x == crack[y] and y % 2) else right).putpixel((x, y), c)
    white = canvas(9, 8)
    for y in range(8):
        for x in range(9):
            if big.getpixel((x, y))[3]:
                white.putpixel((x, y), WHITE if big.getpixel((x, y)) != INK else INK)
    cracked = big.copy()
    for y, x in enumerate(crack):
        if 0 < y < 7:
            px(cracked, x, y, WHITE)

    frames = []
    base_x, base_y = (HB_W - 9) // 2, 10
    for f in range(HB_FRAMES):
        img = canvas(HB_W, HB_H)
        if f == 0:  # pop in, white hero frame, a little low
            img.alpha_composite(white, (base_x, base_y + 4))
        elif f < 3:  # overshoot then settle
            img.alpha_composite(big, (base_x, base_y - (1 if f == 1 else 0)))
        elif f < 5:  # cracked, a shiver
            img.alpha_composite(cracked, (base_x + (1 if f == 3 else 0), base_y))
            if f == 3:
                for dx, dy in ((-2, 2), (10, 2), (4, -2)):
                    px(img, base_x + dx, base_y + dy, WHITE)
        else:  # halves tip apart and fall, fading out
            t = (f - 4) / (HB_FRAMES - 4)
            for half, sgn in ((left, -1), (right, 1)):
                rot = half.rotate(-sgn * 70 * t, resample=Image.NEAREST, expand=True)
                dx = sgn * (1 + 7 * t)
                dy = -2 * math.sin(math.pi * min(t * 2, 1)) + 16 * t * t
                ox = round(base_x + 4.5 + dx - rot.width / 2)
                oy = round(base_y + 4 + dy - rot.height / 2)
                img.alpha_composite(dither(rot, 1 - max(0, (t - 0.45) / 0.55)), (ox, oy))
        frames.append(img)
    sheet = canvas(HB_W * HB_FRAMES, HB_H)
    for i, fr in enumerate(frames):
        sheet.alpha_composite(fr, (i * HB_W, 0))
    meta = {"frames": HB_FRAMES, "fps": 16, "loop": False, "frameSize": (HB_W, HB_H), "pivot": (HB_W / 2, HB_H)}
    return sheet, meta


# --------------------------------------------------------------------- KO ---

KO_W, KO_H = 48, 64  # anchor at the feet (24, 58)
KO_FEET = 58
KO_FRAMES = 18


def ghost(img, cx, top, phase, keep):
    """A little round ghost with a sprout, tail wiggling with phase."""
    g = canvas(16, 18)
    rows = [
        "....OOOO....",
        "..OOHHHLOO..",
        ".OHHHHHLLMO.",
        ".OHHHHHLLMO.",
        "OHHHHHHLLLMO",
        "OHHHHHHLLLMO",
        "OHHHHHLLLLMO",
        "OLLLLLLLLMMO",
        "OLLLLLLLLMMO",
        "OMLLLLLLMMMO",
    ]
    stamp(g, rows, {"O": INK, "H": GHOST[2], "L": GHOST[1], "M": GHOST[0]}, 2, 4)
    # eyes and an "o" mouth
    for ex in (5, 9):
        rect(g, ex, 8, 1, 2, INK)
    px(g, 7, 11, INK)
    # sprout
    px(g, 8, 3, INK)
    px(g, 8, 2, ga.LEAF[1])
    stamp(g, [".OO", "OLO", "OO."], {"O": INK, "L": ga.LEAF[2]}, 9, 0)
    stamp(g, ["OO.", "OLO", ".OO"], {"O": INK, "L": ga.LEAF[2]}, 5, 0)
    # wiggly tail: three scallops shifting with phase
    for i in range(12):
        x = 2 + i
        wave = 1 if (i // 2 + phase) % 2 else 0
        for y in range(14, 15 + wave):
            px(g, x, y, GHOST[1] if 0 < i < 11 else INK)
        px(g, x, 15 + wave, INK)
    img.alpha_composite(dither(g, keep), (round(cx - 8), round(top)))


def puff(img, cx, cy, r, c_top, c_bot, keep):
    """A round smoke ball, lit on top, with a soft (dithered) fade."""
    ball = canvas(int(2 * r + 3), int(2 * r + 3))
    o = r + 1
    for y in range(ball.height):
        for x in range(ball.width):
            dx, dy = x + 0.5 - o, y + 0.5 - o
            if dx * dx + dy * dy <= r * r:
                ball.putpixel((x, y), c_top if dy < -r * 0.2 + dx * 0.3 else c_bot)
    img.alpha_composite(dither(ball, keep), (round(cx - o), round(cy - o)))


def ko_sheet(color: str) -> tuple[Image.Image, dict]:
    """Eliminated: a white flash in the player's shape, a burst of smoke and
    player-coloured sparks, and the Sprout's ghost floats up and fades."""
    rnd = random.Random(7)
    ramp = ga.PLAYER_RAMPS[color]
    body = ga.player_frame(color, "down", "walk1", dizzy=True)
    flash = canvas(ga.FW, ga.FH)
    for y in range(ga.FH):
        for x in range(ga.FW):
            a = body.getpixel((x, y))[3]
            if a > 200:
                flash.putpixel((x, y), WHITE)
    bx, by = (KO_W - ga.FW) // 2, KO_FEET + 2 - ga.FH  # body placed so its feet sit on the anchor

    puffs = []
    for i in range(9):
        a = i / 9 * math.tau + rnd.uniform(-0.2, 0.2)
        puffs.append((a, rnd.uniform(9, 15), rnd.uniform(3.5, 5.5), rnd.uniform(0.75, 1.0)))
    sparks = [(rnd.uniform(0, math.tau), rnd.uniform(14, 22), rnd.randrange(2)) for _ in range(10)]

    frames = []
    cx, cy = KO_W / 2, KO_FEET - 9  # body centre
    for f in range(KO_FRAMES):
        t = f / (KO_FRAMES - 1)
        img = canvas(KO_W, KO_H)
        if f == 0:
            img.alpha_composite(flash, (bx, by))
        elif f == 1:  # flash swells into a white ball
            puff(img, cx, cy, 10, WHITE, WHITE, 1)
        else:
            u = (f - 2) / (KO_FRAMES - 3)
            # smoke ring expands, rises a touch and thins out
            for a, dist, r, life in puffs:
                k = min(1, u / life)
                d = dist * (1 - (1 - min(1, u * 2.2)) ** 3)
                rr = r * (1 + 0.6 * k) * (1 - 0.5 * k * k)
                keep = 1 - max(0, (k - 0.35) / 0.65)
                if keep > 0 and rr > 0.8:
                    puff(img, cx + math.cos(a) * d, cy + math.sin(a) * d * 0.7 - 6 * k, rr, SMOKE[3], SMOKE[1], keep)
            if f < 4:
                puff(img, cx, cy, 8 - 3 * (f - 2), WHITE, SMOKE[3], 1)
            # sparks in the player's colours fly out and wink off
            for a, sp, big in sparks:
                if u > 0.55:
                    continue
                d = sp * (1 - (1 - u / 0.55) ** 2)
                x, y = cx + math.cos(a) * d, cy + math.sin(a) * d * 0.8 + 10 * u * u
                c = ramp[3] if (f + big) % 2 else ramp[4]
                if big and u < 0.35:
                    small_star(img, round(x), round(y), c)
                else:
                    px(img, round(x), round(y), c)
            # the ghost rises out of the smoke, swaying
            if f >= 3:
                g = (f - 3) / (KO_FRAMES - 4)
                top = cy - 12 - 30 * (1 - (1 - g) ** 2)
                gx = cx + math.sin(g * math.tau * 1.25) * 3
                keep = 1 if g < 0.6 else 1 - (g - 0.6) / 0.4
                if g < 0.12:
                    keep = g / 0.12
                if keep > 0.02:
                    ghost(img, gx, top, f // 2, keep)
        frames.append(img)
    sheet = canvas(KO_W * KO_FRAMES, KO_H)
    for i, fr in enumerate(frames):
        sheet.alpha_composite(fr, (i * KO_W, 0))
    meta = {"frames": KO_FRAMES, "fps": 14, "loop": False, "frameSize": (KO_W, KO_H), "pivot": (KO_W / 2, KO_FEET)}
    return sheet, meta
