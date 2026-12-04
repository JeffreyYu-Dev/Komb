"""Randomized guard for the view engine: after every transaction, what each
client was sent (snapshot + deltas) must equal a fresh full recompute.

This is what lets the recompute-and-diff engine be swapped for a faster
incremental one later without breaking clients.
"""

from __future__ import annotations

import math
import random

from harness import Harness

from poptag_sql.views import LOBBY_VIEWS, GAME_VIEWS


def _check(h: Harness, step: str) -> None:
    for c in h.clients:
        if not c.conn.open:
            continue
        c.drain()
        want = h.server.views.full_recompute(bytes.fromhex(c.identity))
        for v in LOBBY_VIEWS + GAME_VIEWS:
            got = c.views.get(v, {})
            assert got == want[v], f"{c.name} {v} differs after {step}"
        active = {r["id"]: r for r in h.server.views._load_active().values()}
        assert c.views.get("activeGames", {}) == active, f"{c.name} activeGames differs after {step}"


async def test_random_play():
    rnd = random.Random(7)
    h = await Harness().start()
    try:
        clients = [await h.connect(f"c{i}") for i in range(10)]
        for step in range(2500):
            c = rnd.choice(clients)
            r = rnd.random()
            code = None
            lobbies = [x.rows("myLobby") for x in clients]
            codes = [l[0]["code"] for l in lobbies if l]
            if r < 0.06:
                await c.call("createLobby", username=f"u{rnd.randrange(99)}")
            elif r < 0.14 and codes:
                code = rnd.choice(codes)
                await c.call("joinLobby", username=f"u{rnd.randrange(99)}", code=code)
            elif r < 0.17:
                await c.call("leaveLobby")
            elif r < 0.27:
                await c.call("toggleReady")
            elif r < 0.33:
                await c.call("startGame")
            elif r < 0.35:
                others = [x for x in clients if x is not c]
                await c.call("kickPlayer", target=rnd.choice(others).identity)
            elif r < 0.40:
                await c.call("sendChat", text=rnd.choice(["hi", "gg", "  ", "x" * 5]))
            elif r < 0.65:
                me = next((p for p in c.rows("gamePlayerPos") if p["id"] == c.identity), None)
                if me:
                    await c.call("movePlayer", x=me["x"] + rnd.uniform(-30, 30), y=me["y"] + rnd.uniform(-30, 30))
            elif r < 0.72:
                await c.call("placeBomb")
            elif r < 0.76:
                bombs = c.rows("myGameBombs")
                if bombs:
                    b = rnd.choice(bombs)
                    await c.call("kickBomb", bombId=b["id"], power=rnd.choice([160, 260, 360]),
                                 aimAngle=rnd.uniform(-math.pi, math.pi), dirX=rnd.uniform(-1, 1), dirY=rnd.uniform(-1, 1))
            elif r < 0.78:
                await c.call("leaveGame")
            elif r < 0.80:
                # Drop and reconnect with the same token.
                await h.disconnect(c)
                h.clients.remove(c)
                new = await h.connect(c.name, token=c.token)
                clients[clients.index(c)] = new
            else:
                await h.advance(rnd.choice([50_000, 400_000, 1_000_000, 3_000_000]))
            _check(h, f"step {step}")
        # Let every pending disconnect timer fire too.
        await h.advance(31_000_000)
        _check(h, "end")
        assert h.server.tx_id > 500
    finally:
        await h.stop()
