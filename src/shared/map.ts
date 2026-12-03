// The arena layout and gameplay numbers.
//
// There are two copies of this file, one for each service:
//   src/shared/map.ts              (Phaser client)
//   spacetimedb/src/shared/map.ts  (SpacetimeDB module)
// They must stay identical, or the client and server disagree about walls
// and bomb paths. Edit one, copy it over, and run `npm run check:shared`.

/** Size of one tile in pixels. */
export const TILE = 48;
export const COLS = 15;
export const ROWS = 13;
export const MAP_W = COLS * TILE;
export const MAP_H = ROWS * TILE;

export const Tile = {
  Ground: 0,
  Wall: 1, // indestructible, stops blasts
  Box: 2, // breakable, may drop a powerup
} as const;

// 0 = ground, 1 = wall, 2 = box. A winter arena: wall pairs on the left and
// right edges, a pillar grid, and a scattered 5x5 mix of walls and boxes in
// the middle (cols 5-9, rows 4-8). The outer ring is mirrored left/right and
// top/bottom; the middle is point-symmetric (same after a half turn), so
// every spawn corner still gets an equal layout. The corners stay open for
// spawning.
// There is no border wall: the client frames the arena, and everything off
// the map counts as wall (see isWall), so players and bombs stop at the edge.
// prettier-ignore
export const MAP: readonly (readonly number[])[] = [
  [0,0,2,2,2,0,2,1,2,0,2,2,2,0,0],
  [0,1,2,1,2,1,2,2,2,1,2,1,2,1,0],
  [2,2,2,2,0,2,2,0,2,2,0,2,2,2,2],
  [1,1,2,1,2,1,0,1,0,1,2,1,2,1,1],
  [2,2,0,2,2,2,1,2,2,0,2,2,0,2,2],
  [0,1,2,1,2,2,2,0,1,2,2,1,2,1,0],
  [2,2,2,0,2,1,2,2,2,1,2,0,2,2,2],
  [0,1,2,1,2,2,1,0,2,2,2,1,2,1,0],
  [2,2,0,2,2,0,2,2,1,2,2,2,0,2,2],
  [1,1,2,1,2,1,0,1,0,1,2,1,2,1,1],
  [2,2,2,2,0,2,2,0,2,2,0,2,2,2,2],
  [0,1,2,1,2,1,2,2,2,1,2,1,2,1,0],
  [0,0,2,2,2,0,2,1,2,0,2,2,2,0,0],
];

/** Spawn tiles (col, row), one per player in join order. */
export const SPAWNS: readonly (readonly [number, number])[] = [
  [0, 0],
  [COLS - 1, ROWS - 1],
  [COLS - 1, 0],
  [0, ROWS - 1],
];

export const GAME = {
  /** Time from the start of a game until players can move. */
  countdownMicros: 3_000_000,
  playerRadius: 16,
  maxHealth: 3,
  knockdownMicros: 1_000_000,
  invincibilityMicros: 3_000_000,
  playerSpeed: 180, // px/s at start
  speedStep: 30, // px/s per Roller Skates
  maxSpeed: 330,

  bombRadius: 12, // the bomb's body, for bouncing
  bombPower: 2, // blast reach in tiles at start
  maxBombPower: 8,
  maxBombs: 1, // at start
  maxBombsCap: 6,
  fuseMs: 3000,

  // px/s the client asks for at each power setting (keys 1, 2, 3). Keep
  // these at or below maxKickSpeed.
  kickSpeeds: [160, 260, 360],
  maxKickSpeed: 600, // server clamps to this
  bombFriction: 120, // px/s a rolling bomb loses every second; 0 = none
  /** Extra gap (px) between player and bomb that still counts as a kick. */
  kickReach: 20,
  kickHalfAngle: (25 * Math.PI) / 180,

  powerupDropChance: 0.35,
} as const;

// ---------- Powerups ----------
// Dropped by broken boxes; walking over one applies it straight away.
// These were the inventory items (water balloon, skates...) before.

export const PowerUp = {
  BiggerRadius: 1, // +1 blast reach
  RollerSkates: 2, // +1 speed step
  WaterBalloon: 3, // +1 bomb at a time
  UltraBalloon: 4, // blast reach to max
  IceSkates: 5, // speed to max
} as const;
export type PowerUpKind = (typeof PowerUp)[keyof typeof PowerUp];

/** The player stats powerups change (columns of game_player). */
export interface PlayerStats {
  bombPower: number;
  speed: number;
  maxBombs: number;
}
export type PlayerStat = keyof PlayerStats;

/** Start value, how much one "add" raises it, and the cap. */
export interface StatLimit {
  base: number;
  step: number;
  max: number;
}

export const STATS: Record<PlayerStat, StatLimit> = {
  bombPower: { base: GAME.bombPower, step: 1, max: GAME.maxBombPower },
  speed: { base: GAME.playerSpeed, step: GAME.speedStep, max: GAME.maxSpeed },
  maxBombs: { base: GAME.maxBombs, step: 1, max: GAME.maxBombsCap },
};

export interface PowerUpDef {
  name: string;
  stat: PlayerStat;
  /** "add": raise the stat by one step. "max": set it to its cap. */
  effect: "add" | "max";
  /** Relative chance of dropping, compared with the other kinds. */
  weight: number;
}

// prettier-ignore
export const POWERUPS: Record<PowerUpKind, PowerUpDef> = {
  [PowerUp.BiggerRadius]: { name: "Bigger Blast",  stat: "bombPower", effect: "add", weight: 4 },
  [PowerUp.RollerSkates]: { name: "Roller Skates", stat: "speed",     effect: "add", weight: 4 },
  [PowerUp.WaterBalloon]: { name: "Water Balloon", stat: "maxBombs",  effect: "add", weight: 4 },
  [PowerUp.UltraBalloon]: { name: "Ultra Balloon", stat: "bombPower", effect: "max", weight: 1 },
  [PowerUp.IceSkates]:    { name: "Ice Skates",    stat: "speed",     effect: "max", weight: 1 },
};

export const isPowerUp = (kind: number): kind is PowerUpKind =>
  Object.prototype.hasOwnProperty.call(POWERUPS, kind);

/** Stats after picking up `kind`. Unknown kinds change nothing. */
export function applyPowerUp<T extends PlayerStats>(stats: T, kind: number): T {
  if (!isPowerUp(kind)) return stats;
  const def = POWERUPS[kind];
  const { step, max } = STATS[def.stat];
  const value =
    def.effect === "max" ? max : Math.min(stats[def.stat] + step, max);
  return { ...stats, [def.stat]: value };
}

/** Pick a kind by weight. `roll` is in [0, 1) (ctx.random() on the server). */
export function pickPowerUp(roll: number): PowerUpKind {
  const kinds = Object.keys(POWERUPS).map(Number) as PowerUpKind[];
  const total = kinds.reduce((sum, k) => sum + POWERUPS[k].weight, 0);
  let left = roll * total;
  for (const k of kinds) {
    left -= POWERUPS[k].weight;
    if (left < 0) return k;
  }
  return kinds[kinds.length - 1];
}

export const tileCenter = (col: number, row: number) => ({
  x: col * TILE + TILE / 2,
  y: row * TILE + TILE / 2,
});

export const toTile = (px: number) => Math.floor(px / TILE);

export const boxKey = (col: number, row: number) => `${col},${row}`;

const inBounds = (col: number, row: number) =>
  col >= 0 && row >= 0 && col < COLS && row < ROWS;

/** Outside the arena counts as wall. */
export const isWall = (col: number, row: number) =>
  !inBounds(col, row) || MAP[row][col] === Tile.Wall;
