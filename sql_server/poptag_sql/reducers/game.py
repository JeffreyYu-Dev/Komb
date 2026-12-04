"""Port of spacetimedb/src/reducers/game/*."""

from __future__ import annotations

import math

from .. import config
from ..db import SenderError, Tx
from ..shared.gamemap import (
    COLS, GAME, MAP, MAP_H, MAP_W, ROWS, SPAWNS, STATS, Tile,
    apply_power_up, pick_power_up, tile_center, to_tile,
)
from ..shared.jsnum import js_max, js_min
from ..shared.physics import BombMotion, IsSolid, blast, bomb_position, is_in_kick_cone, solid_with_cells
from .registry import reducer

WORLD_W = MAP_W
WORLD_H = MAP_H

# How often a NaN position was ignored (see move_player). Read by /metrics.
NAN_MOVES_IGNORED = 0


def can_act(tx: Tx, player: dict, now: int) -> bool:
    """Not before the start countdown is over, not while knocked down or out."""
    game = tx.tables.game.find(player["game_id"])
    if not game or now < game["started_at"] + GAME.countdownMicros:
        return False
    return player["health"] > 0 and (player["hit_at"] is None or now - player["hit_at"] >= GAME.knockdownMicros)


def _unit(x: float, y: float):
    length = math.hypot(x, y)
    return None if length < 0.001 else (x / length, y / length)


def game_solid(tx: Tx, game_id: int) -> IsSolid:
    return solid_with_cells({(b["col"], b["row"]) for b in tx.tables.game_box.filter("game_id", game_id)})


def _motion(b: dict) -> BombMotion:
    return BombMotion(b["x"], b["y"], b["dir_x"], b["dir_y"], b["speed"])


def running_game(tx: Tx, lobby_id: str) -> dict | None:
    rows = tx.tables.game.filter("lobby_id", lobby_id)
    g = rows[0] if rows else None
    return g if g and g["winner_name"] is None else None


def _unready_lobby(tx: Tx, lobby_id: str) -> None:
    for lp in tx.tables.lobby_player.filter("lobby_id", lobby_id):
        if lp["ready"]:
            tx.tables.lobby_player.update(lp, {**lp, "ready": 0})


def check_win(tx: Tx, game_id: int) -> None:
    game = tx.tables.game.find(game_id)
    if not game:
        return
    players = tx.tables.game_player.filter("game_id", game_id)
    if not players:
        end_game(tx, game_id)
        return
    survivors = [p for p in players if p["health"] > 0]
    if game["winner_name"] is not None or len(survivors) > 1:
        return
    if survivors:
        p = tx.tables.player.find(survivors[0]["id"])
        winner = p["username"] if p else "Player"
    else:
        winner = ""  # a draw
    tx.tables.game.update(game, {**game, "winner_name": winner})
    _unready_lobby(tx, game["lobby_id"])


def end_game(tx: Tx, game_id: int) -> None:
    game = tx.tables.game.find(game_id)
    if not game:
        return
    t = tx.tables
    for gp in t.game_player.filter("game_id", game_id):
        t.game_player.delete(gp)
    for pos in t.game_player_pos.filter("game_id", game_id):
        t.game_player_pos.delete(pos)
    for b in t.game_box.filter("game_id", game_id):
        t.game_box.delete(b)
    for b in t.game_bomb.filter("game_id", game_id):
        t.game_bomb.delete(b)  # also cancels its timer
    for p in t.game_powerup.filter("game_id", game_id):
        t.game_powerup.delete(p)
    t.game.delete(game)
    if game["winner_name"] is None:
        _unready_lobby(tx, game["lobby_id"])


def remove_from_game(tx: Tx, ident: bytes) -> None:
    gp = tx.tables.game_player.find(ident)
    if not gp:
        return
    t = tx.tables
    t.game_player.delete(gp)
    pos = t.game_player_pos.find(ident)
    if pos:
        t.game_player_pos.delete(pos)
    game = t.game.find(gp["game_id"])
    if game and game["player_count"] > 0:
        t.game.update(game, {**game, "player_count": game["player_count"] - 1})
    check_win(tx, gp["game_id"])


@reducer("start_game")
def start_game(tx: Tx) -> None:
    t = tx.tables
    me = t.lobby_player.find(tx.sender)
    if not me:
        raise SenderError("You are not in a lobby")
    lobby = t.lobby.find(me["lobby_id"])
    if not lobby or lobby["host"] != tx.sender:
        raise SenderError("Only the host can start the game")
    if running_game(tx, lobby["code"]):
        raise SenderError("The game has already started")

    players = sorted(t.lobby_player.filter("lobby_id", lobby["code"]), key=lambda p: p["joined_at"])
    if len(players) < config.MIN_PLAYERS:
        raise SenderError(f"Need at least {config.MIN_PLAYERS} players to start")
    if any(not p["ready"] for p in players):
        raise SenderError("Everyone must be ready to start")

    finished = t.game.filter("lobby_id", lobby["code"])
    if finished:
        end_game(tx, finished[0]["id"])

    game = t.game.insert({"id": None, "lobby_id": lobby["code"], "started_at": tx.now, "winner_name": None,
                          "player_count": len(players)})
    for row in range(ROWS):
        for col in range(COLS):
            if MAP[row][col] == Tile.Box:
                t.game_box.insert({"id": None, "game_id": game["id"], "col": col, "row": row})

    for i, p in enumerate(players):
        col, row = SPAWNS[i % len(SPAWNS)]
        x, y = tile_center(col, row)
        t.game_player.insert({
            "id": p["id"], "game_id": game["id"], "x": float(x), "y": float(y),
            "speed": float(STATS["speed"][0]), "bomb_power": STATS["bomb_power"][0],
            "max_bombs": STATS["max_bombs"][0], "health": GAME.maxHealth, "hit_at": None,
            "kills": 0, "hits": 0,
        })
        t.game_player_pos.insert({"id": p["id"], "game_id": game["id"], "x": float(x), "y": float(y)})

    check_win(tx, game["id"])  # starting alone wins straight away (for now)


@reducer("end_game_early")
def end_game_early(tx: Tx) -> None:
    gp = tx.tables.game_player.find(tx.sender)
    if not gp:
        raise SenderError("You are not in a game")
    game = tx.tables.game.find(gp["game_id"])
    lobby = game and tx.tables.lobby.find(game["lobby_id"])
    if not lobby or lobby["host"] != tx.sender:
        raise SenderError("Only the host can end the game")
    end_game(tx, gp["game_id"])


@reducer("leave_game")
def leave_game(tx: Tx) -> None:
    if not tx.tables.game_player.find(tx.sender):
        raise SenderError("You are not in a game")
    remove_from_game(tx, tx.sender)
    lp = tx.tables.lobby_player.find(tx.sender)
    if lp and lp["ready"]:
        tx.tables.lobby_player.update(lp, {**lp, "ready": 0})


@reducer("move_player", ("x", "f32"), ("y", "f32"))
def move_player(tx: Tx, x: float, y: float) -> None:
    global NAN_MOVES_IGNORED
    # Deviation from the SpacetimeDB module (which would store NaN): ignore it.
    # SQLite can't store NaN, and the client never sends it. Counted so we
    # notice if it starts happening.
    if math.isnan(x) or math.isnan(y):
        NAN_MOVES_IGNORED += 1
        return

    t = tx.tables
    gp = t.game_player.find(tx.sender)
    if not gp:
        raise SenderError("You are not in a game")
    if not can_act(tx, gp, tx.now):
        return

    # The most frequent reducer by far, so it only writes game_player_pos;
    # game_player is written only when a powerup is picked up.
    pos = {"id": gp["id"], "game_id": gp["game_id"],
           "x": float(js_min(js_max(x, 0), WORLD_W)), "y": float(js_min(js_max(y, 0), WORLD_H))}
    old_pos = t.game_player_pos.find(gp["id"])
    if old_pos:
        t.game_player_pos.update(old_pos, pos)
    else:
        t.game_player_pos.insert(pos)

    col = to_tile(pos["x"])
    row = to_tile(pos["y"])
    nxt = dict(gp)
    for p in t.game_powerup.filter("game_id", gp["game_id"]):
        if p["col"] != col or p["row"] != row:
            continue
        t.game_powerup.delete(p)
        stats = apply_power_up(
            {"bomb_power": nxt["bomb_power"], "speed": nxt["speed"], "max_bombs": nxt["max_bombs"]}, p["kind"]
        )
        nxt.update(stats)
        nxt["speed"] = float(nxt["speed"])

    t.game_player.update(gp, nxt)  # skipped when nothing was picked up


@reducer("place_bomb")
def place_bomb(tx: Tx) -> None:
    t = tx.tables
    gp = t.game_player.find(tx.sender)
    if not gp:
        raise SenderError("You are not in a game")
    if not can_act(tx, gp, tx.now):
        return

    mine = sum(1 for b in t.game_bomb.filter("game_id", gp["game_id"]) if b["owner"] == tx.sender)
    if mine >= gp["max_bombs"]:
        raise SenderError("No bombs left")
    pos = t.game_player_pos.find(tx.sender)
    if not pos:
        return

    explode = tx.now + GAME.fuseMs * 1000
    t.game_bomb.insert({
        "scheduled_id": None, "scheduled_at": explode, "game_id": gp["game_id"], "owner": tx.sender,
        "power": gp["bomb_power"], "placed_at": tx.now, "explode_at": explode,
        "x": pos["x"], "y": pos["y"], "dir_x": 0.0, "dir_y": 0.0, "speed": 0.0, "kicked_at": tx.now,
    })


@reducer("kick_bomb", ("bomb_id", "u64"), ("power", "f64"), ("aim_angle", "f64"), ("dir_x", "f64"), ("dir_y", "f64"))
def kick_bomb(tx: Tx, bomb_id: int, power: float, aim_angle: float, dir_x: float, dir_y: float) -> None:
    if not all(math.isfinite(v) for v in (power, aim_angle, dir_x, dir_y)):
        raise SenderError("Invalid kick")
    t = tx.tables
    gp = t.game_player.find(tx.sender)
    if not gp:
        raise SenderError("You are not in a game")
    if not can_act(tx, gp, tx.now):
        return

    bomb = t.game_bomb.find(bomb_id)
    if not bomb or bomb["game_id"] != gp["game_id"]:
        raise SenderError("Bomb not found")
    if tx.now >= bomb["explode_at"]:
        return

    pos = bomb_position(_motion(bomb), tx.now - bomb["kicked_at"], game_solid(tx, gp["game_id"]))
    me = t.game_player_pos.find(tx.sender)
    if not me:
        return
    dx = pos.x - me["x"]
    dy = pos.y - me["y"]
    reach = GAME.playerRadius + GAME.bombRadius + GAME.kickReach
    if math.hypot(dx, dy) > reach:
        raise SenderError("Too far from the bomb")

    face = (math.cos(aim_angle), math.sin(aim_angle))
    if not is_in_kick_cone(dx, dy, face[0], face[1]):
        raise SenderError("Bomb is outside your kick angle")

    d = _unit(dir_x, dir_y) or face
    t.game_bomb.update(bomb, {
        **bomb, "x": pos.x, "y": pos.y, "dir_x": d[0], "dir_y": d[1],
        "speed": float(js_min(js_max(power, 0), GAME.maxKickSpeed)), "kicked_at": tx.now,
    })


@reducer("explode_bomb")
def explode_bomb_client(tx: Tx) -> None:
    raise SenderError("Bombs explode on their own")


def explode_bomb(tx: Tx, bomb: dict) -> None:
    """Scheduled at the bomb's explode_at. The caller deletes the bomb row afterwards."""
    t = tx.tables
    game = t.game.find(bomb["game_id"])
    if not game or game["winner_name"] is not None:
        return

    # explode_at, not now: the scheduler may run late; clients use explode_at.
    at = bomb["explode_at"]
    boxes = {(b["col"], b["row"]): b for b in t.game_box.filter("game_id", bomb["game_id"])}
    solid = solid_with_cells(set(boxes))
    pos = bomb_position(_motion(bomb), at - bomb["kicked_at"], solid)

    hit = blast(to_tile(pos.x), to_tile(pos.y), bomb["power"], lambda c, r: (c, r) in boxes)
    cells = set(hit.cells)
    now = tx.now
    eliminated = False
    for player in t.game_player.filter("game_id", bomb["game_id"]):
        if player["health"] == 0:
            continue
        if player["hit_at"] is not None and now - player["hit_at"] < GAME.knockdownMicros + GAME.invincibilityMicros:
            continue
        where = t.game_player_pos.find(player["id"])
        if not where or (to_tile(where["x"]), to_tile(where["y"])) not in cells:
            continue
        health = player["health"] - 1
        # Fresh row: an earlier victim's credit may have updated this player.
        fresh = t.game_player.find(player["id"]) or player
        t.game_player.update(fresh, {**fresh, "health": health, "hit_at": now})
        if health == 0:
            eliminated = True

        # Credit the bomb's owner (not for hurting themselves). Re-read the
        # row: the owner may have been updated earlier in this loop.
        if player["id"] == bomb["owner"]:
            continue
        owner = t.game_player.find(bomb["owner"])
        if not owner:
            continue
        t.game_player.update(owner, {
            **owner,
            "hits": min(owner["hits"] + 1, 255),
            "kills": min(owner["kills"] + 1, 255) if health == 0 else owner["kills"],
        })
    if eliminated:
        check_win(tx, bomb["game_id"])
    if not hit.boxes:
        return

    # Breaking boxes changes how rolling bombs bounce from now on: restart
    # their paths from where they are at `at` (with the old boxes).
    for other in t.game_bomb.filter("game_id", bomb["game_id"]):
        if other["scheduled_id"] == bomb["scheduled_id"] or other["speed"] <= 0:
            continue
        since = at - other["kicked_at"]
        if since <= 0:
            continue
        p = bomb_position(_motion(other), since, solid)
        t.game_bomb.update(other, {
            **other, "x": p.x, "y": p.y, "dir_x": p.dir_x, "dir_y": p.dir_y,
            "speed": float(p.speed), "kicked_at": bomb["explode_at"],
        })

    for col, row in hit.boxes:
        t.game_box.delete(boxes[(col, row)])
        if tx.random() < GAME.powerupDropChance:
            t.game_powerup.insert({"id": None, "game_id": bomb["game_id"], "col": col, "row": row,
                                   "kind": pick_power_up(tx.random())})
