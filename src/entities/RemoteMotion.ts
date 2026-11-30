import { GAME, TILE } from "../shared/map";
import { movePlayerCircle, type IsSolid } from "../shared/physics";

// How quickly the drawn position catches up with the predicted one, in ms.
// A walking player is drawn about this far behind. Higher = smoother, later.
const SMOOTH_MS = 50;
// When updates are late, keep a player walking the same way for this long...
const PREDICT_MS = 100;
// ...and after this long with no news, go back to the last known position.
const GIVE_UP_MS = 250;
// Further off than this, jump straight there instead of gliding.
const SNAP_PX = 2 * TILE;

/**
 * A player who stops sends one last position, moved by this many px. Without
 * it, "stopped" looks just like "the next update is late". It has to differ
 * a little, because an unchanged row isn't sent to the other clients.
 */
export const REST_NUDGE = 0.02;
// A change this small means "stopped". Real steps are much longer.
const REST_PX = 0.05;

// Longest single move when predicting, so a long frame can't skip a wall.
const MAX_STEP = 4;

/**
 * Where to draw another player. Updates arrive unevenly (Wi-Fi often holds a
 * few back, then delivers them together), so this predicts where the player
 * is now and glides there. It is only for drawing: the server uses its own
 * positions for blasts and kicks. All times are performance.now() ms.
 */
export class RemoteMotion {
  /** Where to draw the player. */
  x: number;
  y: number;

  // The last position received, and when.
  private last: { x: number; y: number; at: number };
  // `last` moved along (dirX, dirY) for `predictedMs`.
  private target: { x: number; y: number };
  private predictedMs = 0;
  // Which way they walk (length 1), or 0, 0 when stopped.
  private dirX = 0;
  private dirY = 0;
  private speed = 0;

  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
    this.last = { x, y, at: -Infinity };
    this.target = { x, y };
  }

  /** Put the player exactly here, standing still (e.g. knocked down). */
  moveTo(x: number, y: number) {
    this.x = x;
    this.y = y;
    this.last = { x, y, at: -Infinity };
    this.target = { x, y };
    this.dirX = 0;
    this.dirY = 0;
  }

  /**
   * A row arrived. Returns the way the player moved, or null if they didn't
   * (other columns or tables changed, or they stopped).
   */
  receive(x: number, y: number, speed: number, now: number) {
    const dx = x - this.last.x;
    const dy = y - this.last.y;
    if (!dx && !dy) return null;

    const dist = Math.hypot(dx, dy);
    const moved = dist > REST_PX;
    this.dirX = moved ? dx / dist : 0;
    this.dirY = moved ? dy / dist : 0;
    this.speed = speed;
    this.last = { x, y, at: now };
    this.target = { x, y };
    this.predictedMs = 0;
    return moved ? { dx, dy } : null;
  }

  /** Move (x, y) on by one frame. Returns whether the player is walking. */
  update(now: number, deltaMs: number, isSolid: IsSolid) {
    const age = now - this.last.at;
    if (age > GIVE_UP_MS) {
      this.target = { x: this.last.x, y: this.last.y };
      this.dirX = 0;
      this.dirY = 0;
    } else {
      this.predict(Math.min(age, PREDICT_MS), isSolid);
    }

    const offX = this.target.x - this.x;
    const offY = this.target.y - this.y;
    if (Math.hypot(offX, offY) > SNAP_PX) {
      this.x = this.target.x;
      this.y = this.target.y;
      return false;
    }

    // The same glide at any frame rate.
    const catchUp = 1 - Math.exp(-deltaMs / SMOOTH_MS);
    let stepX = offX * catchUp;
    let stepY = offY * catchUp;

    // If we predicted too far, wait for them instead of walking backwards.
    const forward = stepX * this.dirX + stepY * this.dirY;
    if (forward < 0) {
      stepX -= forward * this.dirX;
      stepY -= forward * this.dirY;
    }
    this.x += stepX;
    this.y += stepY;

    // Over 20 px/s: the last bit of a glide shouldn't look like walking.
    return Math.hypot(stepX, stepY) > 0.02 * deltaMs;
  }

  /** Walk the target on until it is `ms` past the last update. */
  private predict(ms: number, isSolid: IsSolid) {
    const extra = ms - this.predictedMs;
    if (extra <= 0 || (!this.dirX && !this.dirY)) return;
    this.predictedMs = ms;

    const distance = (this.speed * extra) / 1000;
    const steps = Math.ceil(distance / MAX_STEP);
    for (let i = 0; i < steps; i++) {
      this.target = movePlayerCircle(
        this.target.x,
        this.target.y,
        (this.dirX * distance) / steps,
        (this.dirY * distance) / steps,
        GAME.playerRadius,
        isSolid,
      );
    }
  }
}
