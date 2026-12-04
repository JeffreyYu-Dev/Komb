// What net.ts needs from a backend. Two implementations:
//   spacetime.ts  the SpacetimeDB SDK (DbConnection)
//   sql/          the FastAPI + SQLite server in sql_server/ (JSON over WebSocket)
// Both hand net.ts the same row objects (Identity, Timestamp, bigint ids,
// undefined for None), so scenes can't tell them apart.
import type { Identity } from "spacetimedb";
import type {
  ActiveGameInfo,
  ChatLine,
  GameBombState,
  GameBoxState,
  GamePlayerPos,
  GamePlayerState,
  GamePowerupState,
  LobbyMember,
  MyGameInfo,
  MyLobbyInfo,
} from "../module_bindings/types";
import type * as P from "../module_bindings/types/reducers";

/**
 * Row type of each subscribed view. gamePlayerPos is the live position of
 * every player in your game: on SpacetimeDB a subscription to the public
 * game_player_pos table filtered to your game, on the SQL server a view.
 */
export interface ViewRows {
  myLobby: MyLobbyInfo;
  myLobbyMembers: LobbyMember;
  myLobbyChat: ChatLine;
  myGame: MyGameInfo;
  myGamePlayers: GamePlayerState;
  gamePlayerPos: GamePlayerPos;
  myGameBoxes: GameBoxState;
  myGameBombs: GameBombState;
  myGamePowerups: GamePowerupState;
  activeGames: ActiveGameInfo;
}
export type ViewName = keyof ViewRows;

/** In the order a transaction's changes are applied. */
export const VIEW_NAMES: readonly ViewName[] = [
  "myLobby",
  "myLobbyMembers",
  "myLobbyChat",
  "myGame",
  "myGamePlayers",
  "gamePlayerPos",
  "myGameBoxes",
  "myGameBombs",
  "myGamePowerups",
  "activeGames",
];

/** The reducers scenes call, as `net.call((c) => c.reducers.x(...))`. */
export interface Reducers {
  createLobby(args: P.CreateLobbyParams): Promise<void>;
  joinLobby(args: P.JoinLobbyParams): Promise<void>;
  leaveLobby(args: P.LeaveLobbyParams): Promise<void>;
  toggleReady(args: P.ToggleReadyParams): Promise<void>;
  startGame(args: P.StartGameParams): Promise<void>;
  kickPlayer(args: P.KickPlayerParams): Promise<void>;
  sendChat(args: P.SendChatParams): Promise<void>;
  leaveGame(args: P.LeaveGameParams): Promise<void>;
  endGameEarly(args: P.EndGameEarlyParams): Promise<void>;
  movePlayer(args: P.MovePlayerParams): Promise<void>;
  placeBomb(args: P.PlaceBombParams): Promise<void>;
  kickBomb(args: P.KickBombParams): Promise<void>;
}

export type RowEvent = "insert" | "delete" | "update";

/** How a backend reports to net.ts. */
export interface BackendHooks {
  /** Connected (first time or after a reconnect). */
  connected(identity: Identity, token: string): void;
  /** Lost the connection; `retrying` says whether it will try again. */
  disconnected(retrying: boolean): void;
  /** The subscription's initial rows are in (again, after a reconnect). */
  applied(): void;
  /** One row changed. All rows of one transaction arrive in one go. */
  row<V extends ViewName>(view: V, event: RowEvent, row: ViewRows[V], old?: ViewRows[V]): void;
}

export interface Backend {
  readonly reducers: Reducers;
  rows<V extends ViewName>(view: V): Iterable<ViewRows[V]>;
}

export interface BackendOptions {
  host: string;
  db: string;
  token: string | undefined;
  hooks: BackendHooks;
}
