"""Line-by-line port of src/shared/physics.ts.

Clients replay bomb paths with the TS version, so these must give the same
doubles bit for bit: keep the operation order exactly as in the TS, and use
js_max/js_min wherever the TS uses Math.max/Math.min. Checked against the TS
by tests/test_physics_golden.py.
"""

from __future__ import annotations

import math
from typing import Callable, Iterable, NamedTuple

from .gamemap import COLS, GAME, MAP, ROWS, TILE, Tile, box_key, is_wall
from .jsnum import js_max, js_min

STEP_MICROS = 1_000_000 / 120

IsSolid = Callable[[int, int], bool]


class BombMotion(NamedTuple):
    x: float
    y: float
    dir_x: float
    dir_y: float
    speed: float


def is_in_kick_cone(dx: float, dy: float, dir_x: float, dir_y: float) -> bool:
    distance = math.hypot(dx, dy)
    return distance <= GAME.bombRadius or dx * dir_x + dy * dir_y >= distance * math.cos(GAME.kickHalfAngle)


def solid_with(boxes: Iterable[str]) -> IsSolid:
    keys = boxes if isinstance(boxes, (set, frozenset)) else set(boxes)
    return lambda c, r: is_wall(c, r) or box_key(c, r) in keys


def solid_with_cells(cells: set[tuple[int, int]]) -> IsSolid:
    """Same as solid_with, keyed by (col, row) tuples (faster than strings)."""
    return lambda c, r: is_wall(c, r) or (c, r) in cells


def _hits_solid(x: float, y: float, r: float, is_solid: IsSolid) -> bool:
    c0 = math.floor((x - r) / TILE)
    c1 = math.floor((x + r) / TILE)
    r0 = math.floor((y - r) / TILE)
    r1 = math.floor((y + r) / TILE)
    for row in range(r0, r1 + 1):
        for col in range(c0, c1 + 1):
            if not is_solid(col, row):
                continue
            nx = js_max(col * TILE, js_min(x, (col + 1) * TILE))
            ny = js_max(row * TILE, js_min(y, (row + 1) * TILE))
            dx = x - nx
            dy = y - ny
            if dx * dx + dy * dy < r * r:
                return True
    return False


def bomb_position(m: BombMotion, elapsed_micros: float, is_solid: IsSolid) -> BombMotion:
    if m.speed <= 0 or elapsed_micros <= 0:
        return BombMotion(*m)

    # Floats, not ints: JS has -0, so -dir_x of a 0 must give -0.0.
    x, y, dir_x, dir_y, speed = (float(v) for v in m)
    r = GAME.bombRadius
    friction_per_step = GAME.bombFriction / 120
    steps = math.floor(elapsed_micros / STEP_MICROS)

    i = 0
    while i < steps and speed > 0:
        step_px = speed / 120

        nx = x + dir_x * step_px
        if _hits_solid(nx, y, r, is_solid):
            dir_x = -dir_x
        else:
            x = nx

        ny = y + dir_y * step_px
        if _hits_solid(x, ny, r, is_solid):
            dir_y = -dir_y
        else:
            y = ny

        speed = js_max(0, speed - friction_per_step)
        i += 1

    return BombMotion(x, y, dir_x, dir_y, speed)


def circle_fits(x: float, y: float, r: float, is_solid: IsSolid) -> bool:
    return not _hits_solid(x, y, r, is_solid)


class Blast(NamedTuple):
    cells: list[tuple[int, int]]
    boxes: list[tuple[int, int]]


_DIRS = ((0, -1), (0, 1), (-1, 0), (1, 0))


def blast(col: int, row: int, power: int, has_box: Callable[[int, int], bool]) -> Blast:
    cells = [(col, row)]
    boxes: list[tuple[int, int]] = []
    for dx, dy in _DIRS:
        for step in range(1, power + 1):
            c = col + dx * step
            r = row + dy * step
            if c < 0 or r < 0 or c >= COLS or r >= ROWS:
                break
            if MAP[r][c] == Tile.Wall:
                break
            cells.append((c, r))
            if has_box(c, r):
                boxes.append((c, r))
                break
    return Blast(cells, boxes)
