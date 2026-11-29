// The arena layout and gameplay numbers.
//
// There are two copies of this file, one for each service:
//   src/shared/map.ts              (Phaser client)
//   spacetimedb/src/shared/map.ts  (SpacetimeDB module)
// They must stay identical, or the client and server disagree about walls
// and bomb paths. Edit one, copy it over, and run `npm run check:shared`.

/** Size of one tile in pixels. */
export const TILE = 48;
export const COLS = 13;
export const ROWS = 10;
export const MAP_W = COLS * TILE;
export const MAP_H = ROWS * TILE;

export const Tile = {
  Ground: 0,
  Wall: 1, // indestructible, stops blasts
  Box: 2, // breakable, may drop a powerup
} as const;

// 0 = ground, 1 = wall, 2 = box. Mirrored left/right and top/bottom so every
// spawn corner gets the same layout. The 2x2 corners stay empty for spawning.
// There is no border wall: the client frames the arena, and everything off
// the map counts as wall (see isWall), so players and bombs stop at the edge.
// prettier-ignore
export const MAP: readonly (readonly number[])[] = [
  [0,0,2,2,2,2,2,2,2,2,2,0,0],
  [0,1,2,1,2,1,2,1,2,1,2,1,0],
  [2,2,2,2,2,0,0,0,2,2,2,2,2],
  [2,1,2,1,0,1,2,1,0,1,2,1,2],
  [2,2,0,2,2,2,2,2,2,2,0,2,2],
  [2,2,0,2,2,2,2,2,2,2,0,2,2],
  [2,1,2,1,0,1,2,1,0,1,2,1,2],
  [2,2,2,2,2,0,0,0,2,2,2,2,2],
  [0,1,2,1,2,1,2,1,2,1,2,1,0],
  [0,0,2,2,2,2,2,2,2,2,2,0,0],
];

/** Spawn tiles (col, row), one per player in join order. */
export const SPAWNS: readonly (readonly [number, number])[] = [
  [0, 0],
  [COLS - 1, ROWS - 1],
  [COLS - 1, 0],
  [0, ROWS - 1],
];

export const PowerUp = {
  BiggerRadius: 1,
  Speed: 2,
  MoreBombs: 3,
} as const;
export type PowerUpKind = (typeof PowerUp)[keyof typeof PowerUp];

export const GAME = {
  playerRadius: 16,
  playerSpeed: 180, // px/s at start
  speedStep: 30, // px/s per Speed powerup
  maxSpeed: 330,

  bombRadius: 12, // the bomb's body, for bouncing
  bombPower: 2, // blast reach in tiles at start
  maxBombPower: 8,
  maxBombs: 1, // at start
  maxBombsCap: 6,
  fuseMs: 3000,

  kickSpeed: 360, // px/s the client asks for
  maxKickSpeed: 600, // server clamps to this
  /** Extra gap (px) between player and bomb edges that still counts as a kick. */
  kickReach: 20,

  powerupDropChance: 0.35,
} as const;

export const tileCenter = (col: number, row: number) => ({
  x: col * TILE + TILE / 2,
  y: row * TILE + TILE / 2,
});

export const toTile = (px: number) => Math.floor(px / TILE);

export const boxKey = (col: number, row: number) => `${col},${row}`;

export const isWall = (col: number, row: number) =>
  col < 0 || row < 0 || col >= COLS || row >= ROWS || MAP[row][col] === Tile.Wall;
