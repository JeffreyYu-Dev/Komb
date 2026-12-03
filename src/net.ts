// One SpacetimeDB connection shared by every scene.
// Which database it connects to is set in config.ts (`connection`).
import type { Identity } from "spacetimedb";
import { DbConnection, tables } from "./module_bindings";
import { connection, lobby } from "./config";

export const MIN_PLAYERS = lobby.minPlayers;
export const MAX_PLAYERS = lobby.maxPlayers;

export type Status = "connecting" | "connected" | "reconnecting" | "offline";

let status: Status = "connecting";
let identity: Identity | null = null;
// True once the first subscription replay has arrived, so "no lobby rows"
// really means "not in a lobby" rather than "not loaded yet".
let synced = false;

const listeners = new Set<() => void>();
function emit() {
  for (const fn of listeners) fn();
}

const conn = DbConnection.builder()
  .withUri(connection.host)
  .withDatabaseName(connection.db)
  .withToken(sessionStorage.getItem(connection.tokenKey) ?? undefined)
  .withAutomaticReconnect()
  .onConnect((_c, id, token) => {
    sessionStorage.setItem(connection.tokenKey, token);
    identity = id;
    status = "connected";
    emit();
  })
  .onDisconnect((_ctx, _error, nextAttempt) => {
    status = nextAttempt !== undefined ? "reconnecting" : "offline";
    emit();
  })
  .onConnectError((_ctx, error, nextAttempt) => {
    console.error("Connection failed:", error);
    status = nextAttempt !== undefined ? "reconnecting" : "offline";
    emit();
  })
  .build();

// Registered once; the SDK replays it after reconnecting.
conn
  .subscriptionBuilder()
  .onApplied(() => {
    synced = true;
    emit();
  })
  .onError((ctx) => console.error("Subscription error:", ctx.event))
  .subscribe([
    tables.myLobby,
    tables.myLobbyMembers,
    tables.myLobbyChat,
    tables.myGame,
    tables.myGamePlayers,
    tables.myGameBoxes,
    tables.myGameBombs,
    tables.myGamePowerups,
    tables.activeGames,
  ]);

for (const table of [
  conn.db.myLobby,
  conn.db.myLobbyMembers,
  conn.db.myLobbyChat,
  conn.db.myGame,
  conn.db.myGamePlayers,
  conn.db.myGameBoxes,
  conn.db.myGameBombs,
  conn.db.myGamePowerups,
  conn.db.activeGames,
]) {
  table.onInsert(emit);
  table.onDelete(emit);
}
conn.db.myLobbyMembers.onUpdate(emit);
conn.db.myGame.onUpdate(emit); // someone won
conn.db.activeGames.onUpdate(emit);
conn.db.myGameBombs.onUpdate(emit);

// ---------- player positions ----------

// Positions come from the public game_player_pos table, filtered to our
// game, rather than from a view: the server re-runs views when a table they
// read changes, and positions change ~20 times a second per player. This
// subscription follows the game we're in (from my_game).
let posSub: { gameId: bigint; handle: { unsubscribe(): void } } | null = null;
function followGamePositions() {
  const gameId = [...conn.db.myGame.iter()][0]?.id ?? null;
  if (posSub?.gameId === gameId) return;
  const old = posSub;
  posSub =
    gameId === null
      ? null
      : {
          gameId,
          handle: conn
            .subscriptionBuilder()
            .onError((ctx) => console.error("Position subscription error:", ctx.event))
            .subscribe([tables.gamePlayerPos.where((r) => r.gameId.eq(gameId))]),
        };
  // Subscribe to the new game before dropping the old one.
  try {
    old?.handle.unsubscribe();
  } catch {
    // already ended
  }
}
conn.db.myGame.onInsert(followGamePositions);
conn.db.myGame.onDelete(followGamePositions);
conn.db.gamePlayerPos.onInsert(emit);
conn.db.gamePlayerPos.onDelete(emit);
conn.db.gamePlayerPos.onUpdate(emit);

// ---------- server clock ----------

// Bomb timers use server timestamps, but this machine's clock may be off by
// seconds. Every server timestamp we receive happened before we received it,
// so (server time - local time) at arrival is a lower bound on the offset;
// keep the largest one seen. It ends up within about one network trip.
let clockOffsetMicros = -Infinity;
function observeServerTime(ts: { microsSinceUnixEpoch: bigint }) {
  const offset = Number(ts.microsSinceUnixEpoch) - Date.now() * 1000;
  if (offset > clockOffsetMicros) clockOffsetMicros = offset;
}
conn.db.myGame.onInsert((_ctx, g) => observeServerTime(g.startedAt));
conn.db.myGameBombs.onInsert((_ctx, b) => observeServerTime(b.placedAt));
conn.db.myGameBombs.onUpdate((_ctx, _old, b) => observeServerTime(b.kickedAt));

conn.db.myGamePlayers.onUpdate((_ctx, prev, player) => {
  if (player.health < prev.health && player.hitAt) observeServerTime(player.hitAt);
  emit();
});

// ---------- reading state ----------

export const net = {
  get status() {
    return status;
  },
  get synced() {
    return synced;
  },
  get identity() {
    return identity;
  },
  get conn() {
    return conn;
  },

  isMe(id: Identity) {
    return !!identity && id.isEqual(identity);
  },

  lobby() {
    return [...conn.db.myLobby.iter()][0] ?? null;
  },

  /** Lobby members in join order. */
  members() {
    return [...conn.db.myLobbyMembers.iter()].sort((a, b) =>
      Number(a.joinedAt.microsSinceUnixEpoch - b.joinedAt.microsSinceUnixEpoch),
    );
  },

  /** Your lobby's chat, oldest first. */
  chat() {
    return [...conn.db.myLobbyChat.iter()].sort((a, b) =>
      a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0,
    );
  },

  game() {
    return [...conn.db.myGame.iter()][0] ?? null;
  },

  /**
   * Players in your game with their positions. A player whose position
   * hasn't arrived yet (the first moment of a game) is left out.
   */
  gamePlayers() {
    const pos = new Map<string, { x: number; y: number }>();
    for (const p of conn.db.gamePlayerPos.iter()) pos.set(p.id.toHexString(), p);
    return [...conn.db.myGamePlayers.iter()].flatMap((row) => {
      const at = pos.get(row.id.toHexString());
      return at ? [{ ...row, x: at.x, y: at.y }] : [];
    });
  },

  boxes() {
    return [...conn.db.myGameBoxes.iter()];
  },

  bombs() {
    return [...conn.db.myGameBombs.iter()];
  },

  powerups() {
    return [...conn.db.myGamePowerups.iter()];
  },

  /** Best guess of the server's current time, in µs since the epoch. */
  serverNowMicros() {
    const offset = Number.isFinite(clockOffsetMicros) ? clockOffsetMicros : 0;
    return Date.now() * 1000 + offset;
  },

  activeGames() {
    return [...conn.db.activeGames.iter()];
  },

  isHost() {
    const lobby = this.lobby();
    return !!lobby && this.isMe(lobby.host);
  },

  /** Run `fn` on every state change. Returns an unsubscribe function. */
  onChange(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /**
   * Call a reducer. Resolves to null on success, or the error message
   * (e.g. "Lobby not found") if the server rejected it.
   */
  async call(fn: (c: DbConnection) => Promise<void>): Promise<string | null> {
    if (status !== "connected") return "Not connected to the server";
    try {
      await fn(conn);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  },

  get savedUsername() {
    return localStorage.getItem(connection.usernameKey) ?? "";
  },
  set savedUsername(name: string) {
    localStorage.setItem(connection.usernameKey, name);
  },
};
