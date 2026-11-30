import Phaser from "phaser";
import { TILE, toTile } from "../shared/map";
import { Anim, Tex, playFx, type FxName } from "../scenes/art";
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

// The last stretch of the fuse plays the red, faster "about to blow" loop.
const HOT_MICROS = 1_000_000;

/**
 * The centre flame is drawn with short arms poking into all four neighbour
 * tiles. Cut off each arm whose neighbour the blast doesn't reach (a wall,
 * the map edge) so fire never seems to lick into it. The crop is in frame
 * pixels and Phaser keeps it across animation frames.
 */
function cropCenter(
  sprite: Phaser.GameObjects.Sprite,
  reaches: (dc: number, dr: number) => boolean,
) {
  const w = sprite.frame.width, h = sprite.frame.height;
  // The tile's centre inside the frame is the sprite's anchor.
  const cx = sprite.originX * w, cy = sprite.originY * h;
  const left = reaches(-1, 0) ? 0 : cx - TILE / 2;
  const right = reaches(1, 0) ? w : cx + TILE / 2;
  const top = reaches(0, -1) ? 0 : cy - TILE / 2;
  const bottom = reaches(0, 1) ? h : cy + TILE / 2;
  if (left === 0 && right === w && top === 0 && bottom === h) return;
  sprite.setCrop(left, top, right - left, bottom - top);
}

// Client side of a bomb. The server row is the truth (where it was placed or
// last kicked, which way and how fast it rolls, when it explodes); this
// replays its path with the same shared physics the server uses and draws
// the blast when the fuse runs out.
class Bomb {
  private row: BombRow;
  private sprite: Phaser.GameObjects.Sprite;
  private exploded = false;

  constructor(scene: Phaser.Scene, row: BombRow) {
    this.row = row;
    // Bombs sit under players (depth 2+), over pickups.
    this.sprite = playFx(scene, "bomb", row.x, row.y, { depth: 1.8 });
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
   * Move the sprite to where the bomb is now; near the end of the fuse it
   * swaps to the hot loop. Returns true once the fuse has run out (time to
   * call explode()).
   */
  update(nowMicros: number, isSolid: IsSolid) {
    if (this.exploded) return false;
    const { x, y } = this.position(nowMicros, isSolid);
    this.sprite.setPosition(x, y);

    const left = micros(this.row.explodeAt) - nowMicros;
    if (left < HOT_MICROS && this.sprite.texture.key !== Tex.fx("bomb_hot")) {
      this.sprite.play(Anim.fx("bomb_hot"));
    }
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

    // One flame piece per cell: the centre, arms, and a rounded cap at each
    // end. The horizontal end is drawn facing right and mirrored for the left.
    const c0 = toTile(x), r0 = toTile(y);
    const hit = new Set(result.cells.map(([c, r]) => `${c},${r}`));
    for (const [col, row] of result.cells) {
      const dc = Math.sign(col - c0), dr = Math.sign(row - r0);
      const last = !hit.has(`${col + dc},${row + dr}`);
      let part: FxName = "blast_center";
      let flipX = false;
      if (dc !== 0) {
        part = last ? "blast_end_r" : "blast_arm_h";
        flipX = last && dc < 0;
      } else if (dr !== 0) {
        part = last ? (dr < 0 ? "blast_end_u" : "blast_end_d") : "blast_arm_v";
      }
      const fx = playFx(scene, part, col * TILE + TILE / 2, row * TILE + TILE / 2, { depth: 3, flipX });
      if (part === "blast_center") cropCenter(fx, (dc2, dr2) => hit.has(`${c0 + dc2},${r0 + dr2}`));
    }
    scene.cameras.main.shake(140, 0.006);
    this.sprite.setVisible(false);
    return result;
  }

  destroy() {
    this.sprite.destroy();
  }
}

export default Bomb;
