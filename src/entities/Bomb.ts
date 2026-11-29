import Phaser from "phaser";
import { GAME, TILE, tileCenter, toTile } from "../shared/map";
import { bomb as style, colors } from "../config";
import {
  blast,
  bombPosition,
  type Blast,
  type IsSolid,
} from "../shared/physics";

/** The fields of a my_game_bombs row that drawing a bomb needs. */
export interface BombRow {
  id: bigint;
  power: number; // blast reach in tiles
  placedAt: { microsSinceUnixEpoch: bigint };
  explodeAt: { microsSinceUnixEpoch: bigint };
  kickedAt: { microsSinceUnixEpoch: bigint };
  x: number;
  y: number;
  dirX: number;
  dirY: number;
  speed: number;
}

const micros = (ts: { microsSinceUnixEpoch: bigint }) =>
  Number(ts.microsSinceUnixEpoch);

// Client side of a bomb. The server row is the truth (where it was placed or
// last kicked, which way and how fast it rolls, when it explodes); this
// replays its path with the same shared physics the server uses and draws
// the blast when the fuse runs out.
class Bomb {
  private row: BombRow;
  private sprite: Phaser.GameObjects.Arc;
  private exploded = false;

  constructor(scene: Phaser.Scene, row: BombRow) {
    this.row = row;
    this.sprite = scene.add
      .circle(row.x, row.y, GAME.bombRadius, colors.bomb)
      .setDepth(2);
  }

  getId() {
    return this.row.id;
  }

  getPower() {
    return this.row.power;
  }

  /** Fuse length in ms (explodeAt - placedAt). */
  getFuseTime() {
    return (micros(this.row.explodeAt) - micros(this.row.placedAt)) / 1000;
  }

  getIsActive() {
    return !this.exploded;
  }

  getSprite() {
    return this.sprite;
  }

  /** The server sent a new version of this bomb (it was kicked). */
  setRow(row: BombRow) {
    this.row = row;
  }

  /** Where the bomb is at server time `nowMicros`. */
  position(nowMicros: number, isSolid: IsSolid) {
    const t = Math.min(nowMicros, micros(this.row.explodeAt));
    return bombPosition(this.row, t - micros(this.row.kickedAt), isSolid);
  }

  /**
   * Move the sprite to where the bomb is now and blink as the fuse burns.
   * Returns true once the fuse has run out (time to call explode()).
   */
  update(nowMicros: number, isSolid: IsSolid) {
    if (this.exploded) return false;
    const { x, y } = this.position(nowMicros, isSolid);
    this.sprite.setPosition(x, y);

    const left = micros(this.row.explodeAt) - nowMicros;
    const blinkMs = left < 1_000_000 ? style.blinkFastMs : style.blinkMs;
    const on = Math.floor(left / 1000 / blinkMs) % 2;
    this.sprite.setFillStyle(on ? colors.bomb : colors.bombBlink);
    return left <= 0;
  }

  /** Draw the cross-shaped blast and return the tiles it covers. */
  explode(
    scene: Phaser.Scene,
    isSolid: IsSolid,
    hasBox: (col: number, row: number) => boolean,
  ): Blast | null {
    if (this.exploded) return null;
    this.exploded = true;

    const { x, y } = this.position(micros(this.row.explodeAt), isSolid);
    const result = blast(toTile(x), toTile(y), this.row.power, hasBox);

    const size = TILE - style.fireInset;
    for (const [col, row] of result.cells) {
      const { x: fx, y: fy } = tileCenter(col, row);
      const fire = scene.add
        .rectangle(fx, fy, size, size, colors.fire)
        .setDepth(3);
      scene.tweens.add({
        targets: fire,
        alpha: 0,
        duration: style.fireFadeMs,
        onComplete: () => fire.destroy(),
      });
    }
    this.sprite.setVisible(false);
    return result;
  }

  destroy() {
    this.sprite.destroy();
  }
}

export default Bomb;
