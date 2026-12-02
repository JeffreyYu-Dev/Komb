"""Drive a Server in-process: fake clock, fake connections, and a client-side
model that applies snapshot/tx messages the way the TS adapter does."""

from __future__ import annotations

import asyncio
import random

from poptag_sql.protocol import loads
from poptag_sql.server import Connection, Server

T0 = 1_764_691_200_000_000  # µs


class FakeClock:
    def __init__(self, t: int = T0):
        self.t = t
        self.server: Server | None = None

    def now_us(self) -> int:
        return self.t


async def settle(server: Server, rounds: int = 20) -> None:
    for _ in range(rounds):
        await asyncio.sleep(0)
        if server.jobs.empty():
            await asyncio.sleep(0)


class Client:
    """One connection plus the rows it has been sent, keyed by view and PK."""

    def __init__(self, h: "Harness", name: str):
        self.h = h
        self.name = name
        self.conn = Connection(send=self._noop, close=self._close)
        self.msgs: list[dict] = []
        self.views: dict[str, dict[str, dict]] = {}
        self.events: list[tuple[str, str, dict | None, dict | None]] = []  # (view, kind, old, new)
        self.next_id = 0
        self.closed: tuple[int, str] | None = None
        self.token: str | None = None
        self.identity: str | None = None

    async def _noop(self, _msg: str) -> None:
        pass

    async def _close(self, code: int, reason: str) -> None:
        self.closed = (code, reason)

    def drain(self) -> list[dict]:
        out = []
        while not self.conn.queue.empty():
            raw = self.conn.queue.get_nowait()
            if raw is None:
                continue
            m = loads(raw)
            out.append(m)
            self._apply(m)
        self.msgs.extend(out)
        return out

    def _apply(self, m: dict) -> None:
        pk = lambda v: "code" if v == "myLobby" else "id"
        if m["type"] == "welcome":
            self.identity, self.token = m["identity"], m["token"]
        elif m["type"] == "snapshot":
            self.views = {v: {r[pk(v)]: r for r in rows} for v, rows in m["views"].items()}
        elif m["type"] == "tx":
            for v, d in m["views"].items():
                cache = self.views.setdefault(v, {})
                for k in d.get("deletes", []):
                    self.events.append((v, "delete", cache.pop(k), None))
                for r in d.get("inserts", []):
                    assert r[pk(v)] not in cache, f"insert of existing row in {v}"
                    cache[r[pk(v)]] = r
                    self.events.append((v, "insert", None, r))
                for r in d.get("updates", []):
                    old = cache[r[pk(v)]]
                    cache[r[pk(v)]] = r
                    self.events.append((v, "update", old, r))

    def rows(self, view: str) -> list[dict]:
        self.drain()
        return list(self.views.get(view, {}).values())

    async def call(self, reducer: str, **args) -> str | None:
        """Call a reducer; returns None on success or the error string."""
        self.next_id += 1
        rid = self.next_id
        self.h.server.call(self.conn, rid, reducer, args)
        for _ in range(200):
            await asyncio.sleep(0)
            for m in self.drain():
                if m["type"] == "result" and m["id"] == rid:
                    return None if m["ok"] else m["error"]
            for m in self.msgs:
                if m["type"] == "result" and m["id"] == rid:
                    return None if m["ok"] else m["error"]
        raise AssertionError(f"no result for {reducer}")


class Harness:
    def __init__(self):
        self.clock = FakeClock()
        self.server = Server(":memory:", clock=self.clock, rng=random.Random(1))
        self.clients: list[Client] = []

    async def start(self) -> "Harness":
        await self.server.start()
        return self

    async def stop(self) -> None:
        await self.server.stop()

    async def connect(self, name: str = "c", token: str | None = None) -> Client:
        c = Client(self, name)
        await self.server.connect(c.conn, token)
        c.drain()
        self.clients.append(c)
        return c

    async def disconnect(self, c: Client) -> None:
        self.server.disconnect(c.conn)
        await settle(self.server)

    async def advance(self, us: int) -> None:
        """Move the fake clock `us` past the latest transaction and let the scheduler fire what is due.

        (Transaction times step 1 µs past each other while the clock stands
        still, so they can run a little ahead of the fake clock.)"""
        self.clock.t = max(self.clock.t, self.server.last_ts) + us
        self.server.wake.set()
        await settle(self.server, 50)
        for c in self.clients:
            c.drain()

    def drain_all(self) -> None:
        for c in self.clients:
            c.drain()
