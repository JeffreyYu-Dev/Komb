import { type InferSchema, type ReducerCtx } from "spacetimedb/server";
import type { Identity } from "spacetimedb";
import spacetimedb from "@/db/tables";
import { config } from "@/config";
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

/** Microseconds since the Unix epoch, as a plain number (fine until year 2255). */
export const micros = (ts: { microsSinceUnixEpoch: bigint }) =>
  Number(ts.microsSinceUnixEpoch);

// End a game: everyone goes back to their lobby and has to ready up again.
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

  for (const lp of [...ctx.db.lobbyPlayer.lobbyId.filter(game.lobbyId)]) {
    if (lp.ready) ctx.db.lobbyPlayer.id.update({ ...lp, ready: false });
  }
}

// Take a player out of the game they're in (if any). Ends the game if too
// few players are left to keep playing.
export function removeFromGame(ctx: Ctx, id: Identity) {
  const gp = ctx.db.gamePlayer.id.find(id);
  if (!gp) return;

  ctx.db.gamePlayer.id.delete(id);

  const left = [...ctx.db.gamePlayer.gameId.filter(gp.gameId)].length;
  if (left < config.min_players) endGame(ctx, gp.gameId);
}
