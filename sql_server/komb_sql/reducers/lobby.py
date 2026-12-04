"""Port of spacetimedb/src/reducers/lobby/*."""

from __future__ import annotations

from .. import config
from ..db import SenderError, Tx
from ..shared.jsnum import js_len, js_trim, js_upper
from .chat import clear_chat, name_of, post_system
from .game import remove_from_game, running_game
from .registry import reducer

ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def is_online(tx: Tx, ident: bytes) -> bool:
    return bool(tx.tables.active_connection.filter("identity", ident))


def validate_username(username: str) -> str:
    username = js_trim(username)
    if js_len(username) < 1 or js_len(username) > 20:
        raise SenderError("Username must be 1-20 characters")
    return username


def upsert_player(tx: Tx, username: str) -> dict:
    p = tx.tables.player.find(tx.sender)
    if p:
        return tx.tables.player.update(p, {**p, "username": username})
    return tx.tables.player.insert({"id": tx.sender, "username": username})


def reset_ready(tx: Tx, code: str) -> None:
    for lp in tx.tables.lobby_player.filter("lobby_id", code):
        if lp["ready"]:
            tx.tables.lobby_player.update(lp, {**lp, "ready": 0})


def remove_from_lobby(tx: Tx, ident: bytes, reason: str) -> bool:
    lp = tx.tables.lobby_player.find(ident)
    if not lp:
        return False

    remove_from_game(tx, ident)
    tx.tables.lobby_player.delete(lp)

    lobby = tx.tables.lobby.find(lp["lobby_id"])
    if not lobby:
        return True

    remaining = tx.tables.lobby_player.filter("lobby_id", lobby["code"])
    if not remaining:
        tx.tables.lobby.delete(lobby)
        clear_chat(tx, lobby["code"])
        return True

    post_system(tx, lobby["code"], f"{name_of(tx, ident)} {reason}")

    if lobby["host"] == ident:
        next_host = remaining[0]
        for b in remaining[1:]:
            if b["joined_at"] < next_host["joined_at"]:
                next_host = b
        tx.tables.lobby.update(lobby, {**lobby, "host": next_host["id"]})
        post_system(tx, lobby["code"], f"{name_of(tx, next_host['id'])} is now the host")

    reset_ready(tx, lobby["code"])
    return True


@reducer("create_lobby", ("username", "string"))
def create_lobby(tx: Tx, username: str) -> None:
    username = validate_username(username)
    if tx.tables.lobby_player.find(tx.sender):
        raise SenderError("You are already in a lobby")

    while True:
        code = "".join(ALPHABET[tx.random_int(0, len(ALPHABET) - 1)] for _ in range(4))
        if not tx.tables.lobby.find(code):
            break

    player = upsert_player(tx, username)
    tx.tables.lobby.insert({"code": code, "host": player["id"]})
    tx.tables.lobby_player.insert({"id": player["id"], "lobby_id": code, "ready": 0, "joined_at": tx.now})
    post_system(tx, code, f"{username} created the lobby")


@reducer("join_lobby", ("username", "string"), ("code", "string"))
def join_lobby(tx: Tx, username: str, code: str) -> None:
    username = validate_username(username)
    if tx.tables.lobby_player.find(tx.sender):
        raise SenderError("You are already in a lobby")

    code = js_upper(js_trim(code))
    lobby = tx.tables.lobby.find(code)
    if not lobby:
        raise SenderError("Lobby not found")
    if running_game(tx, code):
        raise SenderError("This lobby is in a game right now")
    if len(tx.tables.lobby_player.filter("lobby_id", code)) >= config.MAX_PLAYERS:
        raise SenderError(f"Lobby is full (max {config.MAX_PLAYERS} players)")

    player = upsert_player(tx, username)
    reset_ready(tx, code)
    tx.tables.lobby_player.insert({"id": player["id"], "lobby_id": code, "ready": 0, "joined_at": tx.now})
    post_system(tx, code, f"{username} joined")


@reducer("toggle_ready")
def toggle_ready(tx: Tx) -> None:
    lp = tx.tables.lobby_player.find(tx.sender)
    if not lp:
        raise SenderError("You are not in a lobby")
    if running_game(tx, lp["lobby_id"]):
        raise SenderError("The game has already started")
    tx.tables.lobby_player.update(lp, {**lp, "ready": 0 if lp["ready"] else 1})


@reducer("leave_lobby")
def leave_lobby(tx: Tx) -> None:
    if not remove_from_lobby(tx, tx.sender, "left"):
        raise SenderError("You are not in a lobby")


@reducer("kick_player", ("target", "identity"))
def kick_player(tx: Tx, target: bytes) -> None:
    me = tx.tables.lobby_player.find(tx.sender)
    if not me:
        raise SenderError("You are not in a lobby")
    lobby = tx.tables.lobby.find(me["lobby_id"])
    if not lobby or lobby["host"] != tx.sender:
        raise SenderError("Only the host can kick players")
    if target == tx.sender:
        raise SenderError("You can't kick yourself; leave the lobby instead")
    them = tx.tables.lobby_player.find(target)
    if not them or them["lobby_id"] != lobby["code"]:
        raise SenderError("That player is not in your lobby")
    remove_from_lobby(tx, target, "was kicked")


@reducer("expire_disconnect")
def expire_disconnect_client(tx: Tx) -> None:
    raise SenderError("This reducer is called by the scheduler only")


def expire_disconnect(tx: Tx, timer: dict) -> None:
    """Scheduled: runs when a disconnect grace period ends."""
    if is_online(tx, timer["identity"]):
        return
    remove_from_lobby(tx, timer["identity"], "disconnected")
