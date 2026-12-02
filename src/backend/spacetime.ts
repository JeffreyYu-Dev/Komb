// SpacetimeDB backend: the generated DbConnection, subscribed to every view.
import { DbConnection, tables } from "../module_bindings";
import {
  VIEW_NAMES,
  type Backend,
  type BackendOptions,
  type Reducers,
  type ViewName,
  type ViewRows,
} from "./types";

export function connectSpacetime({ host, db, token, hooks }: BackendOptions): Backend {
  const conn = DbConnection.builder()
    .withUri(host)
    .withDatabaseName(db)
    .withToken(token)
    .withAutomaticReconnect()
    .onConnect((_c, id, tok) => hooks.connected(id, tok))
    // The SDK reports reconnects here, not through onConnect. Without this
    // the status stayed "reconnecting" after a network blip and every call failed.
    .onAutomaticReconnect((_c, id, tok) => hooks.connected(id, tok))
    .onDisconnect((_ctx, _error, nextAttempt) => hooks.disconnected(nextAttempt !== undefined))
    .onConnectError((_ctx, error, nextAttempt) => {
      console.error("Connection failed:", error);
      hooks.disconnected(nextAttempt !== undefined);
    })
    .build();

  // Registered once; the SDK replays it after reconnecting.
  conn
    .subscriptionBuilder()
    .onApplied(() => hooks.applied())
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

  // Every view has a primary key, so the SDK reports updates as onUpdate.
  for (const view of VIEW_NAMES) {
    const table = conn.db[view] as unknown as {
      onInsert(cb: (ctx: unknown, row: ViewRows[ViewName]) => void): void;
      onDelete(cb: (ctx: unknown, row: ViewRows[ViewName]) => void): void;
      onUpdate(cb: (ctx: unknown, old: ViewRows[ViewName], row: ViewRows[ViewName]) => void): void;
    };
    table.onInsert((_ctx, row) => hooks.row(view, "insert", row));
    table.onDelete((_ctx, row) => hooks.row(view, "delete", row));
    table.onUpdate((_ctx, old, row) => hooks.row(view, "update", row, old));
  }

  return {
    reducers: conn.reducers as unknown as Reducers,
    rows<V extends ViewName>(view: V) {
      return conn.db[view].iter() as Iterable<ViewRows[V]>;
    },
  };
}
