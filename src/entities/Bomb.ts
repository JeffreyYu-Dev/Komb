import Phaser from "phaser";
import { TILE, isWall, toTile } from "../shared/map";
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
 * The flame pieces are drawn bigger than a tile: arms reach into the next
 * cell so neighbouring pieces join up, and flames and smoke rise above the
 * row. Clip each side of a piece to its tile edge when the fire must not
 * show past it (`clip(dc, dr)` is true for that neighbour), so fire never
 * seems to lick into a wall or the box behind the one it broke.
 *
 * The crop is in frame pixels and Phaser keeps it across animation frames.
 * A mirrored piece is flipped with a negative scale so its crop stays in
 * texture space: its left in the world is the texture's right.
 */
function clipToTile(
  sprite: Phaser.GameObjects.Sprite,
  clip: (dc: number, dr: number) => boolean,
) {
  const w = sprite.frame.width, h = sprite.frame.height;
  // The tile's centre inside the frame is the sprite's anchor.
  const cx = sprite.originX * w, cy = sprite.originY * h;
  const mirrored = sprite.scaleX < 0;
  const clipLeft = clip(mirrored ? 1 : -1, 0);
  const clipRight = clip(mirrored ? -1 : 1, 0);
  const left = clipLeft ? cx - TILE / 2 : 0;
  const right = clipRight ? cx + TILE / 2 : w;
  const top = clip(0, -1) ? cy - TILE / 2 : 0;
  const bottom = clip(0, 1) ? cy + TILE / 2 : h;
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
    const inBlast = (c: number, r: number) => hit.has(`${c},${r}`);
    const blocked = (c: number, r: number) => isWall(c, r) || hasBox(c, r);
    for (const [col, row] of result.cells) {
      const dc = Math.sign(col - c0), dr = Math.sign(row - r0);
      const last = !inBlast(col + dc, row + dr);
      let part: FxName = "blast_center";
      let mirror = false;
      if (dc !== 0) {
        part = last ? "blast_end_r" : "blast_arm_h";
        mirror = last && dc < 0;
      } else if (dr !== 0) {
        part = last ? (dr < 0 ? "blast_end_u" : "blast_end_d") : "blast_arm_v";
      }
      const fx = playFx(scene, part, col * TILE + TILE / 2, row * TILE + TILE / 2, { depth: 3 });
      if (mirror) fx.setScale(-1, 1);
      // Along the blast, fire shows only where the blast reaches. To the
      // sides (and all round the centre) it may drift over open floor but
      // not into a wall or box.
      clipToTile(fx, (ec, er) => {
        const along = (dc !== 0 && ec !== 0) || (dr !== 0 && er !== 0);
        const centre = dc === 0 && dr === 0;
        return centre || along
          ? !inBlast(col + ec, row + er)
          : blocked(col + ec, row + er);
      });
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
