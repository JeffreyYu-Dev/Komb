"""The transaction pipeline: one writer, one SQLite transaction per job, deltas after commit.

Everything that changes the database goes through Server.writer as a Job and
runs synchronously from BEGIN to the end of fan-out, so no other coroutine
sees partial state and every connection gets messages in commit order.
Transport-independent: a Connection only needs a `send(str)` coroutine.
"""

from __future__ import annotations

import asyncio
import hashlib
import heapq
import logging
import random
import secrets
import time
from dataclasses import dataclass, field
from typing import Awaitable, Callable

from . import config
from .db import SenderError, Tx, open_db
from .metrics import Metrics
from .protocol import dumps
from .reducers import REDUCERS, ArgError, decode_args
from .reducers import game as game_reducers
from .reducers.lifecycle import on_connect, on_disconnect, recover_stale_connections
from .reducers.lobby import expire_disconnect
from .views import ViewEngine

log = logging.getLogger("poptag_sql")


class SystemClock:
    def now_us(self) -> int:
        return time.time_ns() // 1000


# ---------- connections ----------


@dataclass(eq=False)
class Connection:
    send: Callable[[str], Awaitable[None]]
    close: Callable[[int, str], Awaitable[None]]
    identity: bytes = b""
    connection_id: bytes = field(default_factory=lambda: secrets.token_bytes(16))
    queue: asyncio.Queue = field(default_factory=asyncio.Queue)
    open: bool = True
    sender_task: asyncio.Task | None = None

    def enqueue(self, msg: str) -> None:
        if not self.open:
            return
        if self.queue.qsize() >= config.MAX_OUTBOUND_QUEUE:
            self.open = False
            asyncio.get_running_loop().create_task(self.close(4008, "slow consumer"))
            return
        self.queue.put_nowait(msg)

    async def run_sender(self) -> None:
        try:
            while True:
                msg = await self.queue.get()
                if msg is None:
                    return
                await self.send(msg)
        except Exception:  # socket gone
            self.open = False


# ---------- jobs ----------


@dataclass
class CallJob:
    conn: Connection
    req_id: int
    reducer: str
    args: object
    t_recv: float


@dataclass
class ConnectJob:
    conn: Connection
    token: str | None
    done: asyncio.Future
    token_out: str | None = None  # the token to send back in welcome


@dataclass
class DisconnectJob:
    conn: Connection


@dataclass
class ScheduledJob:
    kind: str  # "bomb" | "timer"
    scheduled_id: int


@dataclass
class ResetJob:
    done: asyncio.Future


class InvalidToken(Exception):
    pass


def _hash(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


TOKEN_PREFIX = "pt1."


class Server:
    def __init__(self, db_path: str = ":memory:", *, sync: str = "normal", clock=None, rng=None,
                 bench_timings: bool = False):
        self.db = open_db(db_path, sync)
        self.clock = clock or SystemClock()
        self.rng = rng or random.SystemRandom()
        self.bench_timings = bench_timings
        self.metrics = Metrics()
        self.jobs: asyncio.Queue = asyncio.Queue()
        self.conns: set[Connection] = set()
        self.by_identity: dict[bytes, set[Connection]] = {}
        self.heap: list[tuple[int, int, str, int]] = []
        self.wake = asyncio.Event()
        self.last_ts = 0
        self.tx_id = 0
        self.module_identity = self._module_identity()
        self.views = ViewEngine(self.db)
        self._tasks: list[asyncio.Task] = []

    # ---------- setup ----------

    def _module_identity(self) -> bytes:
        r = self.db.execute("SELECT value FROM meta WHERE key = 'module_identity'").fetchone()
        if r:
            return r[0]
        ident = secrets.token_bytes(32)
        self.db.execute("INSERT INTO meta (key, value) VALUES ('module_identity', ?)", (ident,))
        return ident

    async def start(self) -> None:
        """Startup recovery, then the writer and scheduler tasks."""
        now = self._next_ts()
        tx = self._tx(now, self.module_identity, None)
        self.db.execute("BEGIN IMMEDIATE")
        recover_stale_connections(tx)
        self.db.execute("COMMIT")
        for sid, at in self.db.execute("SELECT scheduled_id, scheduled_at FROM game_bomb"):
            self._push(at, "bomb", sid)
        for sid, at in self.db.execute("SELECT scheduled_id, scheduled_at FROM disconnect_timer"):
            self._push(at, "timer", sid)
        self.views = ViewEngine(self.db)
        self._tasks = [asyncio.create_task(self._writer()), asyncio.create_task(self._scheduler())]

    async def stop(self) -> None:
        for c in list(self.conns):
            await c.close(1012, "server restart")
        for t in self._tasks:
            t.cancel()
        for t in self._tasks:
            try:
                await t
            except asyncio.CancelledError:
                pass
        try:
            self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        except Exception:
            pass

    # ---------- public entry points (from the transport) ----------

    async def connect(self, conn: Connection, token: str | None) -> None:
        """Resolve the token, run on_connect, and queue welcome + snapshot + applied."""
        if token is not None and not (isinstance(token, str) and token.startswith(TOKEN_PREFIX)):
            raise InvalidToken("malformed token")
        fut = asyncio.get_running_loop().create_future()
        self.jobs.put_nowait(ConnectJob(conn, token, fut))
        await fut

    def call(self, conn: Connection, req_id: int, reducer: str, args: object) -> None:
        self.jobs.put_nowait(CallJob(conn, req_id, reducer, args, time.perf_counter()))

    def disconnect(self, conn: Connection) -> None:
        if conn.identity:
            self.jobs.put_nowait(DisconnectJob(conn))

    async def reset(self) -> None:
        """Bench helper: wipe all game data (identities survive)."""
        fut = asyncio.get_running_loop().create_future()
        self.jobs.put_nowait(ResetJob(fut))
        await fut

    # ---------- the writer ----------

    def _next_ts(self) -> int:
        # Strictly increasing transaction time, so no two rows share joined_at.
        now = max(self.clock.now_us(), self.last_ts + 1)
        self.last_ts = now
        return now

    def _tx(self, now: int, sender: bytes, conn_id: bytes | None) -> Tx:
        return Tx(self.db, now, sender, conn_id, self.rng, self.module_identity)

    async def _writer(self) -> None:
        while True:
            job = await self.jobs.get()
            try:
                self._run(job)
            except Exception:
                log.exception("writer job failed: %r", job)
                if isinstance(job, (ConnectJob, ResetJob)) and not job.done.done():
                    job.done.set_exception(RuntimeError("internal error"))

    def _run(self, job) -> None:
        t0 = time.perf_counter()
        now = self._next_ts()

        if isinstance(job, ResetJob):
            self._reset()
            job.done.set_result(None)
            return

        if isinstance(job, ConnectJob):
            ident, job.token_out = self._resolve_identity(job.token, now)
            job.conn.identity = ident
            sender, conn_id, body, wire_name = ident, job.conn.connection_id, on_connect, "__connect__"
        elif isinstance(job, DisconnectJob):
            self._unregister(job.conn)
            sender, conn_id, body, wire_name = job.conn.identity, job.conn.connection_id, on_disconnect, "__disconnect__"
        elif isinstance(job, ScheduledJob):
            sender, conn_id, wire_name = self.module_identity, None, f"__{job.kind}__"
            body = self._scheduled_body(job, now)
            if body is None:
                return
        else:  # CallJob
            if not job.conn.open:
                return
            sender, conn_id = job.conn.identity, job.conn.connection_id
            d = REDUCERS.get(job.reducer) if isinstance(job.reducer, str) else None
            if d is None:
                self._result(job, f"No such reducer: {job.reducer}", None, t0, t0, t0)
                return
            try:
                args = decode_args(d, job.args)
            except ArgError as e:
                self._result(job, f"Invalid arguments for {d.wire_name}: {e}", None, t0, t0, t0)
                return
            wire_name = d.wire_name
            body = lambda tx, d=d, args=args: d.fn(tx, **args)

        tx = self._tx(now, sender, conn_id)
        self.db.execute("BEGIN IMMEDIATE")
        error = None
        try:
            body(tx)
            self.db.execute("COMMIT")
        except SenderError as e:
            self.db.execute("ROLLBACK")
            tx.changelog.clear()
            error = str(e)
        except Exception:
            self.db.execute("ROLLBACK")
            tx.changelog.clear()
            log.exception("reducer %s failed", wire_name)
            error = "Internal error"
            if isinstance(job, ScheduledJob):
                self._delete_scheduled(job)
        t_commit = time.perf_counter()

        caller_tx = None
        if tx.changelog:
            for ch in tx.changelog:
                if ch.new is not None and ch.old is None and ch.table in ("game_bomb", "disconnect_timer"):
                    kind = "bomb" if ch.table == "game_bomb" else "timer"
                    self._push(ch.new["scheduled_at"], kind, ch.new["scheduled_id"])
            deltas = self.views.apply(tx.changelog)
            if deltas.per_identity or deltas.active:
                self.tx_id += 1
                caller = sender if isinstance(job, CallJob) else None
                if self._publish(self.tx_id, now, wire_name, deltas, caller):
                    caller_tx = self.tx_id
        t_views = time.perf_counter()

        if isinstance(job, ConnectJob):
            self._register(job.conn)
            conn = job.conn
            conn.enqueue(dumps({"type": "welcome", "protocol": config.PROTOCOL_VERSION,
                                "identity": conn.identity.hex(), "token": job.token_out,
                                "connectionId": conn.connection_id.hex(), "serverTime": str(now)}))
            conn.enqueue(dumps({"type": "snapshot", "views": self.views.attach(conn.identity)}))
            conn.enqueue('{"type":"applied"}')
            job.done.set_result(None)
        elif isinstance(job, DisconnectJob):
            if not self.by_identity.get(job.conn.identity):
                self.views.detach(job.conn.identity)
        elif isinstance(job, CallJob):
            self._result(job, error, caller_tx, t0, t_commit, t_views)

        self.metrics.record_tx(wire_name, len(tx.changelog), t0, t_commit, t_views, time.perf_counter(),
                               self.jobs.qsize())

    def _result(self, job: CallJob, error, tx_id, t0, t_commit, t_views) -> None:
        msg = {"type": "result", "id": job.req_id, "ok": error is None, "txId": _s(tx_id)}
        if error is not None:
            msg["error"] = error
        if self.bench_timings:
            us = lambda a, b: round((b - a) * 1e6)
            msg["srv"] = {"queueUs": us(job.t_recv, t0), "execUs": us(t0, t_commit), "viewsUs": us(t_commit, t_views)}
        job.conn.enqueue(dumps(msg))
        self.metrics.record_call(job.reducer if isinstance(job.reducer, str) else "?", error, job.t_recv)

    def _publish(self, tx_id: int, now: int, reducer: str, deltas, caller: bytes | None) -> bool:
        """Queue one tx message per affected connection. Returns whether `caller` got one."""
        head = {"type": "tx", "txId": str(tx_id), "ts": str(now), "reducer": reducer}
        active = deltas.active.wire() if deltas.active else None
        shared = None
        caller_got = False
        for ident, conns in self.by_identity.items():
            views = deltas.per_identity.get(ident)
            if views:
                body = {v: d.wire() for v, d in views.items()}
                if active:
                    body["activeGames"] = active
                msg = dumps({**head, "views": body})
                if ident == caller:
                    caller_got = True
            elif active:
                if shared is None:
                    shared = dumps({**head, "views": {"activeGames": active}})
                msg = shared
                if ident == caller:
                    caller_got = True
            else:
                continue
            for c in conns:
                c.enqueue(msg)
        return caller_got

    # ---------- identity ----------

    def _resolve_identity(self, token: str | None, now: int) -> tuple[bytes, str]:
        if token:
            r = self.db.execute("SELECT id FROM identity WHERE token_hash = ?", (_hash(token),)).fetchone()
            if r:
                return r[0], token
            # A token in our format that this database doesn't know: the
            # database was reset (bench runs, a deleted file). That is
            # expected, so start a new identity rather than refusing.
            log.warning("unknown token (database reset?): issuing a new identity")
        ident = secrets.token_bytes(32)
        token = TOKEN_PREFIX + secrets.token_urlsafe(32)
        self.db.execute("INSERT INTO identity (id, token_hash, created_at) VALUES (?, ?, ?)",
                        (ident, _hash(token), now))
        return ident, token

    # ---------- registry ----------

    def _register(self, conn: Connection) -> None:
        self.conns.add(conn)
        self.by_identity.setdefault(conn.identity, set()).add(conn)

    def _unregister(self, conn: Connection) -> None:
        conn.open = False
        self.conns.discard(conn)
        s = self.by_identity.get(conn.identity)
        if s:
            s.discard(conn)
            if not s:
                del self.by_identity[conn.identity]

    # ---------- scheduler ----------

    def _push(self, at: int, kind: str, sid: int) -> None:
        heapq.heappush(self.heap, (at, sid, kind, sid))
        if self.heap[0][3] == sid:
            self.wake.set()

    def _scheduled_body(self, job: ScheduledJob, now: int):
        table = "game_bomb" if job.kind == "bomb" else "disconnect_timer"
        r = self.db.execute(f"SELECT scheduled_at FROM {table} WHERE scheduled_id = ?", (job.scheduled_id,)).fetchone()
        if r is None:
            return None  # deleted: cancelled
        if r[0] > now:
            self._push(r[0], job.kind, job.scheduled_id)
            return None

        def body(tx: Tx) -> None:
            t = tx.tables.game_bomb if job.kind == "bomb" else tx.tables.disconnect_timer
            row = t.find(job.scheduled_id)
            if row is None:
                return
            try:
                if job.kind == "bomb":
                    game_reducers.explode_bomb(tx, row)
                else:
                    expire_disconnect(tx, row)
            finally:
                # The scheduled row goes in the same transaction, even on early return.
                if t.find(job.scheduled_id):
                    t.delete(row)

        return body

    def _delete_scheduled(self, job: ScheduledJob) -> None:
        table = "game_bomb" if job.kind == "bomb" else "disconnect_timer"
        # Failed run: drop the row anyway so it can't retry forever.
        tx = self._tx(self._next_ts(), self.module_identity, None)
        self.db.execute("BEGIN IMMEDIATE")
        t = getattr(tx.tables, table)
        row = t.find(job.scheduled_id)
        if row:
            t.delete(row)
        self.db.execute("COMMIT")
        self.views.apply(tx.changelog)

    async def _scheduler(self) -> None:
        while True:
            if not self.heap:
                self.wake.clear()
                await self.wake.wait()
                continue
            delay = (self.heap[0][0] - self.clock.now_us()) / 1e6
            if delay > 0:
                self.wake.clear()
                try:
                    await asyncio.wait_for(self.wake.wait(), timeout=delay)
                except asyncio.TimeoutError:
                    pass
                continue
            now = self.clock.now_us()
            while self.heap and self.heap[0][0] <= now:
                _, _, kind, sid = heapq.heappop(self.heap)
                self.jobs.put_nowait(ScheduledJob(kind, sid))

    # ---------- bench reset ----------

    def _reset(self) -> None:
        self.db.execute("BEGIN IMMEDIATE")
        for t in ("lobby", "lobby_player", "lobby_chat", "game", "game_player", "game_player_pos", "game_box",
                  "game_bomb", "game_powerup", "disconnect_timer"):
            self.db.execute(f"DELETE FROM {t}")
        self.db.execute("COMMIT")
        self.heap.clear()
        idents = list(self.views.caches)
        self.views = ViewEngine(self.db)
        for ident in idents:
            snap = self.views.attach(ident)
            for c in self.by_identity.get(ident, ()):
                c.enqueue(dumps({"type": "snapshot", "views": snap}))
                c.enqueue('{"type":"applied"}')


def _s(n):
    return None if n is None else str(n)

