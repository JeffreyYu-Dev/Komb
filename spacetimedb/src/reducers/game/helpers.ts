import { type InferSchema, type ReducerCtx } from "spacetimedb/server";
import type { Identity } from "spacetimedb";
import spacetimedb from "@/db/tables";
import { MAP_W, MAP_H, boxKey } from "@/shared/map";
import { solidWith, type IsSolid } from "@/shared/physics";

// Not exported from the module entry: these are plain helpers, not reducers.

type Ctx = ReducerCtx<InferSchema<typeof spacetimedb>>;

// TODO: FIX TS
export const MIN_PLAYERS_TO_START = 2;

// The arena size in pixels (from the shared map).
export const WORLD_W = MAP_W;
export const WORLD_H = MAP_H;

/** Walls plus the boxes still standing in this game. */
export function gameSolid(ctx: Ctx, gameId: bigint): IsSolid {
  const boxes = new Set<string>();
  for (const b of ctx.db.gameBox.gameId.filter(gameId)) {
    boxes.add(boxKey(b.col, b.row));
  }
  return solidWith(boxes);
}

/** Microseconds since the Unix epoch, as a plain number (fine until 2255). */
export const micros = (ts: { microsSinceUnixEpoch: bigint }) =>
  Number(ts.microsSinceUnixEpoch);

// The game a lobby is playing right now. Finished games don't count, so a
// player still on the end screen doesn't hold up the lobby.
export function runningGame(ctx: Ctx, lobbyId: string) {
  const game = ctx.db.game.lobbyId.find(lobbyId);
  return game && game.winnerName === undefined ? game : null;
}

// Everyone in the lobby has to ready up again before the next game.
function unreadyLobby(ctx: Ctx, lobbyId: string) {
  for (const lp of [...ctx.db.lobbyPlayer.lobbyId.filter(lobbyId)]) {
    if (lp.ready) ctx.db.lobbyPlayer.id.update({ ...lp, ready: false });
  }
}

// The win condition: the last player left in the game wins. Run this
// whenever the number of players in a game may have changed. Saving the
// winner on the game row is what sends every client to the end screen.
// (There are no deaths yet, so "left in the game" means "hasn't left it".)
export function checkWin(ctx: Ctx, gameId: bigint) {
  const game = ctx.db.game.id.find(gameId);
  if (!game) return;

  const players = [...ctx.db.gamePlayer.gameId.filter(gameId)];
  if (players.length === 0) {
    endGame(ctx, gameId);
    return;
  }
  // Already won: players leaving the end screen must not change the winner.
  if (game.winnerName !== undefined || players.length > 1) return;

  const winnerName = ctx.db.player.id.find(players[0].id)?.username ?? "Player";
  ctx.db.game.id.update({ ...game, winnerName });
  unreadyLobby(ctx, game.lobbyId);
}

// Delete a game and everything in it. Its players go back to their lobby.
export function endGame(ctx: Ctx, gameId: bigint) {
  const game = ctx.db.game.id.find(gameId);
  if (!game) return;

  for (const gp of [...ctx.db.gamePlayer.gameId.filter(gameId)]) {
    ctx.db.gamePlayer.id.delete(gp.id);
  }
  for (const b of [...ctx.db.gameBox.gameId.filter(gameId)]) {
    ctx.db.gameBox.id.delete(b.id);
  }
  for (const b of [...ctx.db.gameBomb.gameId.filter(gameId)]) {
    ctx.db.gameBomb.scheduledId.delete(b.scheduledId);
  }
  for (const p of [...ctx.db.gamePowerup.gameId.filter(gameId)]) {
    ctx.db.gamePowerup.id.delete(p.id);
  }
  ctx.db.game.id.delete(gameId);

  // A won game already did this; players may have readied up again since.
  if (game.winnerName === undefined) unreadyLobby(ctx, game.lobbyId);
}

// Take a player out of the game they're in (if any). If that leaves one
// player, they win.
export function removeFromGame(ctx: Ctx, id: Identity) {
  const gp = ctx.db.gamePlayer.id.find(id);
  if (!gp) return;

  ctx.db.gamePlayer.id.delete(id);
  checkWin(ctx, gp.gameId);
}
