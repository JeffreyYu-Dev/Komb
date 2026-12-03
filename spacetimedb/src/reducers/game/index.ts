import { t, SenderError, type InferSchema, type ReducerCtx } from "spacetimedb/server";
import { ScheduleAt, Timestamp } from "spacetimedb";
import spacetimedb, { gameBomb } from "@/db/tables";
import {
  WORLD_H,
  WORLD_W,
  checkWin,
  endGame,
  gameSolid,
  micros,
  removeFromGame,
  runningGame,
} from "./helpers";
import { config } from "@/config";
import {
  COLS,
  GAME,
  MAP,
  ROWS,
  SPAWNS,
  STATS,
  Tile,
  applyPowerUp,
  boxKey,
  pickPowerUp,
  tileCenter,
  toTile,
} from "@/shared/map";
import { blast, bombPosition, isInKickCone } from "@/shared/physics";

type Ctx = ReducerCtx<InferSchema<typeof spacetimedb>>;

// Not before the start countdown is over, not while knocked down or out.
function canAct(
  ctx: Ctx,
  player: { gameId: bigint; health: number; hitAt?: Timestamp },
  now: Timestamp,
) {
  const game = ctx.db.game.id.find(player.gameId);
  if (!game || micros(now) < micros(game.startedAt) + GAME.countdownMicros) return false;
  return player.health > 0 &&
    (!player.hitAt || micros(now) - micros(player.hitAt) >= GAME.knockdownMicros);
}

/** (x, y) scaled to length 1, or null if it is (nearly) zero. */
function unit(x: number, y: number) {
  const len = Math.hypot(x, y);
  return len < 0.001 ? null : { x: x / len, y: y / len };
}

// Host starts a game for their lobby. The lobby stays; its players are
// copied into game_player for the length of the game.
export const startGame = spacetimedb.reducer((ctx) => {
  const me = ctx.db.lobbyPlayer.id.find(ctx.sender);
  if (!me) {
    throw new SenderError("You are not in a lobby");
  }

  const lobby = ctx.db.lobby.code.find(me.lobbyId);
  if (!lobby || !lobby.host.equals(ctx.sender)) {
    throw new SenderError("Only the host can start the game");
  }
  if (runningGame(ctx, lobby.code)) {
    throw new SenderError("The game has already started");
  }

  const players = [...ctx.db.lobbyPlayer.lobbyId.filter(lobby.code)].sort(
    (a, b) =>
      Number(a.joinedAt.microsSinceUnixEpoch - b.joinedAt.microsSinceUnixEpoch),
  );
  if (players.length < config.min_players) {
    throw new SenderError(
      `Need at least ${config.min_players} players to start`,
    );
  }
  if (players.some((p) => !p.ready)) {
    throw new SenderError("Everyone must be ready to start");
  }

  // Clear the lobby's last game if it is finished but still around.
  const finished = ctx.db.game.lobbyId.find(lobby.code);
  if (finished) endGame(ctx, finished.id);

  const game = ctx.db.game.insert({
    id: 0n,
    lobbyId: lobby.code,
    startedAt: ctx.timestamp,
    winnerName: undefined,
    playerCount: players.length,
  });

  // Boxes from the shared map.
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      if (MAP[row][col] === Tile.Box) {
        ctx.db.gameBox.insert({ id: 0n, gameId: game.id, col, row });
      }
    }
  }

  // Each player starts in their own corner, in join order.
  players.forEach((p, i) => {
    const [col, row] = SPAWNS[i % SPAWNS.length];
    const { x, y } = tileCenter(col, row);
    ctx.db.gamePlayer.insert({
      id: p.id,
      gameId: game.id,
      x,
      y,
      speed: STATS.speed.base,
      bombPower: STATS.bombPower.base,
      maxBombs: STATS.maxBombs.base,
      health: GAME.maxHealth,
      hitAt: undefined,
      kills: 0,
      hits: 0,
    });
    ctx.db.gamePlayerPos.insert({ id: p.id, gameId: game.id, x, y });
  });

  // Starting alone wins straight away (for now).
  checkWin(ctx, game.id);
});

// Host ends the game early; everyone goes back to the lobby.
export const endGameEarly = spacetimedb.reducer((ctx) => {
  const gp = ctx.db.gamePlayer.id.find(ctx.sender);
  if (!gp) {
    throw new SenderError("You are not in a game");
  }

  const game = ctx.db.game.id.find(gp.gameId);
  const lobby = game && ctx.db.lobby.code.find(game.lobbyId);
  if (!lobby || !lobby.host.equals(ctx.sender)) {
    throw new SenderError("Only the host can end the game");
  }

  endGame(ctx, gp.gameId);
});

// Leave the match but stay in the lobby (the game's Exit button, and the end
// screen's Lobby button). If one player is left in the match, they win.
export const leaveGame = spacetimedb.reducer((ctx) => {
  if (!ctx.db.gamePlayer.id.find(ctx.sender)) {
    throw new SenderError("You are not in a game");
  }
  removeFromGame(ctx, ctx.sender);
  // Back in the lobby you start out not ready, as after any game.
  const lp = ctx.db.lobbyPlayer.id.find(ctx.sender);
  if (lp?.ready) ctx.db.lobbyPlayer.id.update({ ...lp, ready: false });
});

// Called by the client while it moves. Also picks up any powerup on the
// tile the player is now standing on.
//
// This is by far the most frequent reducer, so it only writes
// game_player_pos. game_player (which the per-player views read) is written
// only when a powerup is picked up.
export const movePlayer = spacetimedb.reducer(
  { x: t.f32(), y: t.f32() },
  (ctx, { x, y }) => {
    const gp = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!gp) {
      throw new SenderError("You are not in a game");
    }

    if (!canAct(ctx, gp, ctx.timestamp)) return;

    const pos = {
      id: gp.id,
      gameId: gp.gameId,
      x: Math.min(Math.max(x, 0), WORLD_W),
      y: Math.min(Math.max(y, 0), WORLD_H),
    };
    if (ctx.db.gamePlayerPos.id.find(gp.id)) {
      ctx.db.gamePlayerPos.id.update(pos);
    } else {
      ctx.db.gamePlayerPos.insert(pos);
    }

    const col = toTile(pos.x);
    const row = toTile(pos.y);
    let next = gp;
    for (const p of [...ctx.db.gamePowerup.gameId.filter(gp.gameId)]) {
      if (p.col !== col || p.row !== row) continue;
      ctx.db.gamePowerup.id.delete(p.id);
      next = applyPowerUp(next, p.kind);
    }
    if (next !== gp) ctx.db.gamePlayer.id.update(next);
  },
);

// Drop a bomb where the player stands. It sits still until someone kicks it.
export const placeBomb = spacetimedb.reducer((ctx) => {
  const gp = ctx.db.gamePlayer.id.find(ctx.sender);
  if (!gp) {
    throw new SenderError("You are not in a game");
  }

  if (!canAct(ctx, gp, ctx.timestamp)) return;

  let mine = 0;
  for (const b of ctx.db.gameBomb.gameId.filter(gp.gameId)) {
    if (b.owner.equals(ctx.sender)) mine++;
  }
  if (mine >= gp.maxBombs) {
    throw new SenderError("No bombs left");
  }
  const pos = ctx.db.gamePlayerPos.id.find(ctx.sender);
  if (!pos) return;

  const explodeMicros =
    ctx.timestamp.microsSinceUnixEpoch + BigInt(GAME.fuseMs) * 1000n;
  ctx.db.gameBomb.insert({
    scheduledId: 0n,
    scheduledAt: ScheduleAt.time(explodeMicros),
    gameId: gp.gameId,
    owner: ctx.sender,
    power: gp.bombPower,
    placedAt: ctx.timestamp,
    explodeAt: new Timestamp(explodeMicros),
    x: pos.x,
    y: pos.y,
    dirX: 0,
    dirY: 0,
    speed: 0,
    kickedAt: ctx.timestamp,
  });
});

// Kick a bomb.
//   aimAngle:   the way the player faces (towards their cursor). Only bombs
//               inside the kick cone around it can be kicked.
//   dirX/dirY:  the way the bomb goes (the client sends bomb -> cursor).
//               Any length; it is normalized here. Starting speed is
//               `power`; friction slows it from there.
// Works on rolling bombs too.
export const kickBomb = spacetimedb.reducer(
  {
    bombId: t.u64(),
    power: t.f64(),
    aimAngle: t.f64(),
    dirX: t.f64(),
    dirY: t.f64(),
  },
  (ctx, { bombId, power, aimAngle, dirX, dirY }) => {
    if (![power, aimAngle, dirX, dirY].every(Number.isFinite)) {
      throw new SenderError("Invalid kick");
    }
    const gp = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!gp) {
      throw new SenderError("You are not in a game");
    }
    if (!canAct(ctx, gp, ctx.timestamp)) return;

    const bomb = ctx.db.gameBomb.scheduledId.find(bombId);
    if (!bomb || bomb.gameId !== gp.gameId) {
      throw new SenderError("Bomb not found");
    }
    // About to explode: too late to kick.
    if (micros(ctx.timestamp) >= micros(bomb.explodeAt)) return;

    // Where the bomb is right now.
    const pos = bombPosition(
      bomb,
      micros(ctx.timestamp) - micros(bomb.kickedAt),
      gameSolid(ctx, gp.gameId),
    );

    const me = ctx.db.gamePlayerPos.id.find(ctx.sender);
    if (!me) return;
    const dx = pos.x - me.x;
    const dy = pos.y - me.y;
    const reach = GAME.playerRadius + GAME.bombRadius + GAME.kickReach;
    if (Math.hypot(dx, dy) > reach) {
      throw new SenderError("Too far from the bomb");
    }

    // The bomb has to be inside the cone the player faces.
    const face = { x: Math.cos(aimAngle), y: Math.sin(aimAngle) };
    if (!isInKickCone(dx, dy, face.x, face.y)) {
      throw new SenderError("Bomb is outside your kick angle");
    }

    // If the cursor was right on the bomb there is no direction: kick it the
    // way the player faces.
    const dir = unit(dirX, dirY) ?? face;

    ctx.db.gameBomb.scheduledId.update({
      ...bomb,
      x: pos.x,
      y: pos.y,
      dirX: dir.x,
      dirY: dir.y,
      speed: Math.min(Math.max(power, 0), GAME.maxKickSpeed),
      kickedAt: ctx.timestamp,
    });
  },
);

// Runs at a bomb's explodeAt (its row is the schedule). Clients draw the
// blast themselves; the server resolves damage, boxes and powerups.
// SpacetimeDB deletes the bomb row after this returns.
export const explodeBomb = spacetimedb.reducer(
  { onSchedule: gameBomb },
  { bomb: gameBomb.rowType },
  (ctx, { bomb }) => {
    if (!ctx.sender.equals(ctx.databaseIdentity)) {
      throw new SenderError("Bombs explode on their own");
    }
    const game = ctx.db.game.id.find(bomb.gameId);
    if (!game || game.winnerName !== undefined) return;

    // Use explodeAt rather than ctx.timestamp (the scheduler may run a few
    // ms late), so the server agrees with what clients computed.
    const at = micros(bomb.explodeAt);
    const solid = gameSolid(ctx, bomb.gameId);
    const pos = bombPosition(bomb, at - micros(bomb.kickedAt), solid);

    const boxes = new Map<string, bigint>();
    for (const b of ctx.db.gameBox.gameId.filter(bomb.gameId)) {
      boxes.set(boxKey(b.col, b.row), b.id);
    }
    const hit = blast(toTile(pos.x), toTile(pos.y), bomb.power, (c, r) =>
      boxes.has(boxKey(c, r)),
    );
    const blastCells = new Set(hit.cells.map(([col, row]) => boxKey(col, row)));
    const now = micros(ctx.timestamp);
    let eliminated = false;
    for (const player of [...ctx.db.gamePlayer.gameId.filter(bomb.gameId)]) {
      if (player.health === 0) continue;
      if (player.hitAt &&
          now - micros(player.hitAt) < GAME.knockdownMicros + GAME.invincibilityMicros) continue;
      const where = ctx.db.gamePlayerPos.id.find(player.id);
      if (!where || !blastCells.has(boxKey(toTile(where.x), toTile(where.y)))) continue;

      const health = player.health - 1;
      // Fresh row: an earlier victim's credit may have updated this player.
      const fresh = ctx.db.gamePlayer.id.find(player.id) ?? player;
      ctx.db.gamePlayer.id.update({ ...fresh, health, hitAt: ctx.timestamp });
      if (health === 0) eliminated = true;

      // Credit the bomb's owner (not for hurting themselves). Re-read the
      // row: the owner may have been updated earlier in this loop.
      if (player.id.equals(bomb.owner)) continue;
      const owner = ctx.db.gamePlayer.id.find(bomb.owner);
      if (!owner) continue;
      ctx.db.gamePlayer.id.update({
        ...owner,
        hits: Math.min(owner.hits + 1, 255),
        kills: health === 0 ? Math.min(owner.kills + 1, 255) : owner.kills,
      });
    }
    if (eliminated) checkWin(ctx, bomb.gameId);
    if (hit.boxes.length === 0) return;

    // Removing boxes changes how rolling bombs bounce from now on. Restart
    // their paths from where they are at `at` (computed with the old
    // boxes), so everyone's replay stays the same.
    for (const other of [...ctx.db.gameBomb.gameId.filter(bomb.gameId)]) {
      if (other.scheduledId === bomb.scheduledId || other.speed <= 0) continue;
      const since = at - micros(other.kickedAt);
      if (since <= 0) continue;
      const p = bombPosition(other, since, solid);
      ctx.db.gameBomb.scheduledId.update({
        ...other,
        x: p.x,
        y: p.y,
        dirX: p.dirX,
        dirY: p.dirY,
        speed: p.speed, // friction so far, or it would speed back up
        kickedAt: bomb.explodeAt,
      });
    }

    for (const [col, row] of hit.boxes) {
      ctx.db.gameBox.id.delete(boxes.get(boxKey(col, row))!);
      if (ctx.random() < GAME.powerupDropChance) {
        ctx.db.gamePowerup.insert({
          id: 0n,
          gameId: bomb.gameId,
          col,
          row,
          kind: pickPowerUp(ctx.random()),
        });
      }
    }
  },
);
