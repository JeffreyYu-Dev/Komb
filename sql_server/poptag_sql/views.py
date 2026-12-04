"""Per-user views (spacetimedb/src/views/*) and the engine that keeps clients in sync.

Baseline strategy ("recompute and diff"): after each commit, work out from the
changelog which (view, key) groups changed and which connected identities
see them, re-run just those queries (once per key per transaction), and diff
against each identity's cached rows. The diff is what gets sent, so writes
that leave a view unchanged send nothing, as in SpacetimeDB.

Wire rows are camelCase dicts: identities as hex, u64 ids and timestamps as
decimal strings, options as None.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass, field
from typing import Callable

from .db import Change

LOBBY_VIEWS = ("myLobby", "myLobbyMembers", "myLobbyChat")
# gamePlayerPos stands in for the client's SpacetimeDB subscription
# `game_player_pos WHERE game_id = <my game>`: same rows, same key.
GAME_VIEWS = ("myGame", "myGamePlayers", "gamePlayerPos", "myGameBoxes", "myGameBombs", "myGamePowerups")
ALL_VIEWS = LOBBY_VIEWS + GAME_VIEWS + ("activeGames",)

PK = {v: "id" for v in ALL_VIEWS}
PK["myLobby"] = "code"


def _hex(b: bytes | None):
    return None if b is None else b.hex()


def _s(n: int | None):
    return None if n is None else str(n)


@dataclass(frozen=True)
class ViewDef:
    name: str
    sql: str
    encode: Callable[[tuple], dict]


VIEWS: dict[str, ViewDef] = {
    v.name: v
    for v in (
        ViewDef(
            "myLobby",
            "SELECT code, host FROM lobby WHERE code = ?",
            lambda r: {"code": r[0], "host": _hex(r[1])},
        ),
        ViewDef(
            "myLobbyMembers",
            """SELECT lp.id, COALESCE(p.username, ''), lp.ready, l.host = lp.id,
                      EXISTS (SELECT 1 FROM active_connection ac WHERE ac.identity = lp.id), lp.joined_at
               FROM lobby_player lp JOIN lobby l ON l.code = lp.lobby_id
               LEFT JOIN player p ON p.id = lp.id
               WHERE lp.lobby_id = ?""",
            lambda r: {"id": _hex(r[0]), "username": r[1], "ready": bool(r[2]), "isHost": bool(r[3]),
                       "online": bool(r[4]), "joinedAt": _s(r[5])},
        ),
        ViewDef(
            "myLobbyChat",
            "SELECT id, seq, sender, username, text, sent_at FROM lobby_chat WHERE lobby_id = ?",
            lambda r: {"id": _s(r[0]), "seq": _s(r[1]), "sender": _hex(r[2]), "username": r[3],
                       "text": r[4], "sentAt": _s(r[5])},
        ),
        ViewDef(
            "myGame",
            "SELECT id, started_at, winner_name FROM game WHERE id = ?",
            lambda r: {"id": _s(r[0]), "startedAt": _s(r[1]), "winnerName": r[2]},
        ),
        ViewDef(
            "myGamePlayers",
            """SELECT id, speed, bomb_power, max_bombs, health, hit_at, kills, hits
               FROM game_player WHERE game_id = ?""",
            lambda r: {"id": _hex(r[0]), "speed": r[1], "bombPower": r[2], "maxBombs": r[3],
                       "health": r[4], "hitAt": _s(r[5]), "kills": r[6], "hits": r[7]},
        ),
        ViewDef(
            "gamePlayerPos",
            "SELECT id, game_id, x, y FROM game_player_pos WHERE game_id = ?",
            lambda r: {"id": _hex(r[0]), "gameId": _s(r[1]), "x": r[2], "y": r[3]},
        ),
        ViewDef(
            "myGameBoxes",
            'SELECT id, col, "row" FROM game_box WHERE game_id = ?',
            lambda r: {"id": _s(r[0]), "col": r[1], "row": r[2]},
        ),
        ViewDef(
            "myGameBombs",
            """SELECT scheduled_id, owner, power, placed_at, explode_at, x, y, dir_x, dir_y, speed, kicked_at
               FROM game_bomb WHERE game_id = ?""",
            lambda r: {"id": _s(r[0]), "owner": _hex(r[1]), "power": r[2], "placedAt": _s(r[3]),
                       "explodeAt": _s(r[4]), "x": r[5], "y": r[6], "dirX": r[7], "dirY": r[8],
                       "speed": r[9], "kickedAt": _s(r[10])},
        ),
        ViewDef(
            "myGamePowerups",
            'SELECT id, col, "row", kind FROM game_powerup WHERE game_id = ?',
            lambda r: {"id": _s(r[0]), "col": r[1], "row": r[2], "kind": r[3]},
        ),
    )
}

# Reads only the game table (game.player_count), like the module's view.
ACTIVE_SQL = "SELECT g.id, g.player_count, g.started_at FROM game g WHERE g.winner_name IS NULL"


def _active_encode(r) -> dict:
    return {"id": _s(r[0]), "playerCount": r[1], "startedAt": _s(r[2])}


Rows = dict[str, dict]  # pk -> wire row


@dataclass
class ViewDelta:
    inserts: list[dict] = field(default_factory=list)
    deletes: list[str] = field(default_factory=list)
    updates: list[dict] = field(default_factory=list)

    def empty(self) -> bool:
        return not (self.inserts or self.deletes or self.updates)

    def wire(self) -> dict:
        return {"inserts": self.inserts, "deletes": self.deletes, "updates": self.updates}


def diff(old: Rows, new: Rows) -> ViewDelta:
    d = ViewDelta()
    for pk, row in new.items():
        prev = old.get(pk)
        if prev is None:
            d.inserts.append(row)
        elif prev != row:
            d.updates.append(row)
    for pk in old:
        if pk not in new:
            d.deletes.append(pk)
    return d


@dataclass
class TxDeltas:
    per_identity: dict[bytes, dict[str, ViewDelta]]
    active: ViewDelta | None


class ViewEngine:
    """Keeps one cache per connected identity and turns changelogs into deltas."""

    def __init__(self, db: sqlite3.Connection):
        self.db = db
        self.caches: dict[bytes, dict[str, Rows]] = {}
        # identity -> (lobby key, game key) for connected identities
        self.membership: dict[bytes, tuple[str | None, int | None]] = {}
        self.by_lobby: dict[str, set[bytes]] = {}
        self.by_game: dict[int, set[bytes]] = {}
        self.active: Rows = self._load_active()

    # ---------- membership ----------

    def _lookup(self, ident: bytes) -> tuple[str | None, int | None]:
        lp = self.db.execute("SELECT lobby_id FROM lobby_player WHERE id = ?", (ident,)).fetchone()
        gp = self.db.execute("SELECT game_id FROM game_player WHERE id = ?", (ident,)).fetchone()
        return (lp[0] if lp else None, gp[0] if gp else None)

    def _set_membership(self, ident: bytes, m: tuple[str | None, int | None]) -> None:
        old = self.membership.get(ident)
        if old:
            lk, gk = old
            if lk is not None:
                self.by_lobby.get(lk, set()).discard(ident)
            if gk is not None:
                self.by_game.get(gk, set()).discard(ident)
        self.membership[ident] = m
        lk, gk = m
        if lk is not None:
            self.by_lobby.setdefault(lk, set()).add(ident)
        if gk is not None:
            self.by_game.setdefault(gk, set()).add(ident)

    # ---------- queries ----------

    def _query(self, view: str, key) -> Rows:
        if key is None:
            return {}
        v = VIEWS[view]
        pk = PK[view]
        out = {}
        for r in self.db.execute(v.sql, (key,)):
            row = v.encode(r)
            out[row[pk]] = row
        return out

    def _key(self, view: str, m: tuple[str | None, int | None]):
        return m[0] if view in LOBBY_VIEWS else m[1]

    def _load_active(self) -> Rows:
        return {row["id"]: row for row in map(_active_encode, self.db.execute(ACTIVE_SQL))}

    # ---------- attach / detach ----------

    def attach(self, ident: bytes) -> dict[str, list[dict]]:
        """Start (or reuse) the cache for an identity; returns its snapshot."""
        if ident not in self.caches:
            m = self._lookup(ident)
            self._set_membership(ident, m)
            self.caches[ident] = {v: self._query(v, self._key(v, m)) for v in LOBBY_VIEWS + GAME_VIEWS}
        snap = {v: list(rows.values()) for v, rows in self.caches[ident].items()}
        snap["activeGames"] = list(self.active.values())
        return snap

    def detach(self, ident: bytes) -> None:
        self.caches.pop(ident, None)
        if ident in self.membership:
            self._set_membership(ident, (None, None))
            del self.membership[ident]

    # ---------- after each commit ----------

    def apply(self, changes: list[Change]) -> TxDeltas:
        dirty: set[tuple[str, object]] = set()
        touched: set[bytes] = set()
        active_dirty: set[int] = set()

        def lobby_of(ident: bytes):
            m = self.membership.get(ident)
            if m is not None:
                return m[0]
            r = self.db.execute("SELECT lobby_id FROM lobby_player WHERE id = ?", (ident,)).fetchone()
            return r[0] if r else None

        for ch in changes:
            rows = [r for r in (ch.old, ch.new) if r is not None]
            t = ch.table
            if t == "lobby":
                for r in rows:
                    dirty.add(("myLobby", r["code"]))
                    dirty.add(("myLobbyMembers", r["code"]))
            elif t == "lobby_player":
                for r in rows:
                    dirty.add(("myLobbyMembers", r["lobby_id"]))
                    touched.add(r["id"])
            elif t == "lobby_chat":
                for r in rows:
                    dirty.add(("myLobbyChat", r["lobby_id"]))
            elif t == "player":
                for r in rows:
                    lk = lobby_of(r["id"])
                    if lk is not None:
                        dirty.add(("myLobbyMembers", lk))
            elif t == "active_connection":
                for r in rows:
                    lk = lobby_of(r["identity"])
                    if lk is not None:
                        dirty.add(("myLobbyMembers", lk))
            elif t == "game":
                for r in rows:
                    dirty.add(("myGame", r["id"]))
                    active_dirty.add(r["id"])
            elif t == "game_player":
                for r in rows:
                    dirty.add(("myGamePlayers", r["game_id"]))
                    touched.add(r["id"])
            elif t == "game_player_pos":
                for r in rows:
                    dirty.add(("gamePlayerPos", r["game_id"]))
            elif t == "game_box":
                dirty.add(("myGameBoxes", rows[0]["game_id"]))
            elif t == "game_bomb":
                for r in rows:
                    dirty.add(("myGameBombs", r["game_id"]))
            elif t == "game_powerup":
                dirty.add(("myGamePowerups", rows[0]["game_id"]))
            # disconnect_timer: not visible to clients

        # Who sees what: (identity -> views to recompute)
        todo: dict[bytes, set[str]] = {}
        for ident in touched:
            if ident not in self.caches:
                continue
            old = self.membership[ident]
            new = self._lookup(ident)
            if new != old:
                self._set_membership(ident, new)
                if new[0] != old[0]:
                    todo.setdefault(ident, set()).update(LOBBY_VIEWS)
                if new[1] != old[1]:
                    todo.setdefault(ident, set()).update(GAME_VIEWS)
        for view, key in dirty:
            group = self.by_lobby.get(key) if view in LOBBY_VIEWS else self.by_game.get(key)
            for ident in group or ():
                todo.setdefault(ident, set()).add(view)

        memo: dict[tuple[str, object], Rows] = {}
        per_identity: dict[bytes, dict[str, ViewDelta]] = {}
        for ident, views in todo.items():
            cache = self.caches[ident]
            m = self.membership[ident]
            out: dict[str, ViewDelta] = {}
            for view in views:
                key = self._key(view, m)
                mk = (view, key)
                if mk not in memo:
                    memo[mk] = self._query(view, key)
                new_rows = memo[mk]
                d = diff(cache[view], new_rows)
                if not d.empty():
                    out[view] = d
                    cache[view] = new_rows
            if out:
                per_identity[ident] = out

        active = None
        if active_dirty:
            marks = ",".join("?" * len(active_dirty))
            fresh = {
                row["id"]: row
                for row in map(_active_encode, self.db.execute(f"{ACTIVE_SQL} AND g.id IN ({marks})", tuple(active_dirty)))
            }
            old = {str(g): self.active[str(g)] for g in active_dirty if str(g) in self.active}
            d = diff(old, fresh)
            if not d.empty():
                active = d
                for pk in d.deletes:
                    del self.active[pk]
                self.active.update(fresh)

        return TxDeltas(per_identity, active)

    def full_recompute(self, ident: bytes) -> dict[str, Rows]:
        """For tests: what the cache should hold."""
        m = self._lookup(ident)
        return {v: self._query(v, self._key(v, m)) for v in LOBBY_VIEWS + GAME_VIEWS}
