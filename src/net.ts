// One connection shared by every scene, to whichever backend config.ts picks
// (`connection.backend`): SpacetimeDB, or the FastAPI + SQLite server in
// sql_server/. Scenes only use the `net` object below, so they don't know
// or care which one it is.
import type { Identity } from "spacetimedb";
import { Backend, connection, lobby } from "./config";
import { connectSpacetime } from "./backend/spacetime";
import { connectSql } from "./backend/sql/client";
import type {
  Backend as BackendConnection,
  BackendHooks,
  Reducers,
  ViewName,
  ViewRows,
} from "./backend/types";

export const MIN_PLAYERS = lobby.minPlayers;
export const MAX_PLAYERS = lobby.maxPlayers;

export type Status = "connecting" | "connected" | "reconnecting" | "offline";

let status: Status = "connecting";
let identity: Identity | null = null;
// True once the first subscription replay has arrived, so "no lobby rows"
// really means "not in a lobby" rather than "not loaded yet".
let synced = false;

const listeners = new Set<() => void>();
// Backends report one row change at a time, all in one go for a transaction
// (startGame inserts every box at once; a blast deletes a bomb and boxes
// together). Collapse them into a single notification, sent once the whole
// transaction has been applied, so listeners re-sync once and always see a
// consistent state rather than half of a transaction.
let pending = false;
function emit() {
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    for (const fn of listeners) fn();
  });
}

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

function observeRow<V extends ViewName>(view: V, event: string, row: ViewRows[V], old?: ViewRows[V]) {
  if (view === "myGame" && event === "insert") {
    observeServerTime((row as ViewRows["myGame"]).startedAt);
  } else if (view === "myGameBombs" && event === "insert") {
    observeServerTime((row as ViewRows["myGameBombs"]).placedAt);
  } else if (view === "myGameBombs" && event === "update") {
    observeServerTime((row as ViewRows["myGameBombs"]).kickedAt);
  } else if (view === "myGamePlayers" && event === "update" && old) {
    const p = row as ViewRows["myGamePlayers"];
    const prev = old as ViewRows["myGamePlayers"];
    if (p.health < prev.health && p.hitAt) observeServerTime(p.hitAt);
  }
}

// ---------- connection ----------

const hooks: BackendHooks = {
  connected(id, token) {
    sessionStorage.setItem(connection.tokenKey, token);
    identity = id;
    status = "connected";
    emit();
  },
  disconnected(retrying) {
    status = retrying ? "reconnecting" : "offline";
    emit();
  },
  applied() {
    synced = true;
    emit();
  },
  row(view, event, row, old) {
    observeRow(view, event, row, old);
    emit();
  },
};

function connect(): BackendConnection {
  const opts = {
    host: connection.host,
    db: connection.db,
    token: sessionStorage.getItem(connection.tokenKey) ?? undefined,
    hooks,
  };
  switch (connection.backend) {
    case Backend.SpacetimeDB:
      return connectSpacetime(opts);
    case Backend.Sql:
      return connectSql(opts);
  }
}

const backend = connect();

/** The first row of a view, or null. */
function first<V extends ViewName>(view: V): ViewRows[V] | null {
  for (const row of backend.rows(view)) return row;
  return null;
}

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
  /** Which server this is (see Backend in config.ts). */
  get backend() {
    return connection.backend;
  },

  isMe(id: Identity) {
    return !!identity && id.isEqual(identity);
  },

  lobby() {
    return first("myLobby");
  },

  /** Lobby members in join order. */
  members() {
    return [...backend.rows("myLobbyMembers")].sort((a, b) =>
      Number(a.joinedAt.microsSinceUnixEpoch - b.joinedAt.microsSinceUnixEpoch),
    );
  },

  /** Your lobby's chat, oldest first. */
  chat() {
    return [...backend.rows("myLobbyChat")].sort((a, b) =>
      a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0,
    );
  },

  game() {
    return first("myGame");
  },

  gamePlayers() {
    return [...backend.rows("myGamePlayers")];
  },

  boxes() {
    return [...backend.rows("myGameBoxes")];
  },

  bombs() {
    return [...backend.rows("myGameBombs")];
  },

  powerups() {
    return [...backend.rows("myGamePowerups")];
  },

  /** Best guess of the server's current time, in µs since the epoch. */
  serverNowMicros() {
    const offset = Number.isFinite(clockOffsetMicros) ? clockOffsetMicros : 0;
    return Date.now() * 1000 + offset;
  },

  activeGames() {
    return [...backend.rows("activeGames")];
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
  async call(fn: (c: { reducers: Reducers }) => Promise<void>): Promise<string | null> {
    if (status !== "connected") return "Not connected to the server";
    try {
      await fn(backend);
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
