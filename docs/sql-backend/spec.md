# Requirements spec: replacing Poptag's SpacetimeDB module with FastAPI, SQLite and WebSocket

Source of truth: this repo on branch `sql_adapter`.
- **Server module:** `spacetimedb/src/` — the `db/tables.ts`, `views/*`, `reducers/{lobby,game,chat}/*`, `index.ts`, `config.ts` and `shared/*` files.
- **Client:** `src/net.ts`, `src/config.ts`, `src/scenes/*`, `src/entities/*`.
- **Shared code:** `src/shared/{map,physics}.ts` is byte-identical to `spacetimedb/src/shared/` (I checked with diff).
- **SDK version:** `spacetimedb` 2.13.x.

Below, "the client" means the browser game. "Reducer" means one atomic, serialized transaction. Every error string is quoted exactly, because clients show them as written.

---

## 1. Client-facing API surface

### 1.1 How the client connects (src/net.ts)
There is one module-level `DbConnection`, built like this:
- `.withUri(connection.host)` and `.withDatabaseName(connection.db)`.
  - Defaults: `?local` gives `ws://localhost:3000`, db `poptag`.
  - `?host=...&db=...` overrides both.
  - Otherwise the values come from `VITE_SPACETIMEDB_HOST` (default `https://maincloud.spacetimedb.com`) and `VITE_SPACETIMEDB_DB_NAME` (default `poptag`).
- `.withToken(sessionStorage.getItem(tokenKey) ?? undefined)`, where `tokenKey = \`${host}/${db}/auth_token\``.
- `.withAutomaticReconnect()`.
- `.onConnect((_c, id, token) => { sessionStorage.setItem(tokenKey, token); identity = id; status = "connected"; emit(); })`.
- `.onDisconnect((_ctx, _err, nextAttempt) => status = nextAttempt !== undefined ? "reconnecting" : "offline")` (then emit).
- `.onConnectError(...)` does the same as onDisconnect, plus `console.error`.

It subscribes once to nine views and sets `synced = true` in `onApplied`. The views, in order:
1. `my_lobby`
2. `my_lobby_members`
3. `my_lobby_chat`
4. `my_game`
5. `my_game_players`
6. `my_game_boxes`
7. `my_game_bombs`
8. `my_game_powerups`
9. `active_games`

Row callbacks that call `emit()`:
- `onInsert` and `onDelete` on all nine.
- `onUpdate` on `myLobbyMembers`, `myGame`, `activeGames`, `myGameBombs` and `myGamePlayers`.
- There is no `onUpdate` on `myLobby`, `myLobbyChat`, `myGameBoxes` or `myGamePowerups`. A host change to `my_lobby` is still noticed, because the same transaction updates `my_lobby_members.isHost`.

`emit()` coalesces calls. It sets a `pending` flag and runs every listener once in a `queueMicrotask`. So all row callbacks from one server message must be applied synchronously in one pass. Listeners then see one consistent post-transaction state.

**Clock offset.** `clockOffsetMicros` starts at `-Infinity`. `observeServerTime(ts)` keeps the maximum of `Number(ts.microsSinceUnixEpoch) - Date.now()*1000`. It is fed by:
- `myGame.onInsert` → `g.startedAt`
- `myGameBombs.onInsert` → `b.placedAt`
- `myGameBombs.onUpdate` → the new `b.kickedAt`
- `myGamePlayers.onUpdate` when `player.health < prev.health && player.hitAt` → `player.hitAt`

`serverNowMicros()` returns `Date.now()*1000 + offset`, or `+0` while no offset is known. **Server timestamps must therefore be real wall-clock microseconds since the Unix epoch.**

### 1.2 The `net` object (every member)
| member | behaviour |
|---|---|
| `status` (getter) | `"connecting" \| "connected" \| "reconnecting" \| "offline"` |
| `synced` (getter) | true after the first subscription `onApplied` |
| `identity` (getter) | `Identity \| null` |
| `conn` (getter) | the raw DbConnection. **No scene or entity reads it**: grep found no uses outside `net.ts`. |
| `isMe(id)` | `!!identity && id.isEqual(identity)` |
| `lobby()` | first row of `my_lobby`, or null |
| `members()` | `my_lobby_members` sorted by `Number(a.joinedAt.microsSinceUnixEpoch - b.joinedAt.microsSinceUnixEpoch)` |
| `chat()` | `my_lobby_chat` sorted by `seq` (bigint compare) |
| `game()` | first row of `my_game`, or null |
| `gamePlayers()`, `boxes()`, `bombs()`, `powerups()`, `activeGames()` | all rows of the matching view |
| `serverNowMicros()` | see 1.1 |
| `isHost()` | `lobby && isMe(lobby.host)` |
| `onChange(fn)` | adds a listener and returns an unsubscribe function |
| `call(fn: (c: DbConnection) => Promise<void>)` | Returns the string `"Not connected to the server"` if `status !== "connected"`. Otherwise it awaits `fn(conn)` and returns `null` on success, or `e.message` (or `String(e)`) on rejection. |
| `savedUsername` (get/set) | localStorage key `"poptag/username"`; client-only |
| exports `MIN_PLAYERS=1`, `MAX_PLAYERS=4` | from `src/config.ts` `lobby` |

### 1.3 Every reducer call site
All calls go through `net.call((c) => c.reducers.X(args))`. Only `c.reducers.*` is ever touched on the connection object.

| call | site | args |
|---|---|---|
| `createLobby` | LobbyScene:179 | `{ username: string }` |
| `joinLobby` | LobbyScene:182 | `{ username: string, code: string }`. The input field allows only letters, uppercases them, and has maxLength 4. Join is enabled only when the length is 4. |
| `leaveLobby` | LobbyScene:318, GameScene:281 ("Home" button: switches scene first, then calls) | `{}` |
| `toggleReady` | LobbyScene:410 | `{}` |
| `startGame` | LobbyScene:416 (host only) | `{}` |
| `kickPlayer` | LobbyScene:609 | `{ target: Identity }` |
| `sendChat` | LobbyScene:701 | `{ text: string }` (trimmed; input maxLength 200) |
| `leaveGame` | GameScene:271 (Exit), EndScene:52 (Lobby button) | `{}` |
| `movePlayer` | GameScene:713 and :718 | `{ x: number, y: number }` |
| `placeBomb` | GameScene:731 | `{}` |
| `kickBomb` | GameScene:600 | `{ bombId: bigint, power: number, aimAngle: number, dirX: number, dirY: number }` |

`endGameEarly` exists on the server but **the client never calls it**. Keep it for API parity.

How callers use the result:
- **LobbyScene** `run()` shows the error string in a card.
- **sendChat** shows the error under the chat box.
- **leaveGame** just `console.warn`s on error.
- **movePlayer**, **placeBomb** and **leaveLobby** from the game ignore the result (`void`).
- **kickBomb** keeps the result only for debug output.

### 1.4 SDK types the client relies on (an adapter must emulate them)
- **`Identity`**: an object with `.isEqual(other)` and `.toHexString()`. SpacetimeDB identities are 32 bytes, so the hex string is 64 hex characters.
  - `toHexString()` is used as a Map key for player sprites.
  - It is part of the chat cache key.
  - `playerColor` falls back to `parseInt(id.toHexString().slice(-4), 16)` when the player is not in the members list.
- **`Timestamp`**: an object with `.microsSinceUnixEpoch: bigint`.
  - Code does `Number(ts.microsSinceUnixEpoch)` and `ts.microsSinceUnixEpoch / 1000n` (bigint division in `chatTime`).
  - It also subtracts bigints in the `members()` sort.
- **u64 values are `bigint`**: bomb, box, powerup, game and chat `id`, plus chat `seq`.
  - `GameScene` keeps `Map<bigint, Bomb>` and `Map<bigint, powerup>`, and passes `bombId` (a bigint) back to `kickBomb`.
  - Chat sorts by comparing `seq` bigints.
  - Mixing in `number` silently breaks Map lookups.
- **u8, u32, f32 and f64 values are JS `number`.**
- **Option fields are `undefined` when None, never `null`.** This is critical:
  - `sceneForGame()` uses `game.winnerName === undefined` to choose the Game scene versus the End scene. `winnerName === ""` means a draw, so `""` must stay distinct from None.
  - Chat uses `!line.sender` for system lines.
  - `Player.sync` uses `row.hitAt ? ... : -Infinity`.
- **Field names on the client are camelCase.** The generated bindings map them to snake_case wire names; see section 2.

### 1.5 Row shapes the client reads (camelCase / wire name)
- **my_lobby**: `code: string` (PK), `host: Identity`
- **my_lobby_members**: `id: Identity` (PK), `username: string`, `ready: bool`, `isHost`/`is_host: bool`, `online: bool`, `joinedAt`/`joined_at: Timestamp`
- **my_lobby_chat**: `id: u64` (PK), `seq: u64`, `sender: Option<Identity>`, `username: string`, `text: string`, `sentAt`/`sent_at: Timestamp`
- **my_game**: `id: u64` (PK), `startedAt`/`started_at: Timestamp`, `winnerName`/`winner_name: Option<string>`
- **my_game_players**: `id: Identity` (PK), `x: f32`, `y: f32`, `speed: f32`, `bombPower`/`bomb_power: u8`, `maxBombs`/`max_bombs: u8`, `health: u8`, `hitAt`/`hit_at: Option<Timestamp>`
- **my_game_boxes**: `id: u64` (PK), `col: u8`, `row: u8`
- **my_game_bombs**: `id: u64` (PK; this is the bomb's `scheduledId`), `owner: Identity`, `power: u8`, `placedAt`/`placed_at`, `explodeAt`/`explode_at`, `x: f64`, `y: f64`, `dirX`/`dir_x: f64`, `dirY`/`dir_y: f64`, `speed: f64`, `kickedAt`/`kicked_at: Timestamp`
- **my_game_powerups**: `id: u64` (PK), `col: u8`, `row: u8`, `kind: u8`
- **active_games**: `id: u64` (PK), `playerCount`/`player_count: u32`, `startedAt`/`started_at: Timestamp`

### 1.6 What each screen does with this state
- **Scene routing (`keys.ts`):** no `game()` → Lobby. `winnerName === undefined` → Game. Otherwise → End.
  - The Lobby, Game and End scenes re-run this on every `onChange`, and switch only when `net.synced` is true.
- **LobbyScene views:** `!synced` → "loading". `lobby()` → "lobby". Otherwise → "join".
  - The join screen shows `activeGames().length` as "No games running" or "N game(s) running".
- **LobbyScene, in a lobby:**
  - Uses `members()` for slot order. Slot index sets the player colour, and the GameScene uses the same mapping.
  - Shows `isHost` (crown, and kick buttons only for the host).
  - Shows `online === false` as greyed out with "reconnecting…".
  - Shows the `ready` plate, and enables Start only when every member is ready and there are at least MIN_PLAYERS (1).
  - Chat lines with `sender` undefined render as `» text`. Others render as `username : text`, with `sentAt` as a tooltip.
- **GameScene:**
  - `syncFromServer` order: bombs, boxes, powerups, players, sidebar. Bombs come before boxes on purpose; see 4.3.
  - A bomb row that disappears while still active locally triggers the explosion visual immediately.
  - A powerup row that disappears while `net.game()` exists plays a "collect" effect.
  - The player list uses `health`, `maxBombs`, `bombPower`, `speed` and the members' `online`/`isHost`/`username`.
  - Local movement is client-authoritative and uses `movePlayerCircle` with the box set.
- **EndScene:** shows `winnerName === "" ? "Draw!" : winnerName ? "X wins!" : "Game over"`.

---

## 2. Data model

All tables are private; clients only see views. Auto-increment ids are u64 and not necessarily sequential, so never use them for ordering.

### 2.1 Tables
| table | columns | keys/indexes | notes |
|---|---|---|---|
| `player` | `id: Identity`, `username: string` | PK id | Never deleted. Username is updated on create/join. |
| `lobby` | `code: string`, `host: Identity` | PK code | `code` is 4 uppercase A–Z letters. |
| `lobby_player` | `id: Identity`, `lobby_id: string`, `ready: bool`, `joined_at: Timestamp` | PK id; btree index lobby_id | One lobby per identity. |
| `lobby_chat` | `id: u64 autoinc`, `lobby_id: string`, `seq: u64`, `sender: Option<Identity>`, `username: string`, `text: string`, `sent_at: Timestamp` | PK id; btree lobby_id | At most 50 kept per lobby. `seq` gives the order within the lobby. |
| `game` | `id: u64 autoinc`, `lobby_id: string`, `started_at: Timestamp`, `winner_name: Option<string>` (default None) | PK id; **UNIQUE lobby_id** | At most one game per lobby. A finished game (winner set) stays until it is cleared. |
| `game_player` | `id: Identity`, `game_id: u64`, `x: f32`, `y: f32`, `speed: f32` (default 180), `bomb_power: u8` (default 2), `max_bombs: u8` (default 1), `health: u8` (default 3), `hit_at: Option<Timestamp>` (default None) | PK id; btree game_id | One game per identity. |
| `game_box` | `id: u64 autoinc`, `game_id: u64`, `col: u8`, `row: u8` | PK id; btree game_id | |
| `game_bomb` | `scheduled_id: u64 autoinc`, `scheduled_at: ScheduleAt` (= explodeAt), `game_id: u64`, `owner: Identity`, `power: u8`, `placed_at`, `explode_at: Timestamp`, `x`, `y`, `dir_x`, `dir_y`, `speed: f64`, `kicked_at: Timestamp` | PK scheduled_id; btree game_id | **Scheduled table:** `explodeBomb` runs at `scheduled_at`, then the row is deleted in that same transaction. Deleting the row cancels the timer. |
| `game_powerup` | `id: u64 autoinc`, `game_id: u64`, `col: u8`, `row: u8`, `kind: u8` | PK id; btree game_id | |
| `active_connection` | `connection_id: ConnectionId`, `identity: Identity` | PK connection_id; btree identity | "Online" means at least one row exists. One identity can have several connections. |
| `disconnect_timer` | `scheduled_id: u64 autoinc`, `scheduled_at: ScheduleAt`, `identity: Identity` | PK; btree identity | **Scheduled table:** `expireDisconnect` runs at the scheduled time. |

### 2.2 Views
All views are public. The `my_*` views are **per-user**: they are evaluated with the subscriber's identity as `sender`. `active_games` is **anonymous** (the same for everyone).

- **`my_lobby`** (0 or 1 rows)
  - `lp = lobby_player[sender]`; if missing → `[]`.
  - `lobby = lobby[lp.lobby_id]`; if missing → `[]`.
  - Row: `{code, host}`.
- **`my_lobby_members`**
  - Same lookups as `my_lobby` (both must exist).
  - One row for every `lobby_player` with `lobby_id == lobby.code`:
    - `id`
    - `username = player[id]?.username ?? ""`
    - `ready`
    - `isHost = lobby.host == id`
    - `online = (at least one active_connection with identity == id)`
    - `joinedAt`
- **`my_lobby_chat`**
  - `lp = lobby_player[sender]`, else `[]`.
  - All `lobby_chat` rows with `lobby_id == lp.lobby_id`.
  - Row: `{id, seq, sender, username, text, sentAt}`. This view does not check that the lobby row exists.
- **`my_game`** (0 or 1 rows)
  - `gp = game_player[sender]`, else `[]`.
  - `g = game[gp.game_id]`, else `[]`.
  - Row: `{id, startedAt, winnerName}`. Finished games are included; that is how clients reach the End screen.
- **`my_game_players`**
  - `me = game_player[sender]`, else `[]`.
  - All `game_player` rows with `game_id == me.game_id`, including me and players with health 0.
  - Row: `{id, x, y, speed, bombPower, maxBombs, health, hitAt}`.
- **`my_game_boxes`**: rows of `game_box` for `me.game_id`, as `{id, col, row}`.
- **`my_game_bombs`**: rows of `game_bomb` for `me.game_id`, as `{id: scheduled_id, owner, power, placedAt, explodeAt, x, y, dirX, dirY, speed, kickedAt}`.
- **`my_game_powerups`**: rows of `game_powerup` for `me.game_id`, as `{id, col, row, kind}`.
- **`active_games`** (anonymous)
  - Every `game` with `winner_name` None.
  - Row: `{id, playerCount: count(game_player where game_id = g.id) (includes eliminated players), startedAt}`.

Per-user views change membership when the caller's own rows change:
- When your `lobby_player` row is inserted, all of `my_lobby`, `my_lobby_members` and `my_lobby_chat` appear as inserts. When it is deleted, they all disappear.
- The same applies to your `game_player` row and the five `my_game*` views.
- Changes to other rows (for example another member's `active_connection`) appear as row updates in the views of everyone who can see them.

---

## 3. Reducers

Shared rules for every reducer:
- **Caller:** `sender` is the identity of the calling connection, and must never come from the arguments.
- **Atomicity:** a thrown `SenderError(msg)` rolls back the whole transaction, and the caller's promise rejects with `Error(msg)`.
- **Order:** all reducers, scheduled ones included, are serialized.
- **`now`:** `ctx.timestamp`, one value for the whole transaction.
- **Silent returns:** a reducer that returns early commits with no writes, so nothing is broadcast and the caller's promise resolves.

`canAct(p, now) = p.health > 0 && (p.hitAt is None || now - p.hitAt >= 1_000_000µs)`

### 3.1 Lobby reducers
**`create_lobby(username: string)`**
1. `username = validateUsername(username)`: trim, then require a JS-length of 1 to 20, else `"Username must be 1-20 characters"`.
2. If the sender has a `lobby_player` row → `"You are already in a lobby"`.
3. Generate a code: 4 random letters from `"ABCDEFGHIJKLMNOPQRSTUVWXYZ"`, retrying while the code exists.
4. `upsertPlayer`: insert `player{id: sender, username}`, or update the username.
5. Insert `lobby{code, host: sender}`.
6. Insert `lobby_player{id: sender, lobby_id: code, ready: false, joined_at: now}`.
7. `postSystem(code, \`${username} created the lobby\`)`.

**`join_lobby(username: string, code: string)`** — checks run in this order:
1. `validateUsername` → `"Username must be 1-20 characters"`.
2. Already in a lobby → `"You are already in a lobby"`.
3. `code = code.trim().toUpperCase()`. No lobby → `"Lobby not found"`.
4. `runningGame(code)` (a game exists for the lobby **and** its winner is None) → `"This lobby is in a game right now"`. Joining while a *finished* game exists is allowed.
5. Member count ≥ 4 → `` `Lobby is full (max 4 players)` ``, built from config.max_players.

Writes, in order:
1. `upsertPlayer`.
2. `resetReady(code)`: every member with `ready` true is set to false.
3. Insert `lobby_player{ready: false, joined_at: now}`.
4. `postSystem(code, \`${username} joined\`)`.

**`toggle_ready()`**
- No `lobby_player` → `"You are not in a lobby"`.
- `runningGame(lobby_id)` → `"The game has already started"`.
- Otherwise flip `ready`.

**`leave_lobby()`**
- `removeFromLobby(sender, "left")`. If it returns false → `"You are not in a lobby"`.

**`kick_player(target: Identity)`**
- Not in a lobby → `"You are not in a lobby"`.
- `lobby.host != sender` → `"Only the host can kick players"`.
- `target == sender` → `"You can't kick yourself; leave the lobby instead"`.
- Target not in the caller's lobby → `"That player is not in your lobby"`.
- Otherwise `removeFromLobby(target, "was kicked")`.

**`expire_disconnect(timer)`** — scheduled only, never callable by clients.
- The original rejects any non-scheduler caller with `"This reducer is called by the scheduler only"`.
- If `isOnline(timer.identity)` → return.
- Otherwise `removeFromLobby(timer.identity, "disconnected")`.
- The timer row is deleted as part of the run.

### 3.2 Lobby and chat helpers
- **`isOnline(id)`**: at least one `active_connection` row for `id`.
- **`upsertPlayer(username)`**: insert, or update the `username` of `player[sender]`.
- **`resetReady(code)`**: set `ready = false` on every member of that lobby who is ready.
- **`removeFromLobby(id, reason ∈ {"left","was kicked","disconnected"}) → bool`**
  1. No `lobby_player[id]` → return false.
  2. `removeFromGame(id)` (3.4).
  3. Delete `lobby_player[id]`.
  4. `lobby = lobby[lp.lobby_id]`; if missing → return true.
  5. `remaining` = the other members. If there are none: delete the lobby, `clearChat(code)`, return true. No system message is posted.
  6. `postSystem(code, \`${nameOf(id)} ${reason}\`)`.
  7. If `lobby.host == id`, hand off the host role:
     - `nextHost` = the member of `remaining` with the smallest `joined_at`. On a tie the first in iteration order wins, because the reduce replaces only when strictly smaller.
     - Update `lobby.host`.
     - `postSystem(code, \`${nameOf(nextHost)} is now the host\`)`.
  8. `resetReady(code)`.
  9. Return true.
- **`nameOf(id)`**: `player[id]?.username || "Someone"`. An empty name also falls back to "Someone".
- **`postChat(lobbyId, sender: Option<Identity>, username, text)`**
  1. `lines` = all chat lines in the lobby, sorted by `seq` ascending.
  2. `seq = lines.length ? lines[last].seq + 1 : 0`.
  3. Insert `{lobby_id, seq, sender, username, text, sent_at: now}`.
  4. Then delete the oldest `lines.length - 49` lines, if that number is positive, so at most 50 remain.
- **`postSystem(lobbyId, text)`**: `postChat(lobbyId, None, "", text)`.
- **`clearChat(lobbyId)`**: delete every line in the lobby.

**`send_chat(text: string)`**
1. Not in a lobby → `"You are not in a lobby"`.
2. Clean the text in three steps: replace `[\u0000-\u001f\u007f]` with a space, then collapse `\s+` to a single space, then `trim()`.
3. Empty text → `"Message is empty"`.
4. JS-length > 200 → `"Message is too long (max 200 characters)"`.
5. Cooldown: if any line in the lobby has `sender == caller` and `now - sent_at < 400_000µs` → `"Slow down a little"`.
6. `postChat(lobby_id, sender, nameOf(sender), text)`.

### 3.3 Game reducers
**`start_game()`** — checks in order:
1. Not in a lobby → `"You are not in a lobby"`.
2. Lobby missing or `host != sender` → `"Only the host can start the game"`.
3. `runningGame` → `"The game has already started"`.
4. `players` = lobby members sorted by `joined_at` ascending. Fewer than 1 → `"Need at least 1 players to start"`. The literal comes from the template `` `Need at least ${min_players} players to start` ``.
5. Anyone not ready → `"Everyone must be ready to start"`.

Writes:
1. If a game row exists for the lobby (necessarily a finished one): `endGame(it)`.
2. Insert `game{lobby_id, started_at: now, winner_name: None}`.
3. For every `(row, col)` in row-major order (row 0..12, col 0..14) where `MAP[row][col] == 2`, insert a `game_box`. That is 109 boxes.
4. For the player at index `i`, with `[col,row] = SPAWNS[i % 4]` and `{x,y} = tileCenter(col,row)`, insert `game_player{x, y, speed: 180, bomb_power: 2, max_bombs: 1, health: 3, hit_at: None}`.
5. `checkWin(game.id)`. With one player that player wins immediately ("Starting alone wins straight away (for now)").

**`end_game_early()`** (unused by the client)
- No `game_player` → `"You are not in a game"`.
- Game, lobby or host mismatch → `"Only the host can end the game"`.
- Otherwise `endGame(gp.game_id)`.

**`leave_game()`**
- No `game_player` → `"You are not in a game"`.
- `removeFromGame(sender)`.
- Then, if the caller's `lobby_player.ready` is true, set it to false.

**`move_player(x: f32, y: f32)`**
1. No `game_player` → `"You are not in a game"`.
2. `!canAct(gp, now)` → silent return with no write.
3. Clamp: `x = min(max(x, 0), 720)`, `y = min(max(y, 0), 624)`. The values are f32; the SDK rounds them to f32 on the wire.
4. `col = floor(x/48)`, `row = floor(y/48)`.
5. For every powerup in the game at `(col,row)`: delete it, then `next = applyPowerUp(next, kind)`.
6. Update `game_player`. **No collision or speed validation is done**: the client is authoritative for position.

**`place_bomb()`**
1. No `game_player` → `"You are not in a game"`.
2. `!canAct` → silent return.
3. Count this game's bombs with `owner == sender`. If the count is ≥ `gp.max_bombs` → `"No bombs left"`.
4. Set `explode = now + 3000*1000µs`.
5. Insert `game_bomb{scheduled_at: explode, game_id, owner: sender, power: gp.bomb_power, placed_at: now, explode_at: explode, x: gp.x, y: gp.y (f32 values widened to f64), dir_x: 0, dir_y: 0, speed: 0, kicked_at: now}`.

A bomb is not snapped to the tile, there is no check against an existing bomb on the tile, and players never collide with bombs.

**`kick_bomb(bombId: u64, power: f64, aimAngle: f64, dirX: f64, dirY: f64)`** — steps in order:
1. Any argument non-finite → `"Invalid kick"`. This is checked before the player lookup.
2. No `game_player` → `"You are not in a game"`.
3. `!canAct` → silent return.
4. Bomb missing or in another game → `"Bomb not found"`.
5. `now >= explode_at` → silent return.
6. `pos = bombPosition(bomb, now - kicked_at, gameSolid(game))`.
7. `dx = pos.x - gp.x`, `dy = pos.y - gp.y`. If `hypot(dx,dy) > 48` (16+12+20) → `"Too far from the bomb"`.
8. `face = (cos aimAngle, sin aimAngle)`. If `!isInKickCone(dx,dy,face)` → `"Bomb is outside your kick angle"`.
9. `dir = unit(dirX,dirY)`, which is `(dirX/len, dirY/len)`, or `face` when `len < 0.001`.
10. Update the bomb row (keeping `scheduled_at` and `explode_at`): `x=pos.x, y=pos.y, dir_x, dir_y, speed = min(max(power,0), 600), kicked_at = now`.

**`explode_bomb(bomb)`** — scheduled only. The original rejects clients with `"Bombs explode on their own"`. See section 4.3 for the full algorithm.

### 3.4 Game helpers
- **`runningGame(lobbyId)`**: the game with that `lobby_id`, but only if `winner_name` is None; otherwise null.
- **`gameSolid(gameId)`**: a solid check over walls plus the set `{"col,row"}` of that game's boxes.
- **`unreadyLobby(lobbyId)`**: same as `resetReady`.
- **`checkWin(gameId)`**
  1. Game missing → return.
  2. `players` = the game's players. If there are none → `endGame(gameId)` and return.
  3. `survivors` = players with `health > 0`.
  4. If `winner_name` is already set, or there is more than one survivor → return.
  5. `winner_name` = the survivor's username, or `"Player"` if the player row is missing. With zero survivors it is `""`, which means a draw.
  6. Update the game and run `unreadyLobby(game.lobby_id)`.
- **`endGame(gameId)`**
  1. Game missing → return.
  2. Delete all of the game's players, boxes, bombs (this cancels their timers) and powerups, then the game itself.
  3. If `winner_name` was None, run `unreadyLobby`.
- **`removeFromGame(id)`**: if `game_player[id]` exists, delete it and run `checkWin(gp.game_id)`.
  - Leaving with dead players behind can produce a draw (`""`).
  - The last player leaving a game deletes it.

---

## 4. Scheduled work and lifecycle

### 4.1 Connect and disconnect
- **On connect:**
  1. Delete every `disconnect_timer` row for `sender`. This cancels the pending expiry.
  2. If a connection id exists, insert `active_connection{connection_id, identity: sender}`.
  3. As a side effect, `online` flips to true in lobby-mates' `my_lobby_members`.
- **On disconnect:**
  1. Delete that connection's `active_connection` row.
  2. If the identity still has another connection → done.
  3. Otherwise, if the identity has a `lobby_player` row and no `disconnect_timer` exists yet, insert `disconnect_timer{scheduled_at: now + 30_000_000µs, identity}`.
- **Effects of disconnecting:**
  - Lobby-mates see `online = false` ("reconnecting…").
  - The player **stays in the game** during the 30-second grace period and can still be hit.
  - When the timer fires, `expireDisconnect` runs as described in 3.1.

### 4.2 Scheduler semantics to reproduce
- **Time triggers:** a scheduled row fires at or after `scheduled_at`.
- **Cancellation:** deleting the row cancels it; this is used by `endGame` and the connect hook.
- **Kicks:** updating a bomb row on kick keeps the same `scheduled_at`.
- **Cleanup:** the row is deleted in the same transaction as the reducer run, even when the reducer returns early.
- **Serialization:** scheduled runs are serialized with client reducers.
- **Recommended approach:** have the scheduler query due rows (`WHERE scheduled_at <= now`) under the global write lock, so that deletion naturally means cancellation. On server start, process overdue rows.

### 4.3 explode_bomb (exact)
1. If the game is missing or `winner_name` is set → return. The bomb row is still deleted.
2. `at = bomb.explode_at` in micros. **Use explode_at, not now.** The scheduler may fire late.
3. Compute the solid set and position:
   - `solid = gameSolid(game)`, using the boxes as they are before this blast.
   - `pos = bombPosition(bomb, at - kicked_at, solid)`.
4. Compute the blast:
   - `boxes` = a map from `"col,row"` to box id.
   - `hit = blast(toTile(pos.x), toTile(pos.y), bomb.power, hasBox)`.
   - `blastCells` = the set of `hit.cells`.
5. Apply damage, with `now = ctx.timestamp`. For each player in the game:
   - Skip if `health == 0`.
   - Skip if `hit_at` is set and `now - hit_at < 1_000_000 + 3_000_000` (knockdown plus invincibility, 4 s).
   - Skip if the tile `(floor(x/48), floor(y/48))` of the player's stored f32 position is not in `blastCells`.
   - Otherwise update `health -= 1` and `hit_at = now`. Note this is `now`, not `at`.
   - If health reaches 0, mark `eliminated`.
6. If `eliminated` → `checkWin(game)`.
7. If `hit.boxes` is empty → return.
8. **Restart rolling bombs.** For every other bomb in the game with `speed > 0`:
   - `since = at - other.kicked_at`; skip if `since <= 0`.
   - `p = bombPosition(other, since, solid)`, using the **old** solid set, before the boxes are removed.
   - Update the bomb to `x=p.x, y=p.y, dir_x=p.dirX, dir_y=p.dirY, speed=p.speed, kicked_at = bomb.explode_at`.
   - Note that `kicked_at` may then lie in the past.
9. **Break boxes and drop powerups.** For each `[col,row]` in `hit.boxes`, in blast order (up, down, left, right):
   - Delete the box.
   - With probability `random() < 0.35`, insert `game_powerup{col, row, kind: pickPowerUp(random())}`. This draws a second random number.
   - The server RNG does not have to match anything client-side, because powerups are sent as rows.

There is no chain reaction: blasts do not detonate other bombs. Bombs do not block blasts.

**Why this must happen in one transaction.** The bomb-row delete, the box deletes, the powerup inserts and the player updates must reach clients **in one transaction or batch**. The GameScene syncs bombs before boxes and draws a vanished bomb's blast against its *current* (old) box set. If box deletes arrive first, the client fire passes through the broken box.

### 4.4 Determinism contract
- Clients replay every bomb locally with `bombPosition(row, clamp(serverNow, ≤explodeAt) - kickedAt, walls+their current boxes)` and draw the blast at `explodeAt`.
- The server must produce **identical** `x, y, dirX, dirY, speed` for the restart, and an identical blast origin tile.
- That requires:
  - the same IEEE-754 double arithmetic in the same order (5.2);
  - integer microsecond timestamps;
  - restarting from `explode_at`.
- `kickBomb` and the restart write state the clients then trust, so small server-side divergence corrects itself on the next row update. A divergence in the explosion tile, however, is a visible desync: damage or boxes differ from the drawn fire.

---

## 5. Shared game logic used by the server

### 5.1 Constants (shared/map.ts)
- **Map size:** `TILE=48`, `COLS=15`, `ROWS=13`, `MAP_W=720`, `MAP_H=624`. The server's `WORLD_W`/`WORLD_H` are the same values.
- **Tile kinds:** `Tile = {Ground:0, Wall:1, Box:2}`.
- **`MAP`** (rows 0..12):
```
[0,0,2,2,2,0,2,1,2,0,2,2,2,0,0]
[0,1,2,1,2,1,2,2,2,1,2,1,2,1,0]
[2,2,2,2,0,2,2,0,2,2,0,2,2,2,2]
[1,1,2,1,2,1,0,1,0,1,2,1,2,1,1]
[2,2,0,2,2,2,1,2,2,0,2,2,0,2,2]
[0,1,2,1,2,2,2,0,1,2,2,1,2,1,0]
[2,2,2,0,2,1,2,2,2,1,2,0,2,2,2]
[0,1,2,1,2,2,1,0,2,2,2,1,2,1,0]
[2,2,0,2,2,0,2,2,1,2,2,2,0,2,2]
[1,1,2,1,2,1,0,1,0,1,2,1,2,1,1]
[2,2,2,2,0,2,2,0,2,2,0,2,2,2,2]
[0,1,2,1,2,1,2,2,2,1,2,1,2,1,0]
[0,0,2,2,2,0,2,1,2,0,2,2,2,0,0]
```
- **`SPAWNS`** (col,row): `[0,0]`, `[14,12]`, `[14,0]`, `[0,12]`.
- **`GAME`**:
  - Player: `playerRadius:16`, `maxHealth:3`, `knockdownMicros:1_000_000`, `invincibilityMicros:3_000_000`, `playerSpeed:180`, `speedStep:30`, `maxSpeed:330`.
  - Bombs: `bombRadius:12`, `bombPower:2`, `maxBombPower:8`, `maxBombs:1`, `maxBombsCap:6`, `fuseMs:3000`.
  - Kicks: `kickSpeeds:[160,260,360]` (client), `maxKickSpeed:600`, `bombFriction:120`, `kickReach:20`, `kickHalfAngle: 25*π/180`.
  - Drops: `powerupDropChance:0.35`.
- **`PowerUp`**: `BiggerRadius:1`, `RollerSkates:2`, `WaterBalloon:3`, `UltraBalloon:4`, `IceSkates:5`.
- **`STATS`**:
  - `bombPower`: {base 2, step 1, max 8}
  - `speed`: {base 180, step 30, max 330}
  - `maxBombs`: {base 1, step 1, max 6}
- **`POWERUPS`**, as kind → (stat, effect, weight):
  - 1 → (bombPower, add, 4)
  - 2 → (speed, add, 4)
  - 3 → (maxBombs, add, 4)
  - 4 → (bombPower, max, 1)
  - 5 → (speed, max, 1)
- **Server config:** `min_players 1`, `max_players 4`, `disconnect_grace 30 s`, `chat_max_length 200`, `chat_history 50`, `chat_cooldown 400 ms`.

### 5.2 Functions (port exactly; all doubles)
- **`toTile(px) = floor(px/48)`**, `tileCenter(c,r) = (c*48+24, r*48+24)`, `boxKey(c,r) = "c,r"`.
- **`isWall(c,r)`**: true if out of bounds (`c<0||r<0||c>=15||r>=13`) or `MAP[r][c]==1`. Off-map counts as wall.
- **`solidWith(boxes)(c,r) = isWall(c,r) || boxes.has(key)`**.
- **`applyPowerUp(stats, kind)`**:
  - Unknown kind → no change.
  - `"max"` → set the stat to its max.
  - `"add"` → `min(stat+step, max)`.
- **`pickPowerUp(roll∈[0,1))`**:
  1. `kinds = [1,2,3,4,5]` in key order; `total = 14`; `left = roll*14`.
  2. For each k: `left -= weight[k]`; if `left < 0` return k.
  3. Fall back to 5.
- **`isInKickCone(dx,dy,fx,fy)`**: `d = hypot(dx,dy)`; true if `d <= 12 || dx*fx + dy*fy >= d*cos(kickHalfAngle)`.
- **`hitsSolid(x,y,r,isSolid)`**:
  1. `c0 = floor((x-r)/48)`, `c1 = floor((x+r)/48)`, `r0 = floor((y-r)/48)`, `r1 = floor((y+r)/48)`.
  2. For `row = r0..r1`, then `col = c0..c1`: if solid, take the nearest point `nx = max(col*48, min(x,(col+1)*48))`, `ny = max(row*48, min(y,(row+1)*48))`.
  3. If `(x-nx)² + (y-ny)² < r²` → true. (Use `dx*dx+dy*dy`, not `**`.)
- **`bombPosition(m, elapsedMicros, isSolid)`**:
  1. If `m.speed <= 0 || elapsed <= 0` → return a copy of m.
  2. `r = 12`, `frictionPerStep = 120/120 = 1.0`.
  3. `STEP_MICROS = 1_000_000/120` (the double 8333.333…).
  4. `steps = floor(elapsed / STEP_MICROS)`. `elapsed` is an integer difference converted to double.
  5. Loop `i < steps` while `speed > 0`:
     - `stepPx = speed/120`
     - `nx = x + dirX*stepPx`; if `hitsSolid(nx, y, r)` then `dirX = -dirX` else `x = nx`
     - `ny = y + dirY*stepPx`; if `hitsSolid(x, ny, r)` (using the *updated* x) then `dirY = -dirY` else `y = ny`
     - `speed = max(0, speed - frictionPerStep)`
  6. Return `{x, y, dirX, dirY, speed}`.
- **`blast(col,row,power,hasBox)`**:
  1. `cells = [[col,row]]`, `boxes = []`.
  2. For each direction in order `(0,-1)`, `(0,1)`, `(-1,0)`, `(1,0)`, step 1..power:
     - Out of bounds → stop this direction.
     - `MAP[r][c]==1` → stop.
     - Push the cell.
     - If `hasBox` → push it to `boxes` and stop.
  3. The bomb's own tile is not checked for a wall or box.
- **`movePlayerCircle`** is client-only (prediction and local movement). **The server does not use it.** It also uses `circleFits = !hitsSolid`.

### 5.3 Porting notes
- **`bombPosition`, `hitsSolid` and `blast`** use only `+ - * /`, `floor`, `min`, `max` and comparisons. Python `float` is IEEE binary64 with the same rounding, so a line-by-line port matches V8 bit-for-bit, provided that:
  - the operation order is kept exactly (no algebraic "simplification");
  - `math.floor` is used, and its int result is fine;
  - `max(0.0, speed - 1.0)` keeps the value a float;
  - timestamps stay Python ints until the `elapsed / STEP_MICROS` division.
- **`hypot`, `cos` and `sin`** are used only in server-side validation (the reach check, the kick cone, kick-direction normalization). A last-ulp difference between V8 and libm is harmless, because the normalized dir is stored in the row and clients replay from the stored values.
- **f32 columns** (`game_player.x/y/speed`): SpacetimeDB rounds them to float32 when encoding the arguments. Python must do the same: `struct.unpack('f', struct.pack('f', v))[0]` on `move_player` input before clamping and storing. `place_bomb` copies that f32 value into f64 bomb x/y.
- **Alternative to porting:** run the TS `shared/physics.ts` in a Node or QuickJS sidecar. This is not recommended; the port is about 80 lines. Validate it with a golden-vector test: run TS `bombPosition` over random states and elapsed times, and compare exactly.

---

## 6. Sync semantics the client relies on

1. **Identity and token.**
   - Connecting without a token creates a new identity, and the server returns `(identity, token)`.
   - Connecting with a token restores the same identity.
   - The client stores the token in `sessionStorage`, so each tab is its own player and a refresh keeps the identity.
   - A duplicated tab copies sessionStorage, so it shares the identity with a second connection. The server must support several connections per identity.
   - SpacetimeDB tokens survive server restarts.
2. **Initial snapshot.**
   - After connecting, the server sends every row of all nine views for that identity. The SDK fires `onInsert` for each.
   - Then comes a single "applied" signal, and `synced = true`.
   - Until then, an empty view means "not loaded", not "not in a lobby".
3. **Deltas.**
   - Per transaction, each client receives, for each view, the rows deleted, inserted and updated relative to the rows it currently sees.
   - An **update** is a delete plus an insert with the same primary key in one transaction. It fires `onUpdate(old, new)`. `my_game_players` health detection needs the old row.
   - **All changes from one transaction arrive in one message and are applied atomically**, and `emit` is coalesced per microtask.
   - Clients with no visible change receive nothing.
4. **Unchanged rows are not sent.** If a reducer writes a row identical to the existing one (for example `move_player` with the same x,y), no update is sent. `RemoteMotion` depends on this: when a player stops, the client sends `x + REST_NUDGE (0.02)` precisely so the row *does* change. `REST_PX = 0.05` treats smaller moves as "stopped". The replacement must suppress no-op row updates per view, rather than broadcasting every write.
5. **Per-user view membership.** When the caller's own `lobby_player` or `game_player` row appears or disappears, whole views appear or disappear for that client. Joining delivers the full member list and chat; `start_game` delivers 109 boxes and the players. Derived fields must be recomputed and pushed to affected viewers:
   - `isHost` and `online` for every lobby-mate;
   - `playerCount` and finished-game removal in `active_games`, for all connected clients.
6. **Reducer results.**
   - The caller's own transaction update is applied **before** its call promise resolves. In the SDK, `ReducerResult` carries the transaction update and applies it, then resolves.
   - On `SenderError` the promise rejects with an `Error` whose `.message` is the exact string, and no rows change.
   - Silent returns resolve normally.
7. **Server timestamps** are wall-clock µs. Clients estimate the clock offset from `startedAt`, `placedAt`, `kickedAt` and `hitAt` as they arrive (1.1), and run bomb fuses and knockdowns against `serverNowMicros()`.
8. **Reconnect.**
   - The SDK reconnects automatically: backoff from 1 s, capped at 30 s, using the same token.
   - It replays the subscription and reconciles its cache (rows that vanished get deleted).
   - It fires `onAutomaticReconnect`, not `onConnect`. **`net.ts` does not register `onAutomaticReconnect`**, so after a reconnect `net.status` stays `"reconnecting"` and every `net.call` returns `"Not connected to the server"`. This looks like an existing client bug; see gap 3.
   - On the server, the reconnect runs the connect hook, which cancels the disconnect timer.
   - Calls made while disconnected are rejected locally by the SDK with "Not connected to SpacetimeDB". `net.call` short-circuits earlier anyway.

---

## 7. Hot paths and benchmark load

| reducer | frequency | reads | writes | fan-out |
|---|---|---|---|---|
| `move_player` | **Up to 20/s per moving player** (`controls.moveSendMs = 50`, independent of frame rate), plus one "rest" send when stopping, plus an immediate send before each kick. Nothing is sent while standing still. | game_player by PK; game_powerup by game_id (0 to about 40 rows) | 1 game_player update; occasionally powerup delete(s) | 1-row update in `my_game_players` to every player in that game (up to 4, including the sender). On pickup, also a `my_game_powerups` delete to all. `active_games` is unchanged. |
| `place_bomb` | key press; at most `max_bombs` (6) live per player | gp, bombs by game_id | 1 bomb insert, 1 schedule | `my_game_bombs` insert to up to 4 |
| `kick_bomb` | key press | gp, bomb, boxes by game_id | 1 bomb update | to up to 4. CPU: `bombPosition` runs up to 360 steps (3 s × 120). |
| `explode_bomb` | 1 per bomb, at fuse end | game, ≤109 boxes, ≤4 players, ≤24 bombs | bomb delete, player updates, rolling-bomb updates, box deletes (≤4), powerup inserts | to up to 4. On a win, also `my_game` and `active_games` (all clients) and lobby `ready` resets. CPU: one `bombPosition` per rolling bomb. |
| `start_game` | rare | members | 1 game, 109 boxes, N players; possibly an `endGame` of the previous game | about 113+ rows to each of up to 4 players, plus an `active_games` insert to **all** connected clients |
| `send_chat` | 1 per 400 ms max per player | ≤50 chat rows, scanned twice | insert, plus ≤1 delete | up to 4 |
| lobby reducers, connect/disconnect | rare | small | small | lobby-mates; `online` flips fan out to lobby-mates |

Steady state with 4 moving players in a game: about 80 transactions/s and 320 row-update pushes/s per game. That is the dominant benchmark load; bomb transactions are bursty and heavier.

`active_games` is anonymous, so every connected client receives every game insert, delete, finish and player-count change. Recompute it incrementally per game, not with a full scan per transaction.

---

## 8. Gaps and decisions for the backend planner

1. **Wire protocol and client shim.** Pick one:
   - re-implement SpacetimeDB's BSATN WebSocket protocol so the real SDK works unchanged (heavy); or
   - **recommended:** JSON over WS plus a replacement `net.ts` or mini-SDK. It would keep the `net` API above, expose `c.reducers.camelName(args)` returning a Promise, and provide `Identity` (`isEqual`/`toHexString`) and `Timestamp` (`microsSinceUnixEpoch: bigint`).

   With the shim, the transport must keep: u64 as bigint (send as strings), timestamps as bigint µs, options as `undefined`, insert/delete/update events per transaction, an initial snapshot plus an "applied" signal, and reducer results after the caller's transaction delta. Choose snake_case or camelCase on the wire.
2. **Benchmark fairness.** Should the shim keep coalescing per microtask and suppressing no-op updates? (Yes, for parity.)
3. **Reconnect behaviour.** Do we reproduce the `onAutomaticReconnect` bug (status stuck at "reconnecting"), or fix it in the shim? Also decide the backoff timing and whether a reconnect resends the full snapshot or a diff.
4. **Transaction model.**
   - SpacetimeDB serializes all reducers. The suggestion is a single writer (asyncio lock or queue) with one SQLite transaction per reducer, rollback on SenderError, and the delta computed after commit.
   - No reducer currently writes before throwing, but keep rollback anyway.
   - Decide WAL mode and `synchronous` settings (durability versus SpacetimeDB's).
5. **View maintenance strategy.** Either re-run per-user view queries for affected subscribers after each transaction and diff against a per-connection cache, or maintain the views incrementally from table deltas. This is the main performance trade-off to benchmark.
6. **Identity and token format.** Use 32 random bytes for an identity and an opaque token, persisted in SQLite so they survive restarts. Connection ids should be per-WS random u128.
7. **Server restart.** On startup:
   - clear `active_connection`, and decide whether to create disconnect timers for lobby players who are now offline;
   - fire overdue `game_bomb` and `disconnect_timer` rows.
8. **Scheduler precision.** Run explosions as close to `explode_at` as possible, using a timer per row or a polling loop. Correctness depends only on using `explode_at`, but late runs widen the window where clients have already drawn the blast.
9. **String semantics.** JS `.length` counts UTF-16 code units; Python `len` counts code points. Emoji count 2 in JS. This affects the 1–20 username limit and the 200-character chat limit. JS `trim()` and `\s` differ slightly from Python's `strip()`/`\s` (JS strips `﻿`; Python strips `\x1c-\x1f`). Decide whether to emulate this exactly (`len(s.encode('utf-16-le'))//2`).
10. **Floats.** Round to f32 on `move_player`. Decide whether to reject NaN/Inf there; the original does not, and `Math.max(NaN,0)` stays NaN.
11. **RNG.** Lobby codes and powerup drops use a server RNG; any good PRNG works. Retry on a lobby-code collision, as the original does.
12. **Auto-increment ids.** Never reuse ids (use SQLite `AUTOINCREMENT`), because clients key Maps by bomb and powerup id across games. Ordering must not depend on them.
13. **Unused or legacy items.** `endGameEarly` has no client caller. `MIN_PLAYERS_TO_START = 2` in `reducers/game/helpers.ts` is dead code; the real minimum is config `min_players = 1`. Ignore `index.old.ts` and the empty `reducers/player`.
14. **Trust model.** Positions are client-authoritative (clamp only), and there is no rate limit on `move_player`. Keep it that way for parity, and record it in the benchmark notes.
15. **`active_games` exposure.** Should anonymous clients that are not in a lobby still get it? Yes — every connection subscribes to it.

### Critical files for implementation
- `spacetimedb/src/reducers/game/index.ts`
- `spacetimedb/src/shared/physics.ts`
- `spacetimedb/src/reducers/lobby/helpers.ts`
- `src/net.ts`
- `spacetimedb/src/views/lobby.ts`

Also relevant:
- `spacetimedb/src/db/tables.ts`
- `spacetimedb/src/views/game.ts`
- `spacetimedb/src/shared/map.ts`
- `spacetimedb/src/index.ts`
- `spacetimedb/src/reducers/chat/{index,helpers}.ts`
- `spacetimedb/src/reducers/game/helpers.ts`
- `spacetimedb/src/reducers/lobby/index.ts`
- `src/scenes/GameScene.ts`
- `src/entities/RemoteMotion.ts`
- `src/module_bindings/` — wire names
