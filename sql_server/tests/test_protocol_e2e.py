"""End to end over real WebSockets: uvicorn in-process, real clock."""

from __future__ import annotations

import asyncio
import json
import socket

import pytest
import uvicorn
import websockets

from poptag_sql.app import create_app


@pytest.fixture
async def url():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(create_app(":memory:"), host="127.0.0.1", port=port, log_level="warning"))
    task = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.01)
    yield f"ws://127.0.0.1:{port}/ws"
    server.should_exit = True
    await task


class WsClient:
    def __init__(self, ws):
        self.ws = ws
        self.msgs: list[dict] = []
        self.next_id = 0

    @classmethod
    async def open(cls, url: str, token: str | None = None) -> "WsClient":
        c = cls(await websockets.connect(url))
        await c.ws.send(json.dumps({"type": "hello", "protocol": 1, "token": token}))
        welcome = await c.recv()
        assert welcome["type"] == "welcome"
        c.identity, c.token = welcome["identity"], welcome["token"]
        c.snapshot = await c.recv()
        assert c.snapshot["type"] == "snapshot" and len(c.snapshot["views"]) == 10
        assert (await c.recv())["type"] == "applied"
        return c

    async def recv(self) -> dict:
        m = json.loads(await asyncio.wait_for(self.ws.recv(), 5))
        self.msgs.append(m)
        return m

    async def call(self, reducer: str, **args) -> tuple[list[dict], dict]:
        """Returns (messages before the result, the result)."""
        self.next_id += 1
        await self.ws.send(json.dumps({"type": "call", "id": self.next_id, "reducer": reducer, "args": args}))
        before = []
        while True:
            m = await self.recv()
            if m["type"] == "result" and m["id"] == self.next_id:
                return before, m
            before.append(m)

    async def until(self, pred, timeout: float = 6.0) -> dict:
        async def go():
            while True:
                m = await self.recv()
                if pred(m):
                    return m
        return await asyncio.wait_for(go(), timeout)


async def test_hello_rules(url):
    async with websockets.connect(url) as ws:
        await ws.send(json.dumps({"type": "hello", "protocol": 99}))
        with pytest.raises(websockets.ConnectionClosed) as e:
            await ws.recv()
        assert e.value.rcvd.code == 4002
    async with websockets.connect(url) as ws:
        await ws.send(json.dumps({"type": "hello", "protocol": 1, "token": "not-ours"}))
        with pytest.raises(websockets.ConnectionClosed) as e:
            await ws.recv()
        assert e.value.rcvd.code == 4003


async def test_game_over_the_wire(url, monkeypatch):
    # Real clock here: skip the start countdown rather than wait it out.
    from poptag_sql.shared.gamemap import GAME
    monkeypatch.setattr(GAME, "countdownMicros", 0)
    a = await WsClient.open(url)
    b = await WsClient.open(url)
    watcher = await WsClient.open(url)

    before, res = await a.call("createLobby", username="Ann")
    assert res["ok"] and res["txId"] is not None
    # The caller's own transaction arrives before its result.
    assert before and before[0]["type"] == "tx" and before[0]["txId"] == res["txId"]
    code = before[0]["views"]["myLobby"]["inserts"][0]["code"]

    _, res = await b.call("joinLobby", username="Ben", code=code)
    assert res["ok"]
    _, res = await b.call("joinLobby", username="Ben", code=code)
    assert res == {"type": "result", "id": 2, "ok": False, "txId": None, "error": "You are already in a lobby"}

    for c in (a, b):
        assert (await c.call("toggleReady"))[1]["ok"]
    before, res = await a.call("startGame")
    assert res["ok"]
    tx = next(m for m in before if m["type"] == "tx" and "myGameBoxes" in m["views"])
    assert len(tx["views"]["myGameBoxes"]["inserts"]) == 109
    act = await watcher.until(lambda m: m["type"] == "tx")
    assert act["views"]["activeGames"]["inserts"][0]["playerCount"] == 2

    # A move reaches the other player as one update with f32 coordinates.
    _, res = await a.call("movePlayer", x=30.3, y=24)
    upd = await b.until(lambda m: m["type"] == "tx" and m["views"].get("gamePlayerPos", {}).get("updates"))
    row = upd["views"]["gamePlayerPos"]["updates"][0]
    assert row["id"] == a.identity and row["x"] == 30.299999237060547
    assert "myGamePlayers" not in upd["views"]
    # Same position again: committed, but nothing to send, so no tx id.
    _, res = await a.call("movePlayer", x=30.3, y=24)
    assert res["ok"] and res["txId"] is None

    # A bomb goes off ~3 s later in a single transaction.
    _, res = await a.call("placeBomb")
    assert res["ok"]
    boom = await b.until(lambda m: m["type"] == "tx" and m.get("reducer") == "__bomb__", timeout=5)
    assert boom["views"]["myGameBombs"]["deletes"]

    # Reconnect with the token: same identity, the game is in the snapshot.
    await b.ws.close()
    b2 = await WsClient.open(url, token=b.token)
    assert b2.identity == b.identity
    assert len(b2.snapshot["views"]["myGameBoxes"]) > 0
    online = await a.until(lambda m: m["type"] == "tx" and "myLobbyMembers" in m["views"])
    assert online

    for c in (a, b2, watcher):
        await c.ws.close()
