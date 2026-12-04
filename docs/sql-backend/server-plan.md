# Plan: `sql_server/`, a FastAPI + SQLite + WebSocket replacement for the SpacetimeDB module

The spec's main points match the TS source. I checked them in `spacetimedb/src/index.ts`, `reducers/game/{index,helpers}.ts`, `reducers/lobby/helpers.ts`, `reducers/chat/index.ts`, `shared/{map,physics}.ts`, `src/net.ts` and `src/config.ts`.

Toolchain on this machine: Node v26.8.2, Python 3.13.0, `node_modules/.bin/esbuild` present, uv not installed. Nothing was modified.

While checking the source I found four things the spec does not cover:
- **SQLite turns NaN into NULL.** A NaN coordinate would break the NOT NULL constraint.
- **Python's `math.floor(nan)` raises**, where JS returns NaN.
- **Python `max`/`min` treat signed zero and NaN differently from JS `Math.max`/`Math.min`.**
- **`struct.pack('f')` raises OverflowError** where JS `Math.fround` returns Infinity.

All four are handled below.

---

## 1. Toolchain and layout

**Toolchain**
- Python 3.13 (`requires-python = ">=3.12"`, because `sqlite3.connect(autocommit=...)` needs 3.12).
- `pyproject.toml` (PEP 621) works with both `uv sync` and `python -m venv .venv && pip install -e '.[dev]'`.
- Runtime deps: `fastapi>=0.115`, `uvicorn[standard]>=0.32` (uvloop, httptools, websockets), `orjson>=3.10`.
- Dev deps: `pytest`, `pytest-asyncio`, `websockets>=13` (test client), `psutil` (bench sampler).
- SQLite is the stdlib `sqlite3`, used synchronously on the event-loop thread. There is only one writer, and each transaction takes well under a millisecond, so `aiosqlite` would only add thread hops.
- **Run with exactly one uvicorn worker**: all state lives in the process.

```
sql_server/
  pyproject.toml
  README.md                 run, test and bench instructions; durability notes
  poptag_sql/
    __init__.py
    __main__.py             CLI: --db PATH|:memory:  --host  --port 8000  --sync normal|full|off
                            --bench-timings  --admin  (enables /admin/reset)
    config.py               mirrors spacetimedb/src/config.ts: MIN_PLAYERS=1, MAX_PLAYERS=4,
                            DISCONNECT_GRACE_US=30_000_000, CHAT_MAX=200, CHAT_HISTORY=50,
                            CHAT_COOLDOWN_US=400_000
    app.py                  create_app(db_path, clock=SystemClock(), rng=None) -> FastAPI.
                            The lifespan opens the DB, migrates, runs startup recovery and starts
                            the writer and scheduler. Routes: /ws, /health, /metrics, /schema,
                            /admin/reset.
    clock.py                SystemClock.now_us() = time.time_ns()//1000, plus sleep_until();
                            FakeClock for tests (advance() wakes sleepers)
    identity.py             mint(): 32 random bytes plus a token (secrets.token_urlsafe(32));
                            stores sha256(token). resolve(token) -> id | None
    db/
      schema.sql            DDL (section 2)
      database.py           open(), pragmas, migrate via meta.schema_version,
                            begin/commit/rollback helpers
      rows.py               NamedTuple per table (Player, Lobby, LobbyPlayer, LobbyChat, Game,
                            GamePlayer, GameBox, GameBomb, GamePowerup, ActiveConnection,
                            DisconnectTimer)
      tables.py             typed accessors per table (find/filter/insert/update/delete). Every
                            write goes through them and appends to tx.changelog.
    tx.py                   Tx (ReducerCtx equivalent): db, now (int µs), sender (bytes),
                            connection_id, random(), changelog, tables. SenderError(Exception).
    changelog.py            Change(table, op, old, new). coalesce() keeps the net effect per
                            (table, pk).
    writer.py               Job types, writer queue and loop: the transaction pipeline (section 4)
    scheduler.py            min-heap of (at_us, kind, id), lazy cancellation, wake event
    reducers/
      registry.py           @reducer(name, args=[...]). camelCase <-> snake_case maps;
                            scheduler-only names are stubs that raise.
      args.py               wire arg decoders: string, f32, f64, u64, identity
      lobby.py              create_lobby, join_lobby, toggle_ready, leave_lobby, kick_player,
                            expire_disconnect; helpers is_online, upsert_player, reset_ready,
                            remove_from_lobby
      chat.py               send_chat; helpers post_chat, post_system, clear_chat, name_of
      game.py               start_game, end_game_early, leave_game, move_player, place_bomb,
                            kick_bomb, explode_bomb; helpers can_act, running_game, game_solid,
                            check_win, end_game, remove_from_game, unready_lobby
      lifecycle.py          on_connect, on_disconnect, startup_recovery
    shared/
      jsnum.py              js_max, js_min, fround, js_len, js_trim, JS_WS regex, sanitize_str
      map.py                line-by-line port of shared/map.ts
      physics.py            line-by-line port of shared/physics.ts (movePlayerCircle optional)
    views/
      defs.py               ViewDef per view: wire name, pk field, key kind (lobby|chat|game|global),
                            SQL query per key, row -> wire-dict encoder
      engine.py             ViewMaintainer protocol + RecomputeMaintainer (baseline): dirty
                            derivation, per-transaction memo, per-identity caches, diff
      active_games.py       global cache; recomputes only dirty game ids
    connections.py          Connection (ws, identity, conn_id, out queue, sender task);
                            Registry: conn_id->Connection, identity->set[Connection]
    protocol.py             message builders and parsers (orjson; stdlib-json fallback for lone
                            surrogates), close codes, PROTOCOL_VERSION=1
    metrics.py              monotonic counters plus fixed-bucket histograms; /metrics JSON
  tests/
    conftest.py             in-memory server harness, FakeClock, seeded RNG, ws client fixture
    golden/gen_physics_vectors.mjs   esbuild-bundles src/shared/physics.ts and writes vectors
    golden/physics_vectors.json      committed (about 20k cases)
    test_jsnum.py  test_physics_golden.py  test_map.py
    test_reducers_lobby.py  test_reducers_chat.py  test_reducers_game.py  test_lifecycle.py
    test_scheduler.py  test_views.py  test_view_invariant.py (randomized)
    test_protocol_e2e.py
tools/bench/                TypeScript load generator for both backends (section 7)
```

The TS side is shown only to make the protocol concrete:
- `src/backend/sql/{protocol.ts,client.ts}`: a DOM-free protocol client, usable in Node by the bench.
- `src/net.ts`: switches on `Backend` from `src/config.ts`.

---

## 2. SQLite schema

**Pragmas, set at open:**
- `journal_mode=WAL`
- `synchronous=NORMAL` (switchable to FULL or OFF with `--sync`)
- `foreign_keys=OFF`
- `temp_store=MEMORY`
- `cache_size=-65536`
- `wal_autocheckpoint=1000` (the default, made explicit; measure checkpoint stalls)

Use one `sqlite3.Connection` (`autocommit=True`, `cached_statements=512`) with explicit `BEGIN IMMEDIATE`, `COMMIT` and `ROLLBACK`.

**Storage conventions**
- **Identity and ConnectionId:** BLOB (32 and 16 bytes). On the wire they are lowercase hex.
- **Timestamps:** INTEGER µs since the Unix epoch.
- **ScheduleAt:** INTEGER `scheduled_at` µs. Only the `Time` variant is used.
- **Option:** NULL.
- **bool:** INTEGER 0/1.
- **f32:** REAL holding an already-fround'ed value.
- **u64:** INTEGER (all values stay below 2^63).
- **Never-reused ids:** `AUTOINCREMENT`, so no id is reused across games.
- **Column `row`:** quoted, because it is a SQLite keyword.

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value) WITHOUT ROWID;          -- schema_version, module_identity
CREATE TABLE identity (id BLOB PRIMARY KEY CHECK (length(id)=32),
                       token_hash BLOB NOT NULL UNIQUE,
                       created_at INTEGER NOT NULL) WITHOUT ROWID;

CREATE TABLE player (id BLOB PRIMARY KEY, username TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE lobby  (code TEXT PRIMARY KEY, host BLOB NOT NULL) WITHOUT ROWID;
CREATE TABLE lobby_player (id BLOB PRIMARY KEY, lobby_id TEXT NOT NULL,
                           ready INTEGER NOT NULL, joined_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX lobby_player_lobby_id ON lobby_player(lobby_id);

CREATE TABLE lobby_chat (id INTEGER PRIMARY KEY AUTOINCREMENT, lobby_id TEXT NOT NULL,
                         seq INTEGER NOT NULL, sender BLOB, username TEXT NOT NULL,
                         text TEXT NOT NULL, sent_at INTEGER NOT NULL);
CREATE INDEX lobby_chat_lobby_seq ON lobby_chat(lobby_id, seq);

CREATE TABLE game (id INTEGER PRIMARY KEY AUTOINCREMENT, lobby_id TEXT NOT NULL UNIQUE,
                   started_at INTEGER NOT NULL, winner_name TEXT);
CREATE INDEX game_running ON game(id) WHERE winner_name IS NULL;

CREATE TABLE game_player (id BLOB PRIMARY KEY, game_id INTEGER NOT NULL,
                          x REAL NOT NULL, y REAL NOT NULL, speed REAL NOT NULL DEFAULT 180,
                          bomb_power INTEGER NOT NULL DEFAULT 2, max_bombs INTEGER NOT NULL DEFAULT 1,
                          health INTEGER NOT NULL DEFAULT 3, hit_at INTEGER) WITHOUT ROWID;
CREATE INDEX game_player_game_id ON game_player(game_id);

CREATE TABLE game_box (id INTEGER PRIMARY KEY AUTOINCREMENT, game_id INTEGER NOT NULL,
                       col INTEGER NOT NULL, "row" INTEGER NOT NULL);
CREATE INDEX game_box_game_id ON game_box(game_id);

CREATE TABLE game_bomb (scheduled_id INTEGER PRIMARY KEY AUTOINCREMENT,
                        scheduled_at INTEGER NOT NULL, game_id INTEGER NOT NULL,
                        owner BLOB NOT NULL, power INTEGER NOT NULL,
                        placed_at INTEGER NOT NULL, explode_at INTEGER NOT NULL,
                        x REAL NOT NULL, y REAL NOT NULL, dir_x REAL NOT NULL, dir_y REAL NOT NULL,
                        speed REAL NOT NULL, kicked_at INTEGER NOT NULL);
CREATE INDEX game_bomb_game_id ON game_bomb(game_id);
CREATE INDEX game_bomb_due ON game_bomb(scheduled_at);

CREATE TABLE game_powerup (id INTEGER PRIMARY KEY AUTOINCREMENT, game_id INTEGER NOT NULL,
                           col INTEGER NOT NULL, "row" INTEGER NOT NULL, kind INTEGER NOT NULL);
CREATE INDEX game_powerup_game_id ON game_powerup(game_id);

CREATE TABLE active_connection (connection_id BLOB PRIMARY KEY, identity BLOB NOT NULL) WITHOUT ROWID;
CREATE INDEX active_connection_identity ON active_connection(identity);

CREATE TABLE disconnect_timer (scheduled_id INTEGER PRIMARY KEY AUTOINCREMENT,
                               scheduled_at INTEGER NOT NULL, identity BLOB NOT NULL);
CREATE INDEX disconnect_timer_identity ON disconnect_timer(identity);
CREATE INDEX disconnect_timer_due ON disconnect_timer(scheduled_at);
```

The `ON CONFLICT` defaults are fine. Reducers check existence before inserting, as the TS does, and constraint errors become internal errors.

**Durability.** WAL with `synchronous=NORMAL` survives an app crash. On an OS crash or power loss it may lose the most recent commits, because WAL frames are fsynced only at checkpoint. `FULL` fsyncs on every commit.

The benchmark runs both `NORMAL` and `FULL` (and `:memory:` as a no-disk baseline) to bracket SpacetimeDB's commitlog policy. I believe its commitlog fsyncs are batched rather than done per transaction before the ack, but this needs checking (risk R6).

---

## 3. WebSocket protocol (v1)

**Transport and encoding**
- Endpoint: `GET /ws`, one per client, UTF-8 JSON in **text frames** (orjson).
- **All identifiers are camelCase on the wire**: view names, row fields, reducer names and arg names. They match the generated client types, so the adapter does no renaming. Python stays snake_case internally; the registry maps between them and also accepts snake_case reducer names.

**Value encoding**

| type | wire |
|---|---|
| Identity | 64-char lowercase hex string |
| ConnectionId | 32-char hex |
| u64 (ids, seq) | decimal string, e.g. `"42"` |
| Timestamp | decimal string of µs, e.g. `"1764691200123456"` |
| u8, u32 | JSON number |
| f32, f64 | JSON number, shortest round-trip repr (orjson/ryu is exact for JS) |
| Option | `null`; the client maps it to `undefined` |
| non-finite float (client to server only) | the string `"NaN"`, `"Infinity"` or `"-Infinity"`, because `JSON.stringify(NaN)` is `null`; the server's f32/f64 decoders accept these |

**Client to server**

```json
{"type":"hello","protocol":1,"token":null}
{"type":"hello","protocol":1,"token":"q2v...opaque"}
{"type":"call","id":17,"reducer":"createLobby","args":{"username":"Andy"}}
{"type":"call","id":18,"reducer":"joinLobby","args":{"username":"Bo","code":"QWER"}}
{"type":"call","id":19,"reducer":"kickPlayer","args":{"target":"c0ffee...64hex"}}
{"type":"call","id":20,"reducer":"movePlayer","args":{"x":101.3,"y":24}}
{"type":"call","id":21,"reducer":"kickBomb","args":{"bombId":"77","power":260,"aimAngle":0.5,"dirX":1,"dirY":0}}
{"type":"ping","id":5}
```

- `hello` must be the first frame. If it does not arrive within 10 s, the server closes with 4001.
- `id` is a client-chosen integer, unique while that call is in flight on the connection.
- Calls can be pipelined. The client does not need to wait for a result before sending the next call.
- Reducers, callable names (camelCase), and their args:
  - `createLobby{username}`
  - `joinLobby{username,code}`
  - `leaveLobby{}`
  - `toggleReady{}`
  - `startGame{}`
  - `kickPlayer{target}`
  - `sendChat{text}`
  - `leaveGame{}`
  - `endGameEarly{}`
  - `movePlayer{x,y}`
  - `placeBomb{}`
  - `kickBomb{bombId,power,aimAngle,dirX,dirY}`
  - `explodeBomb` always fails with `"Bombs explode on their own"`.
  - `expireDisconnect` always fails with `"This reducer is called by the scheduler only"`.

**Server to client**

```json
{"type":"welcome","protocol":1,"identity":"9f2c...64hex","token":"q2v...","connectionId":"3a...32hex","serverTime":"1764691200000000"}

{"type":"snapshot","views":{
  "myLobby":[{"code":"QWER","host":"9f2c..."}],
  "myLobbyMembers":[{"id":"9f2c...","username":"Andy","ready":false,"isHost":true,"online":true,"joinedAt":"1764691199000000"}],
  "myLobbyChat":[{"id":"57","seq":"0","sender":null,"username":"","text":"Andy created the lobby","sentAt":"1764691199000000"}],
  "myGame":[], "myGamePlayers":[], "myGameBoxes":[], "myGameBombs":[], "myGamePowerups":[],
  "activeGames":[{"id":"12","playerCount":4,"startedAt":"1764691100000000"}]}}

{"type":"applied"}

{"type":"tx","txId":"8812","ts":"1764691201234567","reducer":"movePlayer","views":{
  "myGamePlayers":{"inserts":[],"deletes":[],"updates":[
     {"id":"9f2c...","x":101.30000305175781,"y":24.0,"speed":180.0,"bombPower":2,"maxBombs":1,"health":3,"hitAt":null}]},
  "myGamePowerups":{"inserts":[],"deletes":["5"],"updates":[]}}}

{"type":"result","id":20,"ok":true,"txId":"8812"}
{"type":"result","id":18,"ok":false,"error":"Lobby not found","txId":null}
{"type":"result","id":22,"ok":true,"txId":null}          (silent return or no visible change)
{"type":"pong","id":5,"serverTime":"1764691201300000"}
{"type":"error","code":"bad_message","message":"..."}    (protocol-level, no call id)
```

**Snapshot and tx details**
- `snapshot.views` always contains all nine keys.
- The `tx.views` object contains only views that changed. Inside a view, empty arrays may be omitted. The adapter treats missing as `[]`.

**Delta semantics, against the client's current view cache keyed by PK**

| field | contents | adapter action |
|---|---|---|
| `deletes` | PK values: `code` for `myLobby`, `id` for every other view | look up the old row, remove it, fire `onDelete(old)` |
| `inserts` | full rows | fire `onInsert` |
| `updates` | full new rows | look up the old row by PK, replace it, fire `onUpdate(old, new)` |

- Old rows are not resent: the adapter already holds them, which keeps the payload comparable to BSATN deltas.
- A PK appears in at most one of the three lists per view.
- The adapter applies every view of one tx synchronously, in the nine-view order, and then calls `emit()` once.

**Other row shapes**
- `myGame`: `{"id","startedAt","winnerName"}`
- `myGameBoxes`: `{"id","col","row"}`
- `myGameBombs`: `{"id","owner","power","placedAt","explodeAt","x","y","dirX","dirY","speed","kickedAt"}`
- `myGamePowerups`: `{"id","col","row","kind"}`

`GET /schema` returns each view's field types and PK. A test checks the TS adapter's hard-coded decode table against it.

**Call results and error strings**
- `ok:false` carries the exact `SenderError` string.
- Bad args give `"Invalid arguments for <reducer>: <detail>"`.
- An unknown reducer gives `"No such reducer: <name>"`.
- An unexpected exception gives `"Internal error"`. The traceback is logged.
- `txId` is the transaction this call produced if the caller's identity saw changes in it, otherwise `null`.
- With `--bench-timings`, the result also carries `"srv":{"queueUs":..,"execUs":..,"commitUs":..,"viewsUs":..}`.

**Close codes**

| code | meaning |
|---|---|
| 4000 | protocol error |
| 4001 | hello timeout |
| 4002 | unsupported protocol version |
| 4008 | slow consumer (outbound queue over 10,000 messages) |
| 1012 | server restart |

**Ordering guarantees**
1. Per connection: `welcome`, then `snapshot`, then `applied`, then `tx` and `result` messages.
2. `tx` messages reach every connection in global commit order. `txId` strictly increases. A connection skips the ids that did not affect it.
3. For every call, the `tx` it produced (if the caller sees changes) is enqueued on the caller's connection **before** its `result`.
4. Calls from one connection are executed in the order received (FIFO writer queue).
5. Every connection of the same identity gets the same `tx` messages. The `result` goes only to the calling connection.
6. The snapshot is taken inside the writer, between transactions, so it is consistent with every later `tx`.
7. One `tx` message per committed transaction per affected connection. A transaction with no visible change sends nothing.

**Tokens**
- An unknown or malformed token mints a fresh identity and returns a new token, and the server logs a warning. This handles a DB reset between bench runs and stale tokens in sessionStorage.
- A token is accepted before the TCP stream is trusted. Token comparison uses the sha256 hash, a constant-time lookup by unique index.

**Reconnect.** The server treats a reconnect as a new connection: connect hook, fresh `welcome`, `snapshot` and `applied`. The adapter reconciles its cache.

---

## 4. Core architecture

### Components
- **Registry** (`connections.py`):
  - `conns: dict[conn_id, Connection]` and `by_identity: dict[bytes, set[Connection]]`.
  - Each `Connection` has an `asyncio.Queue[str]` outbound queue and a sender task (`await ws.send_text(msg)`), plus a receive task that parses frames and enqueues jobs.
  - Enqueuing is synchronous, which is what preserves the ordering guarantees. Only the sender awaits.
- **Writer** (`writer.py`):
  - A single `asyncio.Queue[Job]` drained by one task.
  - Job kinds: `CallJob(conn, req_id, reducer, args, t_recv)`, `ConnectJob(ws, token)`, `DisconnectJob(conn)`, `ScheduledJob(kind, scheduled_id)`, `AdminResetJob`.
  - A job runs fully synchronously between `BEGIN` and the end of fan-out enqueue: no `await` inside, so no other coroutine can see partial state.
- **Reducer registry:**
  - `@reducer("create_lobby", args=[("username","string")])` registers the snake name, derives the camel name `createLobby`, and accepts both on the wire.
  - Arg decoders:
    - `string`: must be a str; lone surrogates become U+FFFD, matching TextEncoder behaviour in the SDK.
    - `f32`: number or non-finite string, then `fround`.
    - `f64`: same, without rounding.
    - `u64`: a decimal string or a safe integer, 0 to 2^64-1.
    - `identity`: 64 hex chars.
  - Extra args are ignored. Missing args are an error.
- **Tx and changelog:**
  - Reducers see `tx.tables.game_player.find(id)`, `.filter_game(gid)`, `.insert(row)`, `.update(old, new)` and `.delete(row)`, mirroring `ctx.db`.
  - `update(old, new)` with `old == new` is skipped entirely: no SQL and no changelog entry.
  - Every write appends a `Change`.
  - `insert` returns the row with its autoinc id (`cursor.lastrowid`). Bulk box inserts use `executemany` and then read back ids with `SELECT ... WHERE game_id=? ORDER BY id`.
- **View engine** (`ViewMaintainer` interface):

  ```python
  class ViewMaintainer(Protocol):
      def attach(self, identity) -> dict[str, list[WireRow]]   # creates or reuses the cache; returns the snapshot
      def detach(self, identity) -> None                        # last connection gone
      def apply(self, changes: list[Change]) -> TxDeltas        # after COMMIT, inside the writer
  ```

  `RecomputeMaintainer` is the baseline:
  - **State:**
    - `caches: dict[identity, dict[view, dict[pk, tuple]]]`, only for identities with at least one connection.
    - `active: dict[game_id, tuple]` as the global `activeGames` cache.
    - `membership: dict[identity, (lobby_key, game_key)]`, kept current from the changelog.
  - **Dirty derivation** from the coalesced changelog. Each rule names the (view, key) groups and identities to recompute:

    | change | marks dirty |
    |---|---|
    | `lobby_player` I, old or new lobby L | all three lobby views for every identity in L, before and after, and for I itself (membership) |
    | `lobby` L | `myLobby` and `myLobbyMembers` for members of L |
    | `lobby_chat` L | `myLobbyChat` for members of L |
    | `player` I | `myLobbyMembers` for members of I's lobby |
    | `active_connection` I | `myLobbyMembers` for members of I's lobby |
    | `game` G | `myGame` for players of G; activeGames G |
    | `game_player` I in G | `myGamePlayers` for players of G, before and after; all five game views for I (membership); activeGames G on insert or delete |
    | `game_box`, `game_bomb`, `game_powerup` in G | that view for players of G |
    | `disconnect_timer`, `identity` | nothing |

    "Members of L" comes from `SELECT id FROM lobby_player WHERE lobby_id=?` after commit, unioned with the ids in the changelog's old rows, then filtered to identities that have a cache.
  - **Recompute:**
    - For each dirty identity, resolve its keys (from `membership`, refreshed from the changelog for its own rows).
    - For each dirty view, `rows = memo[(view,key)]`, otherwise run the view's SQL for that key. The memo is per transaction, so the four players of one game share one query.
    - Diff the result against `caches[identity][view]` by PK and tuple equality. That yields deletes, inserts and updates (changed tuples only), which gives no-op suppression per view.
    - Update the cache.
  - **active_games:**
    - Query only the dirty ids: `SELECT g.id, g.started_at, (SELECT count(*) FROM game_player WHERE game_id=g.id) FROM game g WHERE g.id IN (...) AND g.winner_name IS NULL`.
    - Diff against `active`.
    - The delta goes into every connection's message.
  - **View SQL** (key = lobby code, chat lobby id, or game id):
    - `myLobby`: `SELECT code, host FROM lobby WHERE code=?`. Only applies if the identity's `lobby_player` exists and the lobby exists.
    - `myLobbyMembers`: `SELECT lp.id, COALESCE(p.username,''), lp.ready, l.host = lp.id, EXISTS(SELECT 1 FROM active_connection ac WHERE ac.identity=lp.id), lp.joined_at FROM lobby_player lp JOIN lobby l ON l.code=lp.lobby_id LEFT JOIN player p ON p.id=lp.id WHERE lp.lobby_id=?`
    - `myLobbyChat`: `... FROM lobby_chat WHERE lobby_id=?`. The key comes from `lp.lobby_id`; this view does **not** require the lobby row.
    - `myGame`: the game by id. `myGamePlayers`, `myGameBoxes`, `myGameBombs` and `myGamePowerups` read by `game_id`. `myGame*` requires `game_player[I]`; `myGame` also requires the game row.
- **Broadcaster:**
  - For each identity with a non-empty delta, build `{"type":"tx",...}` once, serialize once, and enqueue the same string to each of its connections.
  - Connections whose identity has no per-user delta but where `activeGames` changed get one shared pre-serialized message.
  - Building the message for the many idle connections costs O(1) per transaction.
- **Scheduler:**
  - A heap of `(at_us, seq, kind, scheduled_id)`.
  - After each commit, the writer pushes every inserted `game_bomb` and `disconnect_timer` row (and any row whose `scheduled_at` changed).
  - Deletes are not tracked: cancellation is lazy. When the job runs, it re-selects the row by PK, and a missing row is a no-op.
  - The task loop:

    ```
    while running:
      if not heap: await wake.wait(); wake.clear(); continue
      delay = heap[0].at - clock.now_us()
      if delay > 0: await wait_for(wake.wait(), delay/1e6)  (timeout ok); continue
      pop all due entries, ordered by (at, scheduled_id) -> writer.submit(ScheduledJob)
    ```

    `wake` is set when a push lands earlier than the current head. FakeClock implements the same wait primitive.
- **Lifecycle:**
  - **Startup recovery** (one transaction, before the WS route accepts connections):
    1. For every `active_connection` row, run the `on_disconnect` logic: delete the row, and if the identity is offline, in a lobby and has no timer, insert a `disconnect_timer` at `now + 30 s`. This approximates SpacetimeDB running disconnect hooks for clients that were connected at shutdown (R7). The net effect is "clear `active_connection`" plus grace timers.
    2. Load every `game_bomb` and `disconnect_timer` row into the heap. Overdue rows fire immediately, in `(scheduled_at, id)` order.
    3. Load the `activeGames` cache.
    4. Seed `last_ts` and `tx_id` (tx ids can restart at 1; clients never persist them).
  - **Shutdown:** close sockets with 1012 and checkpoint the WAL.

### Transaction pipeline (pseudocode)

```python
async def writer_loop():
    while True:
        job = await queue.get(); t_deq = perf_ns()
        now = max(clock.now_us(), last_ts + 1); last_ts = now      # strictly increasing ctx.timestamp
        tx = Tx(db, now, sender=job.sender, connection_id=job.conn_id, rng=rng)
        if isinstance(job, DisconnectJob): registry.unregister(job.conn)   # gets no tx for its own disconnect
        db.execute("BEGIN IMMEDIATE")
        try:
            job.run(tx)                      # reducer / hook / scheduled body; pure sync
            db.execute("COMMIT"); outcome = OK
        except SenderError as e:
            db.execute("ROLLBACK"); tx.changelog.clear(); outcome = Err(str(e))
        except Exception:
            db.execute("ROLLBACK"); tx.changelog.clear(); log.exception(...); outcome = Err("Internal error")
            if isinstance(job, ScheduledJob): job.retry_as_delete_only = True   # avoid a hot loop
        t_commit = perf_ns()
        caller_tx = None
        if tx.changelog:
            changes = coalesce(tx.changelog)
            scheduler.observe(changes)
            deltas = views.apply(changes)                      # per identity + active_games
            tx_id = next_tx_id()
            sent_to = broadcaster.publish(tx_id, now, job.reducer_wire_name, deltas)  # sync enqueue
            if job.identity in sent_to: caller_tx = tx_id
        if isinstance(job, ConnectJob):                         # after deltas: snapshot = post-tx state
            conn = registry.register(job.ws, job.identity, job.conn_id)
            conn.enqueue(welcome(job.identity, job.token, job.conn_id, now))
            conn.enqueue(snapshot(views.attach(job.identity)))
            conn.enqueue(APPLIED)
        if isinstance(job, DisconnectJob) and not registry.by_identity.get(job.identity):
            views.detach(job.identity)
        if isinstance(job, CallJob) and job.conn.open:
            job.conn.enqueue(result(job.req_id, outcome, caller_tx, timings if bench else None))
        metrics.record(job, t_recv=job.t_recv, t_deq, t_commit, t_views=..., t_done=perf_ns())
```

**Connect and scheduled jobs**
- `ConnectJob.run(tx)` resolves or mints the identity (an `identity` row insert, invisible to clients). It then runs `on_connect`: delete that identity's `disconnect_timer` rows and insert `active_connection`.
- `ScheduledJob.run(tx)`:
  1. Re-select the row; if missing, return.
  2. If `row.scheduled_at > now`, re-push it and return.
  3. Run `explode_bomb(tx, row)` or `expire_disconnect(tx, row)`, whose bodies may return early.
  4. Always delete the row in the same transaction.
  5. `job.sender` is the module identity stored in `meta`.

**Fatal errors.** If `views.apply` raises after commit, server and client state may have diverged. Log the error and close every connection with 1011. Clients reconnect and resnapshot. This must stay a should-never-happen path, covered by the invariant test.

**Backpressure.** If a connection's outbound queue exceeds 10,000 messages, close it with 4008. The writer queue is unbounded, but its depth is a metric.

---

## 5. Reducer notes (non-obvious parts only)

**JS emulation (`shared/jsnum.py`)**
- `js_max(a, b)` / `js_min(a, b)`: if either is NaN, return NaN. Order `+0` above `-0`. Otherwise return the larger (or smaller). Use these wherever the TS uses `Math.max`/`Math.min`: the clamps, `hitsSolid` nearest point, friction and the kick speed clamp. Python's `max(-0.0, 0)` returns `-0.0`; JS returns `0`.
- `fround(v)`:
  - Try `struct.unpack('<f', struct.pack('<f', v))[0]`.
  - On OverflowError, return `math.copysign(math.inf, v)`.
  - NaN stays NaN.
- `js_len(s) = len(s.encode('utf-16-le', 'surrogatepass')) // 2`.
- `JS_WS` is the ECMAScript whitespace plus line-terminator set: `\t\n\v\f\r    -     　﻿`.
  - `js_trim` strips exactly that set.
  - The chat collapse uses `re.sub(f'[{JS_WS}]+', ' ', ...)`, not Python `\s`, which would also match `\x1c-\x1f` and `\x85`.

**Lobby reducers**
- `create_lobby`:
  - Order: username check, then the "already in a lobby" check, then the code loop (`rng.choice(A-Z)` ×4 while `lobby.find(code)`), then upsert player, then insert lobby, then insert `lobby_player`, then post the system line `"{username} created the lobby"`, using the trimmed name.
  - Lobby codes use `secrets.SystemRandom` in production and an injected `random.Random(seed)` in tests.
- `join_lobby`:
  - Checks run in exactly the spec order.
  - `code = js_trim(code).upper()`. Non-ASCII uppercasing differences can only lead to "Lobby not found", so they are harmless.
  - The full-lobby message is `f"Lobby is full (max {MAX_PLAYERS} players)"`.
  - Run `reset_ready` before inserting the new member.
- `remove_from_lobby`:
  - Host handoff takes the smallest `joined_at`, with ties going to the first row by PK order. Strictly increasing `ctx.timestamp` makes ties impossible.
  - Order of effects: `remove_from_game` first, then delete the `lobby_player` row. If no members remain, delete the lobby and clear its chat, with **no** system line. Otherwise post `"{name_of} {reason}"`, then the host line, then `reset_ready`.
- `expire_disconnect`: return if `is_online`; otherwise `remove_from_lobby(identity, "disconnected")`.

**Chat**
- `post_chat`:
  - `lines = SELECT ... WHERE lobby_id=? ORDER BY seq`. `seq = lines[-1].seq + 1` if there are any lines, otherwise 0.
  - Insert, then delete the oldest `len(lines) - 49` lines if that number is positive.
  - `name_of`: `player.username or "Someone"`.
- `send_chat`:
  - Order: lobby check, then clean: `re.sub(r'[\x00-\x1f\x7f]', ' ')`, then the JS-whitespace collapse, then `js_trim`.
  - Then the empty check, then the length check with `js_len > 200`, then the cooldown scan for `sender == caller and now - sent_at < 400_000`.

**Game reducers**
- `start_game`:
  - Members are sorted by `joined_at`.
  - The min-player message is `f"Need at least {MIN_PLAYERS} players to start"`.
  - If a finished game exists, `end_game` it first. Winner is set, so no unready.
  - Insert the game, then 109 boxes with `executemany` in row-major order, then players at `SPAWNS[i % 4]` via `tile_center` (ints become floats), then `check_win`.
  - With one player, the game row is inserted and then updated within the same transaction. The recompute diff sends one `myGame` insert that already has `winnerName`, and **no** `activeGames` change. The incremental maintainer must coalesce the changelog to get the same result.
- `move_player`:
  - Arguments arrive already `fround`ed by the decoder.
  - **NaN in x or y is a silent return**, done before the player lookup. This is a documented deviation (R2): SQLite would store NULL, and `math.floor(nan)` raises. ±Infinity clamps exactly as in JS.
  - Order: lookup ("You are not in a game"), then `can_act`, then clamp with `js_min(js_max(x, 0), 720)`, then `col, row = floor(x/48), floor(y/48)`, then loop over `game_powerup` rows in this game at that tile: delete each and apply `apply_power_up` to `(bomb_power, speed, max_bombs)`.
  - Finally `update(old, new)`. An identical row skips the write, so nothing is broadcast and the result has `txId: null`.
- `place_bomb`:
  - Count the caller's bombs in the game; if `count >= max_bombs`, raise `"No bombs left"`.
  - `explode = now + 3_000_000`. Insert with `scheduled_at = explode_at = explode`, x and y copied from the f32 values stored on the player, all direction and speed fields 0, `kicked_at = now`.
  - The heap push happens after commit, through `scheduler.observe`.
- `kick_bomb`:
  - Bad `bombId` encoding is an arg error. Non-finite values in power, aimAngle, dirX or dirY raise `"Invalid kick"`, checked **before** the player lookup. The decoder therefore must not reject non-finite f64 values.
  - Then: `can_act`; then `"Bomb not found"` (missing or other game); then a silent return if `now >= explode_at`.
  - `pos = bomb_position(bomb, now - kicked_at, game_solid(gid))`. The int difference stays an int until the division inside `bomb_position`.
  - Reach check: `math.hypot(dx, dy) > 48` gives `"Too far from the bomb"`. Then `face = (cos, sin)` and `is_in_kick_cone`.
  - `unit()` uses `len < 0.001`, falling back to `face`.
  - Update: `speed = js_min(js_max(power, 0), 600)`, `kicked_at = now`, with `scheduled_at` and `explode_at` unchanged, so the heap entry stays valid.
- `explode_bomb`:
  - Follow spec 4.3 exactly. Use `at = explode_at` for physics and `now` for `hit_at`.
  - Damage is checked against the tile `floor(x/48)` of the stored f32 x.
  - Restart only rolling bombs other than this one, with `since > 0`, using the **old** solid set, and set `kicked_at = bomb.explode_at`.
  - For boxes in blast order: delete the box, then if `rng.random() < 0.35`, insert a powerup with `kind = pick_power_up(rng.random())`.
  - The scheduled-job wrapper deletes the bomb row at the end, also on early return.
  - Everything commits in one transaction, so clients get it in one `tx` message (the bomb/box ordering constraint).
- `check_win`, `end_game`, `remove_from_game` and `leave_game`: straight ports.
  - The winner name falls back to `"Player"`; a draw is `""`.
  - `end_game` unreadies only when `winner_name` is None.
  - `leave_game` clears `ready` afterwards.
- `end_game_early`: raises `"You are not in a game"` or `"Only the host can end the game"`.
- `can_act`: `health > 0 and (hit_at is None or now - hit_at >= 1_000_000)`.

**Physics port**
- A line-by-line port: `STEP_MICROS = 1_000_000 / 120`, `steps = math.floor(elapsed / STEP_MICROS)`, `friction = 120 / 120`, `step_px = speed / 120`.
- Axis-by-axis movement: the y test uses the updated x.
- `dx*dx + dy*dy < r*r`, and `KICK_HALF_ANGLE = (25 * math.pi) / 180`.
- `pick_power_up` iterates kinds `[1, 2, 3, 4, 5]` with total 14.
- Ints from `math.floor` are fine: `col*48` is exact, and mixed int/float subtraction is exact.

---

## 6. Testing plan

1. **Physics golden vectors** (`tests/golden/gen_physics_vectors.mjs`, run with `node`):
   - It uses `esbuild.build({entryPoints:['src/shared/physics.ts'], bundle:true, write:false, format:'esm'})` from the repo's `node_modules`, then imports the result via a `data:` URL. This avoids the extensionless `./map` import that Node's type stripping cannot resolve.
   - It uses a seeded PRNG to generate:
     - about 10k `bombPosition` cases: random box subsets (each MAP box kept with p=0.5); x and y uniform over the map, including starts inside walls and at edges; random direction (unit and non-unit, axis-aligned); speeds in {0, 1, 160, 260, 360, 600, random}; elapsed in {0, 1, k×8333, k×8334, random up to 3.6e6, realistic `at - kicked_at` diffs}.
     - about 5k `blast` cases (random tile, power 1–8, random boxes).
     - `isInKickCone`, `pickPowerUp` (rolls near the 4/14, 8/14, 12/14 and 13/14 boundaries) and `applyPowerUp` cases.
   - Inputs and outputs are written as JSON (shortest round-trip floats) to `physics_vectors.json`, which is committed.
   - `test_physics_golden.py` compares with `==` **and** a bitwise `struct.pack('<d')` comparison, so -0 is caught.
   - A second, non-skipped test regenerates the vectors with a new seed when `node` is on PATH (`pytest -m golden`).
   - **Chained-replay case:** place, kick, explosion restarts another rolling bomb. Compare TS-computed and Python-computed restarted rows bit for bit.
2. **jsnum unit tests:**
   - `fround(1e39) == inf`, `fround(0.1)`.
   - `js_max(-0.0, 0)` is `+0`; NaN propagates.
   - `js_len("😀") == 2`.
   - `js_trim("﻿a\x85")` gives `"a\x85"`.
   - The chat collapse leaves `\x85` alone.
3. **Reducer tests:**
   - Harness: `Server(db=":memory:", clock=FakeClock(t0), rng=Random(1))` plus `await srv.call(identity, "createLobby", {...})`, returning `(outcome, per_identity_deltas)` without a socket.
   - One test per error string:
     - `Username must be 1-20 characters` (empty, 21 chars, 10 emoji = 20 OK, 11 emoji fail)
     - `You are already in a lobby`
     - `Lobby not found`
     - `This lobby is in a game right now` (joining a finished-game lobby succeeds)
     - `Lobby is full (max 4 players)`
     - `You are not in a lobby` (toggle, leave, kick, chat, start)
     - `The game has already started` (toggle, start)
     - `Only the host can kick players`
     - `You can't kick yourself; leave the lobby instead`
     - `That player is not in your lobby`
     - `Only the host can start the game`
     - `Need at least 1 players to start` (unreachable with min 1; test via config override)
     - `Everyone must be ready to start`
     - `You are not in a game` (leave, move, place, kick, endEarly)
     - `Only the host can end the game`
     - `No bombs left`
     - `Invalid kick` (also with "You are not in a game" for a non-player sending NaN: Invalid kick must win)
     - `Bomb not found`
     - `Too far from the bomb`
     - `Bomb is outside your kick angle`
     - `Message is empty`
     - `Message is too long (max 200 characters)`
     - `Slow down a little` (399,999 µs fails; 400,000 µs passes)
     - `Bombs explode on their own`
     - `This reducer is called by the scheduler only`
   - Behaviour tests:
     - Rollback leaves zero changes.
     - Silent returns while knocked down.
     - Host handoff order and system lines.
     - Last member leaving deletes the lobby and chat with no line.
     - 51st chat line evicts the oldest; seq continues.
     - Powerup pickup and caps.
     - Explode damage, the 4 s invulnerability window, elimination leading to a win or a draw (`""`).
     - Leaving a game with dead players gives a draw; the last player leaving deletes the game.
     - `end_game` cancels bomb timers (the heap entry fires as a no-op).
     - Kick within the explode window is silent.
     - The explode restart sets `kicked_at = explode_at`.
     - The scheduler fires late and still uses `explode_at`.
4. **Lifecycle and scheduler tests** (FakeClock):
   - Disconnect leads to `online` false for lobby-mates and a timer row. A reconnect within 30 s cancels it. A second connection keeps `online` true.
   - Expiry after 30 s posts "X disconnected" and does a host handoff.
   - Startup recovery: seed `active_connection` and overdue bombs, start the app, check bombs fire in order and timers are created.
5. **View tests:**
   - Identical `movePlayer` gives no message to anyone and `txId: null`. `x + 0.02` gives exactly one update per game member.
   - Joining gives full members and chat inserts to the joiner and one insert each to the others.
   - `startGame` gives each player 109 box inserts plus players, and every connection, including one with no lobby, gets one `activeGames` insert.
   - A solo start gives a `myGame` insert with the winner and no `activeGames` traffic.
   - The win transaction gives a `myGame` update and an `activeGames` delete to all connections.
6. **View invariant test** (randomized, the key regression guard for later incremental work):
   - 10–20 identities run 5,000 random reducer calls and scheduled advances against a seeded RNG.
   - After each transaction, assert that each identity's cache equals a fresh full recompute, and that the deltas applied to a client-side model reproduce the cache.
   - The same test later runs against `IncrementalMaintainer`.
7. **Protocol E2E** (`test_protocol_e2e.py`):
   - Uvicorn runs in-process on a random port. FakeClock is injected via `create_app`; the scheduler waits on it.
   - Three `websockets` clients with a small Python mirror of the TS adapter's cache logic:
     1. C connects anonymously and gets an empty snapshot, then `applied`.
     2. A `createLobby` gets `welcome` → `snapshot` → `applied`, then a `tx` with three lobby views, then the result. The test asserts the tx arrives before the result.
     3. B `joinLobby` with A's code.
     4. Both `toggleReady`; A `startGame`. Both get 109 boxes; C gets an `activeGames` insert with playerCount 2.
     5. B moves onto A's tile and A sees the update. B re-sends the same position and nobody receives anything.
     6. A `placeBomb`; advance 3 s; explode; B health 2 with `hitAt` set, in one tx with the bomb delete.
     7. Repeat with 4 s advances until B is at 0. Both get `myGame.winnerName = "A"`. C gets an `activeGames` delete. Lobby `ready` resets.
     8. B `leaveGame`, then `leaveLobby`. A sees the system lines.
     9. Drop A's socket and reconnect with its token: same identity, snapshot contains the lobby.
     10. Drop it again and advance 30 s: "A disconnected".
   - Throughout, assert monotonic `txId`, one tx per call, and the exact error strings over the wire.
8. **Cross-backend conformance (optional, phase 6):**
   - The bench client's scripted scenario runs against both backends and records normalized view states after each call. Ids are mapped to first-seen ordinals and lobby codes and timestamps are masked.
   - Diff the recordings.

---

## 7. Benchmark plan

The tool is `tools/bench/` (TypeScript, run with Node 26), with one `BackendDriver` interface:

```ts
interface BackendDriver {
  connect(token?: string): Promise<{ identityHex: string; token: string }>;
  call(reducer: string, args: object): Promise<string | null>;   // null = ok
  onTx(cb: (views: TxViewChanges, recvAt: number) => void): void; // one callback per server message
  view(name): Row[];
  close(): void;
}
```

**Drivers**
- **SpacetimeDB driver:** uses `DbConnection` from `src/module_bindings` and the real `spacetimedb` SDK. Node 26 has global WebSocket. It does not use `net.ts`, because that needs sessionStorage.
- **SQL driver:** uses the same `src/backend/sql/client.ts` that the browser uses, so it also exercises the adapter.

**Bots** (`bot.ts`), seeded RNG:
- Lobby phase: groups of 4. One bot creates a lobby, three join, everyone toggles ready, then the host starts.
- Game phase:
  - Open-loop movement on a fixed 50 ms timer (`setInterval` drift-corrected), not waiting for results, as the real client does.
  - Paths are a random walk through `movePlayerCircle` over the current box set, with a rest nudge on stop.
  - `placeBomb` with probability set per scenario, and a `kickBomb` when a bomb is within reach, with a preceding move send as in GameScene.
  - Chat every ~10 s in the lobby.
  - On game end: `leaveGame`, ready up again and restart.

**Scenarios**
- **S0 idle:** N connected, no games. Measures baseline CPU and memory and the cost of `activeGames` fan-out when another driver starts games.
- **S1 move-only:** G games × 4 bots, moves only. Games never end. This is the main steady state: 80 tx/s per game.
- **S2 full mix:** moves plus bombs every ~4 s per bot, kicks, games ending and restarting (exercises the 113-row `startGame` and explosions).
- **S3 lobby churn:** create, join, chat, leave loops.
- **S4 ramp:** add a game every 10 s until p99 `movePlayer` round trip exceeds 100 ms or achieved tx/s falls below 95% of offered. Report the knee for each backend.

**Metrics**

All client-side times use the load generator's own clock (`performance.now()`), so there is no cross-machine skew.

| metric | how |
|---|---|
| Reducer round trip per reducer | send to promise resolve, recorded with hdr-histogram-js: p50/p95/p99/p999/max |
| Fan-out latency (primary, backend-agnostic) | each mover logs `sendTime[(identity, fround(x), fround(y))]`. Every move is unique because the bot always changes x or y by at least 0.02. When an observer bot gets the matching `myGamePlayers` update, record `recv - send`. This is mover to server to other player, the latency players feel. |
| Commit to observer (secondary) | SQL: `tx.ts` against the local clock, same host only. SpacetimeDB: the event timestamp if 2.x exposes it to non-callers (R1); otherwise this metric applies to SQL only. |
| Throughput | achieved committed tx/s against offered. SQL from `/metrics`; SpacetimeDB from counted results plus the observed update rate. |
| Error, timeout and disconnect counts | per run |
| Bytes in and out per second | counted on client sockets |
| Explosion lateness | SQL: server-side `run_at - explode_at`. Both backends: client-side, bomb-row-delete arrival minus `explodeAt` converted to local time via the clock offset. |
| Server CPU % and RSS | a `psutil` sampler at 1 Hz on the server PID (uvicorn process, or the `spacetimedb-standalone` process), written to CSV |
| Load-generator CPU | also sampled; a run is invalid if it exceeds ~70% of a core |

**Server timing hooks (SQL)**

Collected in `metrics.py`, exposed at `/metrics`, and optionally attached to results with `--bench-timings`:
- `t_recv` (frame received, before JSON decode)
- `t_decoded`
- `t_deq` (queue wait = `t_deq - t_decoded`)
- `t_exec_end` (reducer)
- `t_commit_end` (COMMIT, including any fsync)
- `t_views_end` (dirty derivation, queries, diff)
- `t_serialized`
- `t_enqueued` (all connections)
- per-connection `t_sent` after `ws.send_text` returns

Also recorded: rows changed per transaction, dirty identities per transaction, writer queue depth, outbound queue depth (max), WAL checkpoint durations (wrap `PRAGMA wal_checkpoint` or watch for commit-time outliers).

**Fairness rules**
- Same machine and localhost for both: `spacetime start` (standalone, local) with the module published using `--delete-data` before each run, versus `python -m poptag_sql --db bench.sqlite` with the DB reset each run (`/admin/reset` or a new file).
- Same bot code and seeds. 30 s warmup, 120 s measurement, 3 repetitions; report the median and spread.
- Release builds only. Neither server under a debugger. Python with uvloop.
- Report the SQL server at `--sync normal` and `--sync full`, plus `:memory:`, to bracket durability.
- Record, without "fixing" them:
  - architectural differences: JSON vs BSATN, single-threaded Python vs multi-threaded SpacetimeDB, client-authoritative moves without rate limits.
  - machine specs, versions and git SHA in the results JSON.
- Ideally run the load generator on a second machine on a LAN as a confirmation run.

Output is one `results/<backend>-<scenario>-<ts>.json` per run. `tools/bench/report.ts` prints comparison tables.

---

## 8. Phases, sizes and risks

| phase | content | size |
|---|---|---|
| P0 | pyproject, `app.py` lifespan, schema and migrate, identity mint/resolve, `/ws` hello → welcome → empty snapshot → applied, `/health` | ~300 LOC, 0.5 day |
| P1 | `jsnum`, map and physics ports, golden-vector generator and tests | ~350 LOC + vectors, 0.5–1 day |
| P2 | Tx, changelog, table accessors, registry and arg decoding, all reducers, lifecycle hooks, scheduler and startup recovery, reducer and lifecycle tests | ~1,100 LOC + ~800 test LOC, 2–3 days |
| P3 | RecomputeMaintainer, `activeGames`, broadcaster, full protocol (tx/result ordering, close codes, backpressure), view and invariant tests, E2E test | ~600 LOC + ~600 test LOC, 2 days |
| P4 | TS adapter (`src/backend/sql/*`, `Backend` enum, `net.ts` switch, Identity/Timestamp shims, null→undefined, bigint decode, per-tx atomic apply plus one `emit`), manual play-test in the browser | ~400 TS LOC, 1–2 days |
| P5 | Bench harness, both drivers, scenarios S0–S4, sampler, report | ~800 TS LOC, 2 days |
| P6 | Optimizations measured against P5: memoized group caches (one cache per lobby or game key instead of per identity), in-memory membership index, `IncrementalMaintainer` (single-table views projected directly from the coalesced changelog; small lookups for `myLobbyMembers` and `activeGames`), binary frames, optional cross-backend conformance test | 2–3 days, optional |

**Risks and open questions**

- **R1. Fan-out metadata in SpacetimeDB 2.x.** I am not sure 2.x exposes reducer and timestamp info for transactions caused by *other* clients (the event may be a bare "transaction"). The value-matching fan-out metric does not depend on it. Verify early in P5.
- **R2. NaN in `movePlayer`.** The SQL server does a silent return; SpacetimeDB stores NaN. Clients never send NaN; document the deviation.
  - Separately: if anything ever writes NaN into a REAL column, SQLite stores NULL. Assert finiteness in the `game_player` and `game_bomb` accessors and fail loudly.
- **R3. Unknown token.** The SQL server mints a new identity; SpacetimeDB rejects an invalid JWT, and I am not sure what it does with a well-formed token signed by another instance. Confirm this is acceptable for the adapter's reconnect path.
- **R4. Strictly increasing `ctx.timestamp`** (`max(now, last + 1)`) differs slightly from SpacetimeDB. It guarantees no `joined_at` ties and monotonic event order, but a backwards wall-clock jump freezes time at `last + 1` per transaction until the clock catches up. Acceptable; log jumps.
- **R5. Python throughput ceiling.**
  - My estimate is 150–300 µs per `movePlayer` transaction: decode, three SQL statements, commit, one memoized view query, four diffs, one serialize, four enqueues. That gives roughly 3–6k tx/s, or about 40–70 games of 4 before the knee. Treat this as a hypothesis to measure in S4.
  - JSON vs BSATN and the GIL are part of what is being compared; state that in the report.
- **R6. Durability equivalence.** Confirm SpacetimeDB's commitlog fsync policy for the version in use before claiming "comparable durability". Otherwise report all three SQL sync modes. WAL checkpoints can cause p99 spikes; consider a PASSIVE checkpoint when the writer queue is empty.
- **R7. Startup semantics.** The plan runs disconnect logic for stale `active_connection` rows, giving 30 s grace timers. If SpacetimeDB instead just drops them without hooks, a player whose server restarts would stay in the lobby forever. Verify which behaviour SpacetimeDB has and match it.
- **R8. Explosion fairness under load.** The writer queue is FIFO, so a backlog of moves delays explosions. SpacetimeDB treats scheduled reducers the same way, I believe. Measure lateness. Do not add priority unless SpacetimeDB demonstrably has it, because that would bias the benchmark.
- **R9. Scheduled reducer failure.** In SpacetimeDB the row presumably stays deleted, but this is unclear. The SQL server rolls back and then deletes the row in a follow-up transaction to avoid hot retry loops. No current scheduled body throws.
- **R10. Lone surrogates.** orjson rejects lone-surrogate escapes. Fall back to stdlib `json.loads` and sanitize to U+FFFD (SpacetimeDB strings are valid UTF-8). Low impact.
- **R11. Float equality in the diff.** Tuple `==` treats `-0.0 == 0.0` as unchanged; SpacetimeDB compares bytes, so it would send an update. This is negligible: positions are clamped through `js_max`, which yields `+0`.
- **R12. Client reconnect bug.** `net.ts` has no `onAutomaticReconnect`, so status stays "reconnecting". The SQL adapter should mark `"connected"` on its own reconnect; decide whether to also patch the SpacetimeDB path so the browser behaves the same on both backends. The bench is unaffected because it reconnects explicitly.
- **R13. `uvicorn --workers` must be 1.** Make `__main__` refuse more than one worker.
- **R14. Text frames.** `send_text` needs a `str`, so orjson output is decoded once per message. Binary frames (ArrayBuffer plus TextDecoder on the client) are an easy P6 win if serialization shows up in profiles.

### Critical files for implementation
- docs/sql-backend/spec.md
- spacetimedb/src/reducers/game/index.ts (with spacetimedb/src/reducers/game/helpers.ts)
- spacetimedb/src/shared/physics.ts (with spacetimedb/src/shared/map.ts)
- spacetimedb/src/reducers/lobby/helpers.ts (with spacetimedb/src/reducers/chat/index.ts and spacetimedb/src/index.ts)
- src/net.ts (with src/config.ts and src/module_bindings/)