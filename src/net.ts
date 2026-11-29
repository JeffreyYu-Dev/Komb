// One SpacetimeDB connection shared by every scene.
//
// Connects to the database from .env (VITE_SPACETIMEDB_HOST /
// VITE_SPACETIMEDB_DB_NAME) by default. Override with URL params:
//   ?local                      -> ws://localhost:3000, poptag
//   ?host=ws://...&db=some-db   -> anything else
import type { Identity } from "spacetimedb";
import { DbConnection, tables } from "./module_bindings";
import { config } from "../spacetimedb/src/config";

export const MIN_PLAYERS = config.min_players;
export const MAX_PLAYERS = config.max_players;

const params = new URLSearchParams(location.search);
const LOCAL = params.has("local");
const HOST =
  params.get("host") ??
  (LOCAL
    ? "ws://localhost:3000"
    : (import.meta.env.VITE_SPACETIMEDB_HOST ??
      "https://maincloud.spacetimedb.com"));
const DB =
  params.get("db") ??
  (LOCAL ? "poptag" : (import.meta.env.VITE_SPACETIMEDB_DB_NAME ?? "poptag"));

// sessionStorage, not localStorage: each tab is its own player (handy for
// testing with several tabs), but a refresh keeps the same identity, so you
// land back in your lobby within the disconnect grace period.
const TOKEN_KEY = `${HOST}/${DB}/auth_token`;
const USERNAME_KEY = "poptag/username";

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
  .withUri(HOST)
  .withDatabaseName(DB)
  .withToken(sessionStorage.getItem(TOKEN_KEY) ?? undefined)
  .withAutomaticReconnect()
  .onConnect((_c, id, token) => {
    sessionStorage.setItem(TOKEN_KEY, token);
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
conn.db.myGamePlayers.onUpdate(emit);
conn.db.activeGames.onUpdate(emit);
conn.db.myGameBombs.onUpdate(emit);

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

  game() {
    return [...conn.db.myGame.iter()][0] ?? null;
  },

  gamePlayers() {
    return [...conn.db.myGamePlayers.iter()];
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

  /** Best guess of the server's current time, in microseconds since the epoch. */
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
    return localStorage.getItem(USERNAME_KEY) ?? "";
  },
  set savedUsername(name: string) {
    localStorage.setItem(USERNAME_KEY, name);
  },
};
