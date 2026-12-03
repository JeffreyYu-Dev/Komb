import { t } from "spacetimedb/server";
import spacetimedb from "@/db/tables";

const MyGameInfo = t.row("MyGameInfo", {
  id: t.u64().primaryKey(),
  startedAt: t.timestamp(),
  // Set once someone has won: time to show the end screen.
  winnerName: t.option(t.string()),
});

// Positions are not here: clients subscribe to game_player_pos for those,
// so this view only changes when someone's stats or health do.
const GamePlayerState = t.row("GamePlayerState", {
  id: t.identity().primaryKey(),
  speed: t.f32(),
  bombPower: t.u8(),
  maxBombs: t.u8(),
  health: t.u8(),
  hitAt: t.option(t.timestamp()),
  kills: t.u8(),
  hits: t.u8(),
});

const GameBoxState = t.row("GameBoxState", {
  id: t.u64().primaryKey(),
  col: t.u8(),
  row: t.u8(),
});

const GameBombState = t.row("GameBombState", {
  id: t.u64().primaryKey(),
  owner: t.identity(),
  power: t.u8(),
  placedAt: t.timestamp(),
  explodeAt: t.timestamp(),
  x: t.f64(),
  y: t.f64(),
  dirX: t.f64(),
  dirY: t.f64(),
  speed: t.f64(),
  kickedAt: t.timestamp(),
});

const GamePowerupState = t.row("GamePowerupState", {
  id: t.u64().primaryKey(),
  col: t.u8(),
  row: t.u8(),
  kind: t.u8(),
});

// Public summary of a running game. Deliberately leaves out the lobby code
// and player identities, so nothing here lets you join or track anyone.
const ActiveGameInfo = t.row("ActiveGameInfo", {
  id: t.u64().primaryKey(),
  playerCount: t.u32(),
  startedAt: t.timestamp(),
});

// The game you are in (0 or 1 rows).
export const myGame = spacetimedb.view(
  { name: "my_game", public: true },
  t.array(MyGameInfo),
  (ctx) => {
    const gp = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!gp) return [];
    const game = ctx.db.game.id.find(gp.gameId);
    if (!game) return [];
    return [
      {
        id: game.id,
        startedAt: game.startedAt,
        winnerName: game.winnerName,
      },
    ];
  },
);

// Everyone in your game (including you) and where they are.
export const myGamePlayers = spacetimedb.view(
  { name: "my_game_players", public: true },
  t.array(GamePlayerState),
  (ctx) => {
    const me = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!me) return [];
    return [...ctx.db.gamePlayer.gameId.filter(me.gameId)].map((gp) => ({
      id: gp.id,
      speed: gp.speed,
      bombPower: gp.bombPower,
      maxBombs: gp.maxBombs,
      health: gp.health,
      hitAt: gp.hitAt,
      kills: gp.kills,
      hits: gp.hits,
    }));
  },
);

// Boxes still standing in your game.
export const myGameBoxes = spacetimedb.view(
  { name: "my_game_boxes", public: true },
  t.array(GameBoxState),
  (ctx) => {
    const me = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!me) return [];
    return [...ctx.db.gameBox.gameId.filter(me.gameId)].map((b) => ({
      id: b.id,
      col: b.col,
      row: b.row,
    }));
  },
);

// Bombs in your game that have not exploded yet.
export const myGameBombs = spacetimedb.view(
  { name: "my_game_bombs", public: true },
  t.array(GameBombState),
  (ctx) => {
    const me = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!me) return [];
    return [...ctx.db.gameBomb.gameId.filter(me.gameId)].map((b) => ({
      id: b.scheduledId,
      owner: b.owner,
      power: b.power,
      placedAt: b.placedAt,
      explodeAt: b.explodeAt,
      x: b.x,
      y: b.y,
      dirX: b.dirX,
      dirY: b.dirY,
      speed: b.speed,
      kickedAt: b.kickedAt,
    }));
  },
);

// Powerups lying on the floor in your game.
export const myGamePowerups = spacetimedb.view(
  { name: "my_game_powerups", public: true },
  t.array(GamePowerupState),
  (ctx) => {
    const me = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!me) return [];
    return [...ctx.db.gamePowerup.gameId.filter(me.gameId)].map((p) => ({
      id: p.id,
      col: p.col,
      row: p.row,
      kind: p.kind,
    }));
  },
);

// All games in progress, same for every client. Reads only the game table
// (game.playerCount), so it is not re-run when players move or get hit.
export const activeGames = spacetimedb.anonymousView(
  { name: "active_games", public: true },
  t.array(ActiveGameInfo),
  (ctx) =>
    [...ctx.db.game.iter()]
      .filter((g) => g.winnerName === undefined) // skip finished games
      .map((g) => ({
        id: g.id,
        playerCount: g.playerCount,
        startedAt: g.startedAt,
      })),
);
