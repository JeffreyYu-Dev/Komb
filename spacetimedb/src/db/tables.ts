import { schema, table, t } from "spacetimedb/server";
import { GAME } from "@/shared/map";

// All tables are private. Clients read their own lobby through the views in
// src/views, so nobody can list other lobbies' codes or players.

const player = table(
  { name: "player" },
  {
    // player id
    id: t.identity().primaryKey(),
    username: t.string(),
  },
);

// ---------- Lobby: the group of players and who's ready ----------

const lobby = table(
  { name: "lobby" },
  {
    code: t.string().primaryKey(),
    host: t.identity(),
  },
);

const lobbyPlayer = table(
  { name: "lobby_player" },
  {
    // player from player table
    id: t.identity().primaryKey(),
    lobbyId: t.string().index("btree"),
    ready: t.bool(),
    // used to pick the next host in join order
    joinedAt: t.timestamp(),
  },
);

// Chat lines in a lobby. Only the newest config.chat_history are kept; the
// rest are deleted as new ones arrive, and all of them go with the lobby.
const lobbyChat = table(
  { name: "lobby_chat" },
  {
    id: t.u64().primaryKey().autoInc(),
    lobbyId: t.string().index("btree"),
    // Order within the lobby. Not the id (autoInc has gaps) and not sentAt
    // (one reducer can post several lines with the same timestamp).
    seq: t.u64(),
    // None for system lines ("X joined").
    sender: t.option(t.identity()),
    // Copied at send time, so old lines keep the name they were sent with.
    username: t.string(),
    text: t.string(),
    sentAt: t.timestamp(),
  },
);

// ---------- Game: a match being played by a lobby ----------

const game = table(
  { name: "game" },
  {
    id: t.u64().primaryKey().autoInc(),
    // the lobby playing this game; a lobby has at most one game at a time
    lobbyId: t.string().unique(),
    startedAt: t.timestamp(),
    // Set once someone has won (see checkWin). A finished game stays until
    // its players leave the end screen or the lobby starts a new game.
    winnerName: t.option(t.string()).default(undefined),
  },
);

const gamePlayer = table(
  { name: "game_player" },
  {
    // player from player table
    id: t.identity().primaryKey(),
    gameId: t.u64().index("btree"),
    x: t.f32(),
    y: t.f32(),
    // Stats raised by powerups (see STATS / POWERUPS in shared/map.ts)
    // (defaults let the module republish over existing game_player rows)
    speed: t.f32().default(180),
    bombPower: t.u8().default(2),
    maxBombs: t.u8().default(1),
    health: t.u8().default(GAME.maxHealth),
    hitAt: t.option(t.timestamp()).default(undefined),
    // Results-screen stats. kills: players this one knocked out.
    // hits: hearts this one took off other players.
    kills: t.u8().default(0),
    hits: t.u8().default(0),
  },
);

// Breakable boxes still standing. Filled from MAP when a game starts; the
// server removes them when a bomb's blast reaches them.
const gameBox = table(
  { name: "game_box" },
  {
    id: t.u64().primaryKey().autoInc(),
    gameId: t.u64().index("btree"),
    col: t.u8(),
    row: t.u8(),
  },
);

// Every bomb that has not exploded yet. A row is written when the bomb is
// placed and again each time it is kicked; clients replay its path with
// bombPosition() in shared/physics.ts and draw the blast themselves at
// explodeAt. The row is also the explosion timer: explodeBomb runs at
// scheduledAt (= explodeAt) to break boxes, and SpacetimeDB then deletes it.
export const gameBomb = table(
  { name: "game_bomb" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    scheduledAt: t.scheduleAt(),
    gameId: t.u64().index("btree"),
    owner: t.identity(),
    /** Blast reach in tiles. */
    power: t.u8(),
    placedAt: t.timestamp(),
    explodeAt: t.timestamp(),
    // Motion as of kickedAt: the last kick, placement (speed 0), or the last
    // blast that broke boxes. `speed` is the speed then; friction lowers it.
    x: t.f64(),
    y: t.f64(),
    dirX: t.f64(),
    dirY: t.f64(),
    speed: t.f64(),
    kickedAt: t.timestamp(),
  },
);

// Powerups dropped by broken boxes, waiting to be picked up.
const gamePowerup = table(
  { name: "game_powerup" },
  {
    id: t.u64().primaryKey().autoInc(),
    gameId: t.u64().index("btree"),
    col: t.u8(),
    row: t.u8(),
    /** PowerUp in shared/map.ts */
    kind: t.u8(),
  },
);

// ---------- Connections ----------

// One row per open client connection. An identity can have several
// (multiple tabs/devices), so "online" means "has at least one row here".
const activeConnection = table(
  { name: "active_connection" },
  {
    connectionId: t.connectionId().primaryKey(),
    identity: t.identity().index("btree"),
  },
);

// When a player's last connection closes, a row is scheduled here. If they
// haven't reconnected by the time it fires, they are removed from their lobby.
export const disconnectTimer = table(
  { name: "disconnect_timer" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    scheduledAt: t.scheduleAt(),
    identity: t.identity().index("btree"),
  },
);

const spacetimedb = schema({
  player,
  lobby,
  lobbyPlayer,
  lobbyChat,
  game,
  gamePlayer,
  gameBox,
  gameBomb,
  gamePowerup,
  activeConnection,
  disconnectTimer,
});

export default spacetimedb;
