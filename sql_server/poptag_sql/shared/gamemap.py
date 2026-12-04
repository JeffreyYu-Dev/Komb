"""Port of src/shared/map.ts (keep in sync; see tests/test_physics_golden.py)."""

from __future__ import annotations

import math

TILE = 48
COLS = 15
ROWS = 13
MAP_W = COLS * TILE
MAP_H = ROWS * TILE


class Tile:
    Ground = 0
    Wall = 1
    Box = 2


# fmt: off
MAP: tuple[tuple[int, ...], ...] = (
    (0,0,2,2,2,0,2,1,2,0,2,2,2,0,0),
    (0,1,2,1,2,1,2,2,2,1,2,1,2,1,0),
    (2,2,2,2,0,2,2,0,2,2,0,2,2,2,2),
    (1,1,2,1,2,1,0,1,0,1,2,1,2,1,1),
    (2,2,0,2,2,2,1,2,2,0,2,2,0,2,2),
    (0,1,2,1,2,2,2,0,1,2,2,1,2,1,0),
    (2,2,2,0,2,1,2,2,2,1,2,0,2,2,2),
    (0,1,2,1,2,2,1,0,2,2,2,1,2,1,0),
    (2,2,0,2,2,0,2,2,1,2,2,2,0,2,2),
    (1,1,2,1,2,1,0,1,0,1,2,1,2,1,1),
    (2,2,2,2,0,2,2,0,2,2,0,2,2,2,2),
    (0,1,2,1,2,1,2,2,2,1,2,1,2,1,0),
    (0,0,2,2,2,0,2,1,2,0,2,2,2,0,0),
)
# fmt: on

SPAWNS: tuple[tuple[int, int], ...] = ((0, 0), (COLS - 1, ROWS - 1), (COLS - 1, 0), (0, ROWS - 1))


class GAME:
    countdownMicros = 3_000_000  # from the start of a game until players can act
    playerRadius = 16
    maxHealth = 3
    knockdownMicros = 1_000_000
    invincibilityMicros = 3_000_000
    playerSpeed = 180
    speedStep = 30
    maxSpeed = 330

    bombRadius = 12
    bombPower = 2
    maxBombPower = 8
    maxBombs = 1
    maxBombsCap = 6
    fuseMs = 3000

    kickSpeeds = (160, 260, 360)
    maxKickSpeed = 600
    bombFriction = 120
    kickReach = 20
    kickHalfAngle = (25 * math.pi) / 180

    powerupDropChance = 0.35


class PowerUp:
    BiggerRadius = 1
    RollerSkates = 2
    WaterBalloon = 3
    UltraBalloon = 4
    IceSkates = 5


# stat name (Python column) -> (base, step, max)
STATS = {
    "bomb_power": (GAME.bombPower, 1, GAME.maxBombPower),
    "speed": (GAME.playerSpeed, GAME.speedStep, GAME.maxSpeed),
    "max_bombs": (GAME.maxBombs, 1, GAME.maxBombsCap),
}

# kind -> (stat, effect, weight), in the key order JS Object.keys gives.
POWERUPS: dict[int, tuple[str, str, int]] = {
    PowerUp.BiggerRadius: ("bomb_power", "add", 4),
    PowerUp.RollerSkates: ("speed", "add", 4),
    PowerUp.WaterBalloon: ("max_bombs", "add", 4),
    PowerUp.UltraBalloon: ("bomb_power", "max", 1),
    PowerUp.IceSkates: ("speed", "max", 1),
}


def apply_power_up(stats: dict, kind: int) -> dict:
    """Stats after picking up `kind` (keys bomb_power, speed, max_bombs). Unknown kinds change nothing."""
    d = POWERUPS.get(kind)
    if d is None:
        return stats
    stat, effect, _ = d
    _, step, mx = STATS[stat]
    value = mx if effect == "max" else min(stats[stat] + step, mx)
    return {**stats, stat: value}


def pick_power_up(roll: float) -> int:
    kinds = list(POWERUPS)
    total = sum(POWERUPS[k][2] for k in kinds)
    left = roll * total
    for k in kinds:
        left -= POWERUPS[k][2]
        if left < 0:
            return k
    return kinds[-1]


def tile_center(col: int, row: int) -> tuple[float, float]:
    return (col * TILE + TILE / 2, row * TILE + TILE / 2)


def to_tile(px: float) -> int:
    return math.floor(px / TILE)


def box_key(col: int, row: int) -> str:
    return f"{col},{row}"


def in_bounds(col: int, row: int) -> bool:
    return col >= 0 and row >= 0 and col < COLS and row < ROWS


def is_wall(col: int, row: int) -> bool:
    return not in_bounds(col, row) or MAP[row][col] == Tile.Wall
