"""SQLite schema, table accessors and the transaction context (the `ctx` of a reducer).

Rows are plain dicts keyed by snake_case column name. Identities and
connection ids are bytes, timestamps are int microseconds, options are None.
Every write goes through Tx so it lands in the changelog the view engine reads.
"""

from __future__ import annotations

import math
import random
import sqlite3
from dataclasses import dataclass, field
from typing import Any, Iterator

SCHEMA_VERSION = 2

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS identity (
  id BLOB PRIMARY KEY CHECK (length(id) = 32),
  token_hash BLOB NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS player (id BLOB PRIMARY KEY, username TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS lobby (code TEXT PRIMARY KEY, host BLOB NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS lobby_player (
  id BLOB PRIMARY KEY, lobby_id TEXT NOT NULL, ready INTEGER NOT NULL, joined_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS lobby_player_lobby_id ON lobby_player(lobby_id);

CREATE TABLE IF NOT EXISTS lobby_chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lobby_id TEXT NOT NULL, seq INTEGER NOT NULL,
  sender BLOB, username TEXT NOT NULL, text TEXT NOT NULL, sent_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lobby_chat_lobby_seq ON lobby_chat(lobby_id, seq);

CREATE TABLE IF NOT EXISTS game (
  id INTEGER PRIMARY KEY AUTOINCREMENT, lobby_id TEXT NOT NULL UNIQUE,
  started_at INTEGER NOT NULL, winner_name TEXT, player_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS game_player (
  id BLOB PRIMARY KEY, game_id INTEGER NOT NULL, x REAL NOT NULL, y REAL NOT NULL,
  speed REAL NOT NULL DEFAULT 180, bomb_power INTEGER NOT NULL DEFAULT 2,
  max_bombs INTEGER NOT NULL DEFAULT 1, health INTEGER NOT NULL DEFAULT 3, hit_at INTEGER,
  kills INTEGER NOT NULL DEFAULT 0, hits INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS game_player_game_id ON game_player(game_id);

-- Live positions, split from game_player because move_player writes them
-- ~20 times a second per player (see game_player_pos in the module).
CREATE TABLE IF NOT EXISTS game_player_pos (
  id BLOB PRIMARY KEY, game_id INTEGER NOT NULL, x REAL NOT NULL, y REAL NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS game_player_pos_game_id ON game_player_pos(game_id);

CREATE TABLE IF NOT EXISTS game_box (
  id INTEGER PRIMARY KEY AUTOINCREMENT, game_id INTEGER NOT NULL, col INTEGER NOT NULL, "row" INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS game_box_game_id ON game_box(game_id);

CREATE TABLE IF NOT EXISTS game_bomb (
  scheduled_id INTEGER PRIMARY KEY AUTOINCREMENT, scheduled_at INTEGER NOT NULL,
  game_id INTEGER NOT NULL, owner BLOB NOT NULL, power INTEGER NOT NULL,
  placed_at INTEGER NOT NULL, explode_at INTEGER NOT NULL,
  x REAL NOT NULL, y REAL NOT NULL, dir_x REAL NOT NULL, dir_y REAL NOT NULL,
  speed REAL NOT NULL, kicked_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS game_bomb_game_id ON game_bomb(game_id);

CREATE TABLE IF NOT EXISTS game_powerup (
  id INTEGER PRIMARY KEY AUTOINCREMENT, game_id INTEGER NOT NULL,
  col INTEGER NOT NULL, "row" INTEGER NOT NULL, kind INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS game_powerup_game_id ON game_powerup(game_id);

CREATE TABLE IF NOT EXISTS active_connection (connection_id BLOB PRIMARY KEY, identity BLOB NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS active_connection_identity ON active_connection(identity);

CREATE TABLE IF NOT EXISTS disconnect_timer (
  scheduled_id INTEGER PRIMARY KEY AUTOINCREMENT, scheduled_at INTEGER NOT NULL, identity BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS disconnect_timer_identity ON disconnect_timer(identity);
"""


@dataclass(frozen=True)
class TableDef:
    name: str
    pk: str
    columns: tuple[str, ...]
    autoinc: bool = False
    # Float columns: NaN would be stored as NULL, so writes are checked.
    floats: tuple[str, ...] = ()


TABLES: dict[str, TableDef] = {
    t.name: t
    for t in (
        TableDef("player", "id", ("id", "username")),
        TableDef("lobby", "code", ("code", "host")),
        TableDef("lobby_player", "id", ("id", "lobby_id", "ready", "joined_at")),
        TableDef("lobby_chat", "id", ("id", "lobby_id", "seq", "sender", "username", "text", "sent_at"), autoinc=True),
        TableDef("game", "id", ("id", "lobby_id", "started_at", "winner_name", "player_count"), autoinc=True),
        TableDef(
            "game_player", "id",
            ("id", "game_id", "x", "y", "speed", "bomb_power", "max_bombs", "health", "hit_at", "kills", "hits"),
            floats=("x", "y", "speed"),
        ),
        TableDef("game_player_pos", "id", ("id", "game_id", "x", "y"), floats=("x", "y")),
        TableDef("game_box", "id", ("id", "game_id", "col", "row"), autoinc=True),
        TableDef(
            "game_bomb", "scheduled_id",
            ("scheduled_id", "scheduled_at", "game_id", "owner", "power", "placed_at", "explode_at",
             "x", "y", "dir_x", "dir_y", "speed", "kicked_at"),
            autoinc=True, floats=("x", "y", "dir_x", "dir_y", "speed"),
        ),
        TableDef("game_powerup", "id", ("id", "game_id", "col", "row", "kind"), autoinc=True),
        TableDef("active_connection", "connection_id", ("connection_id", "identity")),
        TableDef("disconnect_timer", "scheduled_id", ("scheduled_id", "scheduled_at", "identity"), autoinc=True),
    )
}


def _q(col: str) -> str:
    return f'"{col}"'


class _Stmts:
    """Prepared SQL text per table, built once."""

    def __init__(self, t: TableDef):
        cols = ", ".join(_q(c) for c in t.columns)
        self.select = f"SELECT {cols} FROM {t.name}"
        self.find = f"{self.select} WHERE {_q(t.pk)} = ?"
        ins_cols = [c for c in t.columns if not (t.autoinc and c == t.pk)]
        self.ins_cols = tuple(ins_cols)
        self.insert = f"INSERT INTO {t.name} ({', '.join(_q(c) for c in ins_cols)}) VALUES ({', '.join('?' * len(ins_cols))})"
        upd_cols = [c for c in t.columns if c != t.pk]
        self.upd_cols = tuple(upd_cols)
        self.update = f"UPDATE {t.name} SET {', '.join(f'{_q(c)} = ?' for c in upd_cols)} WHERE {_q(t.pk)} = ?"
        self.delete = f"DELETE FROM {t.name} WHERE {_q(t.pk)} = ?"


STMTS = {name: _Stmts(t) for name, t in TABLES.items()}


def open_db(path: str, sync: str = "normal") -> sqlite3.Connection:
    db = sqlite3.connect(path, autocommit=True, cached_statements=512, check_same_thread=False)
    db.row_factory = None
    if path != ":memory:":
        db.execute("PRAGMA journal_mode=WAL")
    db.execute(f"PRAGMA synchronous={sync.upper()}")
    db.execute("PRAGMA foreign_keys=OFF")
    db.execute("PRAGMA temp_store=MEMORY")
    db.execute("PRAGMA cache_size=-65536")
    _migrate(db)
    db.executescript(SCHEMA)
    db.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)", (SCHEMA_VERSION,))
    return db


# Tables rebuilt when the schema version changes. Lobbies and games are
# short-lived, so they are dropped rather than migrated; identities (tokens)
# and usernames are kept.
_DISPOSABLE = (
    "lobby", "lobby_player", "lobby_chat", "game", "game_player", "game_player_pos",
    "game_box", "game_bomb", "game_powerup", "active_connection", "disconnect_timer",
)


def _migrate(db: sqlite3.Connection) -> None:
    has_meta = db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").fetchone()
    if not has_meta:
        return  # new database
    row = db.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()
    if row and row[0] == SCHEMA_VERSION:
        return
    for name in _DISPOSABLE:
        db.execute(f"DROP TABLE IF EXISTS {name}")


class SenderError(Exception):
    """A reducer rejected the call. The message goes back to the caller as-is."""


@dataclass
class Change:
    table: str
    old: dict | None
    new: dict | None


class Table:
    """ctx.db.<table>: find / filter / iter / insert / update / delete."""

    def __init__(self, tx: "Tx", t: TableDef):
        self._tx = tx
        self._t = t
        self._s = STMTS[t.name]

    def _row(self, values) -> dict:
        return dict(zip(self._t.columns, values))

    def find(self, pk) -> dict | None:
        r = self._tx.db.execute(self._s.find, (pk,)).fetchone()
        return self._row(r) if r else None

    def filter(self, col: str, value, order_by: str | None = None) -> list[dict]:
        sql = f"{self._s.select} WHERE {_q(col)} = ?"
        if order_by:
            sql += f" ORDER BY {_q(order_by)}"
        return [self._row(r) for r in self._tx.db.execute(sql, (value,))]

    def iter(self) -> list[dict]:
        return [self._row(r) for r in self._tx.db.execute(self._s.select)]

    def _check(self, row: dict) -> None:
        for c in self._t.floats:
            v = row[c]
            if not isinstance(v, (int, float)) or math.isnan(v):
                raise ValueError(f"{self._t.name}.{c} must be a number, got {v!r}")

    def insert(self, row: dict) -> dict:
        row = dict(row)
        self._check(row)
        cur = self._tx.db.execute(self._s.insert, [row[c] for c in self._s.ins_cols])
        if self._t.autoinc:
            row[self._t.pk] = cur.lastrowid
        self._tx.changelog.append(Change(self._t.name, None, row))
        return row

    def insert_many(self, rows: list[dict]) -> None:
        for row in rows:
            self.insert(row)

    def update(self, old: dict, new: dict) -> dict:
        """Write `new` over the row with old's primary key. Identical rows are skipped (no change sent)."""
        pk = self._t.pk
        if new[pk] != old[pk]:
            raise ValueError("update cannot change the primary key")
        if new == old:
            return old
        self._check(new)
        self._tx.db.execute(self._s.update, [new[c] for c in self._s.upd_cols] + [old[pk]])
        self._tx.changelog.append(Change(self._t.name, old, dict(new)))
        return new

    def delete(self, row: dict) -> None:
        self._tx.db.execute(self._s.delete, (row[self._t.pk],))
        self._tx.changelog.append(Change(self._t.name, row, None))


class Tables:
    def __init__(self, tx: "Tx"):
        for name, t in TABLES.items():
            setattr(self, name, Table(tx, t))

    player: Table
    lobby: Table
    lobby_player: Table
    lobby_chat: Table
    game: Table
    game_player: Table
    game_player_pos: Table
    game_box: Table
    game_bomb: Table
    game_powerup: Table
    active_connection: Table
    disconnect_timer: Table


@dataclass
class Tx:
    """What a reducer gets: the caller, the transaction time and the tables."""

    db: sqlite3.Connection
    now: int  # µs since the Unix epoch; one value for the whole transaction
    sender: bytes
    connection_id: bytes | None
    rng: random.Random
    module_identity: bytes
    changelog: list[Change] = field(default_factory=list)
    tables: Tables = field(init=False)
    notes: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self):
        self.tables = Tables(self)

    def random(self) -> float:
        return self.rng.random()

    def random_int(self, lo: int, hi: int) -> int:
        """Inclusive, like ctx.random.integerInRange."""
        return self.rng.randint(lo, hi)


def rows(db: sqlite3.Connection, sql: str, params=()) -> Iterator[tuple]:
    return db.execute(sql, params)
