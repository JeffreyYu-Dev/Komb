"""Reducer behaviour and exact error strings, against the TS module's (docs/sql-backend/spec.md section 3)."""

from __future__ import annotations

import math

from harness import Harness

from poptag_sql.shared.gamemap import GAME, tile_center


async def lobby_of(h: Harness, n: int, ready: bool = True):
    """n clients in one lobby, the first as host."""
    clients = [await h.connect(f"p{i}") for i in range(n)]
    assert await clients[0].call("createLobby", username="Host") is None
    code = clients[0].rows("myLobby")[0]["code"]
    for i, c in enumerate(clients[1:], 1):
        assert await c.call("joinLobby", username=f"P{i}", code=code.lower()) is None
    if ready:
        for c in clients:
            assert await c.call("toggleReady") is None
    return clients, code


async def game_of(h: Harness, n: int):
    clients, code = await lobby_of(h, n)
    assert await clients[0].call("startGame") is None
    await h.advance(GAME.countdownMicros)  # players can't act during the countdown
    return clients, code


def pos_of(c, ident):
    p = next(p for p in c.rows("gamePlayerPos") if p["id"] == ident)
    return p["x"], p["y"]


# ---------- lobby ----------


async def test_usernames(h):
    a = await h.connect()
    assert await a.call("createLobby", username="   ") == "Username must be 1-20 characters"
    assert await a.call("createLobby", username="x" * 21) == "Username must be 1-20 characters"
    # JS length counts UTF-16 units: 10 emoji = 20 is fine, 11 is not.
    assert await a.call("createLobby", username="😀" * 11) == "Username must be 1-20 characters"
    assert await a.call("createLobby", username="😀" * 10) is None
    assert await a.call("createLobby", username="again") == "You are already in a lobby"


async def test_join_errors(h):
    clients, code = await lobby_of(h, 4, ready=False)
    e = await h.connect("e")
    assert await e.call("joinLobby", username="E", code="ZZZZ") == "Lobby not found"
    assert await e.call("joinLobby", username="E", code=code) == "Lobby is full (max 4 players)"
    assert await clients[3].call("leaveLobby") is None
    for c in clients[:3]:
        assert await c.call("toggleReady") is None
    assert await clients[0].call("startGame") is None
    # Single survivor rules don't end a 3-player game: it is running.
    assert await e.call("joinLobby", username="E", code=code) == "This lobby is in a game right now"


async def test_join_resets_ready_and_posts(h):
    (a,), code = await lobby_of(h, 1)
    assert a.rows("myLobbyMembers")[0]["ready"] is True
    b = await h.connect("b")
    assert await b.call("joinLobby", username=" Bo ", code=f" {code.lower()} ") is None
    members = {m["username"]: m for m in a.rows("myLobbyMembers")}
    assert members["Host"]["ready"] is False and members["Bo"]["ready"] is False
    assert [l["text"] for l in sorted(a.rows("myLobbyChat"), key=lambda l: int(l["seq"]))] == [
        "Host created the lobby", "Bo joined",
    ]
    # The joiner gets the whole member list and chat.
    assert len(b.rows("myLobbyMembers")) == 2 and len(b.rows("myLobbyChat")) == 2


async def test_kick_and_host_handoff(h):
    (a, b, c), code = await lobby_of(h, 3, ready=False)
    assert await b.call("kickPlayer", target=a.identity) == "Only the host can kick players"
    assert await a.call("kickPlayer", target=a.identity) == "You can't kick yourself; leave the lobby instead"
    x = await h.connect("x")
    assert await a.call("kickPlayer", target=x.identity) == "That player is not in your lobby"
    assert await a.call("kickPlayer", target=c.identity) is None
    assert c.rows("myLobby") == [] and c.rows("myLobbyMembers") == []
    assert await a.call("leaveLobby") is None
    lobby = b.rows("myLobby")[0]
    assert lobby["host"] == b.identity
    texts = [l["text"] for l in sorted(b.rows("myLobbyChat"), key=lambda l: int(l["seq"]))]
    assert texts[-3:] == ["P2 was kicked", "Host left", "P1 is now the host"]
    assert await b.call("leaveLobby") is None
    assert await b.call("leaveLobby") == "You are not in a lobby"
    assert h.server.db.execute("SELECT count(*) FROM lobby").fetchone()[0] == 0
    assert h.server.db.execute("SELECT count(*) FROM lobby_chat").fetchone()[0] == 0


async def test_not_in_lobby(h):
    a = await h.connect()
    for r, args in (("toggleReady", {}), ("leaveLobby", {}), ("startGame", {}), ("sendChat", {"text": "hi"}),
                    ("kickPlayer", {"target": "00" * 32})):
        assert await a.call(r, **args) == "You are not in a lobby", r


async def test_start_rules(h):
    (a, b), _ = await lobby_of(h, 2, ready=False)
    assert await b.call("startGame") == "Only the host can start the game"
    assert await a.call("startGame") == "Everyone must be ready to start"
    for c in (a, b):
        await c.call("toggleReady")
    assert await a.call("startGame") is None
    assert await a.call("startGame") == "The game has already started"
    assert await a.call("toggleReady") == "The game has already started"
    assert len(a.rows("myGameBoxes")) == 109
    assert pos_of(a, a.identity) == tile_center(0, 0)
    assert pos_of(a, b.identity) == tile_center(14, 12)
    assert {p["gameId"] for p in a.rows("gamePlayerPos")} == {a.rows("myGame")[0]["id"]}
    players = {p["id"]: p for p in a.rows("myGamePlayers")}
    assert "x" not in players[a.identity] and players[a.identity]["kills"] == 0


async def test_countdown_blocks_actions(h):
    (a, b), _ = await lobby_of(h, 2)
    assert await a.call("startGame") is None
    # Silently ignored until the countdown is over, like being knocked down.
    assert await a.call("movePlayer", x=30, y=24) is None
    assert await a.call("placeBomb") is None
    assert pos_of(b, a.identity) == tile_center(0, 0) and a.rows("myGameBombs") == []
    await h.advance(GAME.countdownMicros)
    assert await a.call("movePlayer", x=30, y=24) is None
    assert pos_of(b, a.identity) == (30.0, 24.0)


async def test_solo_start_wins_at_once(h):
    (a,), _ = await lobby_of(h, 1)
    watcher = await h.connect("w")
    assert await a.call("startGame") is None
    game = a.rows("myGame")[0]
    assert game["winnerName"] == "Host"
    # Inserted and won in one transaction: never listed as active.
    assert watcher.rows("activeGames") == []
    assert not any(v == "activeGames" for v, *_ in watcher.events)


# ---------- chat ----------


async def test_chat(h):
    (a, b), _ = await lobby_of(h, 2, ready=False)
    assert await a.call("sendChat", text=" \n\t ") == "Message is empty"
    assert await a.call("sendChat", text="x" * 201) == "Message is too long (max 200 characters)"
    assert await a.call("sendChat", text="hello\u0000\nthere  you") is None
    assert await a.call("sendChat", text="again") == "Slow down a little"
    # Transaction times step 1 µs past each other when the clock stands
    # still, so leave a little margin around the 400 ms boundary.
    await h.advance(399_980)
    assert await a.call("sendChat", text="again") == "Slow down a little"
    await h.advance(40)
    assert await a.call("sendChat", text="again") is None
    lines = sorted(b.rows("myLobbyChat"), key=lambda l: int(l["seq"]))
    assert lines[-2]["text"] == "hello there you" and lines[-2]["sender"] == a.identity
    assert lines[0]["sender"] is None  # system line


async def test_chat_history_cap(h):
    (a,), _ = await lobby_of(h, 1, ready=False)
    for i in range(60):
        await h.advance(400_000)
        assert await a.call("sendChat", text=f"m{i}") is None
    lines = sorted(a.rows("myLobbyChat"), key=lambda l: int(l["seq"]))
    assert len(lines) == 50
    assert lines[-1]["text"] == "m59" and int(lines[-1]["seq"]) == 60


# ---------- game ----------


async def test_not_in_game(h):
    a = await h.connect()
    for r, args in (("leaveGame", {}), ("movePlayer", {"x": 1, "y": 1}), ("placeBomb", {}),
                    ("kickBomb", {"bombId": "1", "power": 1, "aimAngle": 0, "dirX": 1, "dirY": 0}),
                    ("endGameEarly", {})):
        assert await a.call(r, **args) == "You are not in a game", r
    assert await a.call("kickBomb", bombId="1", power="NaN", aimAngle=0, dirX=1, dirY=0) == "Invalid kick"
    assert await a.call("explodeBomb") == "Bombs explode on their own"
    assert await a.call("expireDisconnect") == "This reducer is called by the scheduler only"
    assert await a.call("nope") == "No such reducer: nope"
    assert (await a.call("movePlayer", x="a", y=1)).startswith("Invalid arguments for movePlayer")


async def test_move_no_op_and_nudge(h):
    (a, b), _ = await game_of(h, 2)
    h.drain_all()
    b.events.clear()
    assert await a.call("movePlayer", x=30.3, y=24) is None
    assert pos_of(b, a.identity)[0] == math.fsum([30.299999237060547])  # rounded to f32
    # Moves only touch the position view, never the per-player stats.
    assert {v for v, *_ in b.events} == {"gamePlayerPos"}
    n = len(b.events)
    assert await a.call("movePlayer", x=30.3, y=24) is None  # same row: nobody hears anything
    b.drain()
    assert len(b.events) == n
    assert await a.call("movePlayer", x=30.32, y=24) is None  # the rest nudge does change it
    b.drain()
    assert len(b.events) == n + 1


async def test_move_clamps_and_nan(h):
    from poptag_sql.reducers import game as g

    (a, b), _ = await game_of(h, 2)
    before = g.NAN_MOVES_IGNORED
    assert await a.call("movePlayer", x="NaN", y=5) is None
    assert g.NAN_MOVES_IGNORED == before + 1
    assert await a.call("movePlayer", x="Infinity", y=-5) is None
    assert pos_of(a, a.identity) == (720.0, 0.0)


async def test_bombs_damage_and_win(h):
    (a, b), _ = await game_of(h, 2)
    assert await a.call("placeBomb") is None
    assert await a.call("placeBomb") == "No bombs left"
    bomb = a.rows("myGameBombs")[0]
    assert int(bomb["explodeAt"]) - int(bomb["placedAt"]) == GAME.fuseMs * 1000
    # b walks onto a's tile.
    assert await b.call("movePlayer", x=24, y=30) is None
    await h.advance(3_000_000)
    assert a.rows("myGameBombs") == []
    hp = {p["id"]: p for p in a.rows("myGamePlayers")}
    assert hp[a.identity]["health"] == 2 and hp[b.identity]["health"] == 2
    assert hp[b.identity]["hitAt"] is not None
    # a hit b (credited) and itself (not).
    assert (hp[a.identity]["hits"], hp[a.identity]["kills"]) == (1, 0)
    assert (hp[b.identity]["hits"], hp[b.identity]["kills"]) == (0, 0)
    # The bomb delete and the damage came in the same transaction.
    tx = [m for m in a.msgs if m["type"] == "tx" and "myGameBombs" in m["views"] and m["views"]["myGameBombs"].get("deletes")][-1]
    assert "myGamePlayers" in tx["views"]
    # Knocked down: moves and bombs are silently ignored for 1 s.
    assert await a.call("placeBomb") is None
    assert a.rows("myGameBombs") == []
    # Two more blasts (after invincibility) knock both out: a draw.
    for _ in range(2):
        await h.advance(4_000_000)
        assert await a.call("placeBomb") is None
        await h.advance(3_000_000)
    game = a.rows("myGame")[0]
    assert game["winnerName"] == ""
    hp = {p["id"]: p for p in a.rows("myGamePlayers")}
    assert (hp[a.identity]["hits"], hp[a.identity]["kills"]) == (3, 1)


async def test_leave_game_win_and_end(h):
    (a, b), code = await game_of(h, 2)
    watcher = await h.connect("w")
    assert len(watcher.rows("activeGames")) == 1
    assert await b.call("leaveGame") is None
    assert [p["id"] for p in a.rows("gamePlayerPos")] == [a.identity]
    assert h.server.db.execute("SELECT player_count FROM game").fetchone()[0] == 1
    assert a.rows("myGame")[0]["winnerName"] == "Host"
    assert watcher.rows("activeGames") == []
    assert b.rows("myGame") == [] and b.rows("myGameBoxes") == []
    assert await a.call("leaveGame") is None  # last one out deletes the game
    assert h.server.db.execute("SELECT count(*) FROM game").fetchone()[0] == 0
    assert h.server.db.execute("SELECT count(*) FROM game_box").fetchone()[0] == 0
    assert h.server.db.execute("SELECT count(*) FROM game_player_pos").fetchone()[0] == 0


async def test_kick(h):
    (a, b), _ = await game_of(h, 2)
    assert await a.call("placeBomb") is None
    bomb_id = a.rows("myGameBombs")[0]["id"]
    assert await b.call("kickBomb", bombId=bomb_id, power=260, aimAngle=0, dirX=1, dirY=0) == "Too far from the bomb"
    # a stands on the bomb: the cone check passes inside the bomb radius.
    assert await a.call("kickBomb", bombId="999999", power=260, aimAngle=0, dirX=1, dirY=0) == "Bomb not found"
    assert await a.call("kickBomb", bombId=bomb_id, power=9999, aimAngle=0, dirX=0, dirY=5) is None
    bomb = a.rows("myGameBombs")[0]
    assert (bomb["dirX"], bomb["dirY"], bomb["speed"]) == (0.0, 1.0, 600.0)
    # b drops a bomb, steps 30 px left of it, and faces left (away from it).
    assert await b.call("placeBomb") is None
    b_bomb = next(x for x in b.rows("myGameBombs") if x["owner"] == b.identity)
    x, y = tile_center(14, 12)
    assert await b.call("movePlayer", x=x - 30, y=y) is None
    assert await b.call("kickBomb", bombId=b_bomb["id"], power=100, aimAngle=math.pi, dirX=1, dirY=0) == "Bomb is outside your kick angle"
    assert await b.call("kickBomb", bombId=b_bomb["id"], power=100, aimAngle=0, dirX=1, dirY=0) is None


async def test_explosion_restarts_rolling_bombs(h):
    """A blast that breaks boxes restarts other rolling bombs from explode_at."""
    (a, b), _ = await game_of(h, 2)
    assert await a.call("placeBomb") is None  # a at (0,0): breaks the box at (2,0)? power 2 reaches it
    await h.advance(500_000)
    assert await b.call("placeBomb") is None
    b_bomb = next(x for x in b.rows("myGameBombs") if x["owner"] == b.identity)
    assert await b.call("kickBomb", bombId=b_bomb["id"], power=360, aimAngle=math.pi, dirX=-1, dirY=0) is None
    a_bomb = next(x for x in a.rows("myGameBombs") if x["owner"] == a.identity)
    await h.advance(2_500_000)  # a's bomb explodes
    rolled = b.rows("myGameBombs")[0]
    assert rolled["kickedAt"] == a_bomb["explodeAt"]


# ---------- lifecycle ----------


async def test_disconnect_grace(h):
    (a, b), _ = await lobby_of(h, 2, ready=False)
    await h.disconnect(b)
    assert {m["id"]: m["online"] for m in a.rows("myLobbyMembers")}[b.identity] is False
    # Back within 30 s: still in the lobby.
    b2 = await h.connect("b2", token=b.token)
    assert b2.identity == b.identity and len(b2.rows("myLobbyMembers")) == 2
    assert {m["id"]: m["online"] for m in a.rows("myLobbyMembers")}[b.identity] is True
    await h.disconnect(b2)
    await h.advance(30_000_000)
    assert len(a.rows("myLobbyMembers")) == 1
    texts = [l["text"] for l in a.rows("myLobbyChat")]
    assert "P1 disconnected" in texts


async def test_two_tabs_one_identity(h):
    (a, b), _ = await lobby_of(h, 2, ready=False)
    b2 = await h.connect("b-tab2", token=b.token)
    await h.disconnect(b)
    assert {m["id"]: m["online"] for m in a.rows("myLobbyMembers")}[b.identity] is True
    assert await b2.call("sendChat", text="still here") is None


async def test_tokens(h):
    import pytest

    from poptag_sql.server import InvalidToken

    a = await h.connect()
    assert a.token.startswith("pt1.")
    # Our format but unknown here (database was reset): a new identity.
    c = await h.connect("c", token="pt1.unknown")
    assert c.identity != a.identity
    # Not a token this server could ever have issued: rejected.
    with pytest.raises(InvalidToken):
        await h.connect("d", token="eyJhbGciOi.jwt.token")


async def test_startup_recovery(tmp_path):
    db = str(tmp_path / "t.sqlite")
    h1 = Harness()
    h1.server = type(h1.server)(db, clock=h1.clock)
    await h1.start()
    (a, b), _ = await lobby_of(h1, 2, ready=False)
    assert await a.call("toggleReady") is None
    await h1.server.stop()  # crash-like: no disconnect hooks ran

    h2 = Harness()
    h2.clock.t = h1.clock.t
    h2.server = type(h2.server)(db, clock=h2.clock)
    await h2.start()
    rows = h2.server.db.execute("SELECT count(*) FROM active_connection").fetchone()[0]
    timers = h2.server.db.execute("SELECT count(*) FROM disconnect_timer").fetchone()[0]
    assert rows == 0 and timers == 2
    await h2.advance(30_000_000)
    assert h2.server.db.execute("SELECT count(*) FROM lobby_player").fetchone()[0] == 0
    await h2.stop()
