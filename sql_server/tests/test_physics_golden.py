"""The Python physics port must match the TypeScript bit for bit.

Vectors come from tests/golden/gen_physics_vectors.mjs (committed). With node
on PATH, test_fresh_seed regenerates them with another seed as well.
"""

from __future__ import annotations

import json
import shutil
import struct
import subprocess
from pathlib import Path

import pytest

from poptag_sql.shared.gamemap import COLS, MAP, ROWS, Tile, apply_power_up, pick_power_up
from poptag_sql.shared.physics import BombMotion, blast, bomb_position, is_in_kick_cone, solid_with_cells

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
VECTORS = HERE / "golden" / "physics_vectors.json"

# Same order as allBoxes in the generator: the boxes of MAP, row-major.
ALL_BOXES = [(c, r) for r in range(ROWS) for c in range(COLS) if MAP[r][c] == Tile.Box]


def _boxes(mask: str) -> set[tuple[int, int]]:
    return {b for b, bit in zip(ALL_BOXES, mask) if bit == "1"}


def _dec(o):
    if isinstance(o, dict):
        if set(o) == {"f"}:
            return struct.unpack("<d", bytes.fromhex(o["f"]))[0]
        return {k: _dec(v) for k, v in o.items()}
    if isinstance(o, list):
        return [_dec(v) for v in o]
    return o


def _bits(v) -> bytes:
    return struct.pack("<d", float(v))


def _motion(d) -> BombMotion:
    return BombMotion(d["x"], d["y"], d["dirX"], d["dirY"], d["speed"])


def _same(py: BombMotion, ts: dict, ctx) -> None:
    for name, key in (("x", "x"), ("y", "y"), ("dir_x", "dirX"), ("dir_y", "dirY"), ("speed", "speed")):
        assert _bits(getattr(py, name)) == _bits(ts[key]), f"{name} differs: {getattr(py, name)!r} vs {ts[key]!r} in {ctx}"


def _check(data) -> None:
    for case in data["bombCases"]:
        solid = solid_with_cells(_boxes(case["boxes"]))
        _same(bomb_position(_motion(case["motion"]), case["elapsed"], solid), case["out"], case["motion"])

    for case in data["chainCases"]:
        solid = solid_with_cells(_boxes(case["boxes"]))
        mid = bomb_position(_motion(case["motion"]), case["t1"], solid)
        _same(mid, case["mid"], "chain mid")
        solid2 = solid_with_cells(_boxes(case["fewer"]))
        _same(bomb_position(mid, case["t2"], solid2), case["out"], "chain out")

    for case in data["blastCases"]:
        boxes = _boxes(case["boxes"])
        got = blast(case["col"], case["row"], case["power"], lambda c, r: (c, r) in boxes)
        assert [list(c) for c in got.cells] == case["out"]["cells"]
        assert [list(b) for b in got.boxes] == case["out"]["boxes"]

    for case in data["coneCases"]:
        assert is_in_kick_cone(case["dx"], case["dy"], case["fx"], case["fy"]) == case["out"]

    for case in data["pickCases"]:
        assert pick_power_up(case["roll"]) == case["out"], case

    for case in data["applyCases"]:
        s = case["stats"]
        got = apply_power_up({"bomb_power": s["bombPower"], "speed": s["speed"], "max_bombs": s["maxBombs"]}, case["kind"])
        o = case["out"]
        assert (got["bomb_power"], got["speed"], got["max_bombs"]) == (o["bombPower"], o["speed"], o["maxBombs"])


def test_committed_vectors():
    _check(_dec(json.loads(VECTORS.read_text())))


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_fresh_seed(tmp_path):
    out = tmp_path / "v.json"
    subprocess.run(
        ["node", str(HERE / "golden" / "gen_physics_vectors.mjs"), "987654", str(out)],
        cwd=ROOT, check=True, capture_output=True,
    )
    _check(_dec(json.loads(out.read_text())))
