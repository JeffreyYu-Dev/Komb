// Bomb motion and blasts.
//
// There are two copies of this file, one for each service:
//   src/shared/physics.ts              (Phaser client)
//   spacetimedb/src/shared/physics.ts  (SpacetimeDB module)
// They must stay identical (see map.ts); run `npm run check:shared`.
//
// Every client and the server must compute the same bomb path from the same
// row, so this is a fixed-step simulation using plain float math (which is
// identical in every JS engine). Do not use frame deltas or Math.random here.
import { GAME, MAP, ROWS, COLS, TILE, Tile, boxKey, isWall } from "./map";

/** Simulation step: 1/120 s, in microseconds. */
export const STEP_MICROS = 1_000_000 / 120;

/** The movement state saved in a bomb row at its last kick (or placement). */
export interface BombMotion {
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  /** px/s; 0 = sitting still. Friction slows it as the bomb rolls. */
  speed: number;
}

/** Can the player kick a bomb at this offset along their aim? */
export function isInKickCone(dx: number, dy: number, dirX: number, dirY: number) {
  const distance = Math.hypot(dx, dy);
  // When the player center is inside the bomb, its offset is too small
  // to define a useful front. The cursor still defines the kick direction.
  return distance <= GAME.bombRadius ||
    dx * dirX + dy * dirY >= distance * Math.cos(GAME.kickHalfAngle);
}

/** (col, row) -> is a wall or a box there? */
export type IsSolid = (col: number, row: number) => boolean;

/** Solid check for the static walls plus the given set of box keys. */
export function solidWith(boxes: ReadonlySet<string>): IsSolid {
  return (c, r) => isWall(c, r) || boxes.has(boxKey(c, r));
}

/** Does a circle at (x, y) overlap any solid tile? */
function hitsSolid(x: number, y: number, r: number, isSolid: IsSolid) {
  const c0 = Math.floor((x - r) / TILE);
  const c1 = Math.floor((x + r) / TILE);
  const r0 = Math.floor((y - r) / TILE);
  const r1 = Math.floor((y + r) / TILE);
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      if (!isSolid(col, row)) continue;
      // Closest point of the tile to the circle center.
      const nx = Math.max(col * TILE, Math.min(x, (col + 1) * TILE));
      const ny = Math.max(row * TILE, Math.min(y, (row + 1) * TILE));
      const dx = x - nx;
      const dy = y - ny;
      if (dx * dx + dy * dy < r * r) return true;
    }
  }
  return false;
}

/**
 * Where a bomb is `elapsedMicros` after its last kick, bouncing off walls
 * and boxes and slowing down until it stops. Also returns its direction and
 * speed then, so a new kick or a change in the boxes can restart the path
 * from there.
 */
export function bombPosition(
  m: BombMotion,
  elapsedMicros: number,
  isSolid: IsSolid,
): BombMotion {
  if (m.speed <= 0 || elapsedMicros <= 0) return { ...m };

  let { x, y, dirX, dirY, speed } = m;
  const r = GAME.bombRadius;
  const frictionPerStep = GAME.bombFriction / 120;
  const steps = Math.floor(elapsedMicros / STEP_MICROS);

  for (let i = 0; i < steps && speed > 0; i++) {
    const stepPx = speed / 120;

    // Move one axis at a time; whichever axis runs into something flips.
    const nx = x + dirX * stepPx;
    if (hitsSolid(nx, y, r, isSolid)) dirX = -dirX;
    else x = nx;

    const ny = y + dirY * stepPx;
    if (hitsSolid(x, ny, r, isSolid)) dirY = -dirY;
    else y = ny;

    // Friction takes the same amount off every step. Bounces cost nothing.
    speed = Math.max(0, speed - frictionPerStep);
  }

  return { x, y, dirX, dirY, speed };
}

/** Is a circle of radius r at (x, y) clear of walls and boxes? */
export function circleFits(x: number, y: number, r: number, isSolid: IsSolid) {
  return !hitsSolid(x, y, r, isSolid);
}

/** Move along each axis, with a small sideways adjustment at tile corners. */
export function movePlayerCircle(
  x: number,
  y: number,
  dx: number,
  dy: number,
  radius: number,
  isSolid: IsSolid,
) {
  const fits = (x: number, y: number) => circleFits(x, y, radius, isSolid);
  const startX = x;
  const startY = y;

  if (dx && fits(x + dx, y)) x += dx;
  if (dy && fits(x, y + dy)) y += dy;

  // Ordinary wall sliding already works when either axis can advance.
  if (x !== startX || y !== startY || Boolean(dx) === Boolean(dy)) {
    return { x, y };
  }

  // A tile corner can block forward movement even when the player is only
  // a fraction of a pixel out of alignment with the opening.
  const offsets = [0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2, 2.5, -2.5,
    3, -3, 3.5, -3.5, 4, -4, 4.5, -4.5, 5, -5];
  for (const offset of offsets) {
    if (dx && fits(x, y + offset) && fits(x + dx, y + offset)) {
      return { x: x + dx, y: y + offset };
    }
    if (dy && fits(x + offset, y) && fits(x + offset, y + dy)) {
      return { x: x + offset, y: y + dy };
    }
  }

  return { x, y };
}

export interface Blast {
  /** Tiles the fire covers, including the bomb's own tile. */
  cells: [number, number][];
  /** Boxes the fire breaks (it stops at each one). */
  boxes: [number, number][];
}

/** The cross-shaped blast of a bomb on (col, row), `power` tiles long. */
export function blast(
  col: number,
  row: number,
  power: number,
  hasBox: (col: number, row: number) => boolean,
): Blast {
  const cells: [number, number][] = [[col, row]];
  const boxes: [number, number][] = [];
  const dirs = [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ];
  for (const [dx, dy] of dirs) {
    for (let step = 1; step <= power; step++) {
      const c = col + dx * step;
      const r = row + dy * step;
      if (c < 0 || r < 0 || c >= COLS || r >= ROWS) break;
      if (MAP[r][c] === Tile.Wall) break; // stone stops the fire
      cells.push([c, r]);
      if (hasBox(c, r)) {
        boxes.push([c, r]); // box breaks, fire stops here
        break;
      }
    }
  }
  return { cells, boxes };
}
