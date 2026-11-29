import Phaser from "phaser";
import { STATS } from "../config";
import {
  Anim,
  PLAYER_TINTS,
  Tex,
  idleFrame,
  playFx,
  type Dir,
  type PlayerColor,
} from "../scenes/art";

/** The fields of a my_game_players row the client uses. */
export interface PlayerRow {
  x: number;
  y: number;
  speed: number;
  bombPower: number;
  maxBombs: number;
}

// How long after the last step a player keeps the walk animation going.
// Remote positions arrive every ~50ms, so this bridges the gaps between them.
const WALK_GRACE_MS = 150;

// How far the aim arrow sits from the player's centre, in px.
const AIM_DISTANCE = 30;

// A player in the arena. Stats (speed, bomb power, bomb count) come from the
// server, which raises them when powerups are picked up.
class Player {
  private id: string;
  private speed: number = STATS.speed.base;
  private maxBombs: number = STATS.maxBombs.base;
  private bombPower: number = STATS.bombPower.base;
  private sprite: Phaser.GameObjects.Sprite;
  private color: PlayerColor;
  private facing: Dir = "down";
  private lastStepAt = -Infinity;
  // Only the local player aims (other players' cursors aren't sent).
  private aimArrow: Phaser.GameObjects.Image | null = null;
  private aimAngle = 0;
  private isAlive: boolean = true;

  constructor(id: string, sprite: Phaser.GameObjects.Sprite, color: PlayerColor) {
    this.id = id;
    this.sprite = sprite;
    this.color = color;
    sprite.setFrame(idleFrame(this.facing));
  }

  getId() {
    return this.id;
  }

  getSpeed() {
    return this.speed;
  }

  getSprite() {
    return this.sprite;
  }

  getMaxBomb() {
    return this.maxBombs;
  }

  getBombPower() {
    return this.bombPower;
  }

  /** Where the player aims (radians, player -> cursor). */
  getAimAngle() {
    return this.aimAngle;
  }

  getIsAlive() {
    return this.isAlive;
  }

  /** Copy stats from the server row; also the position for other players. */
  sync(row: PlayerRow, isMe: boolean) {
    this.speed = row.speed;
    this.maxBombs = row.maxBombs;
    this.bombPower = row.bombPower;
    if (isMe) return;
    const dx = row.x - this.sprite.x;
    const dy = row.y - this.sprite.y;
    if (dx || dy) {
      this.face(dx, dy);
      this.stepped(this.sprite.scene.time.now);
      this.sprite.setPosition(row.x, row.y);
    }
  }

  /** Show an arrow pointing at the cursor. Call once, for the local player. */
  enableAim() {
    if (this.aimArrow) return;
    this.aimArrow = this.sprite.scene.add
      .image(this.sprite.x, this.sprite.y, Tex.aim)
      .setTint(PLAYER_TINTS[this.color])
      .setDepth(3);
  }

  /** Face and point the arrow at `angle` (radians, 0 = right, +y = down). */
  aimAt(angle: number) {
    this.aimAngle = angle;
    this.face(Math.cos(angle), Math.sin(angle));
  }

  /** Turn toward a direction (the larger axis wins). */
  face(dx: number, dy: number) {
    if (!dx && !dy) return;
    this.facing =
      Math.abs(dx) > Math.abs(dy)
        ? dx < 0
          ? "left"
          : "right"
        : dy < 0
          ? "up"
          : "down";
  }

  /** The player actually moved at time `now` (scene time, ms). */
  stepped(now: number) {
    this.lastStepAt = now;
  }

  /** Pick the walk or idle (breathing) loop and keep nearer players in front. */
  update(now: number) {
    const walking = now - this.lastStepAt < WALK_GRACE_MS;
    const key = walking ? Anim.walk(this.color, this.facing) : Anim.idle(this.color, this.facing);
    this.sprite.anims.play(key, true);
    this.sprite.setDepth(2 + this.sprite.y / 10_000);

    if (this.aimArrow) {
      this.aimArrow
        .setPosition(
          this.sprite.x + Math.cos(this.aimAngle) * AIM_DISTANCE,
          this.sprite.y + Math.sin(this.aimAngle) * AIM_DISTANCE,
        )
        .setRotation(this.aimAngle)
        .setAlpha(this.sprite.alpha);
    }
  }

  /** Caught in a blast. There is no death yet: a burst of stars and a white flash. */
  hit(scene: Phaser.Scene) {
    playFx(scene, "hit", this.sprite.x, this.sprite.y - 6, { depth: 4 });
    const flash = (on: boolean) =>
      on
        ? this.sprite.setTint(0xffffff).setTintMode(Phaser.TintModes.FILL)
        : this.sprite.clearTint().setTintMode(Phaser.TintModes.MULTIPLY);
    flash(true);
    scene.time.addEvent({
      delay: 70,
      repeat: 5,
      callback: () => {
        if (this.sprite.active) flash(this.sprite.tintMode !== Phaser.TintModes.FILL);
      },
    });
    scene.time.delayedCall(70 * 6 + 10, () => this.sprite.active && flash(false));
  }

  destroy() {
    this.aimArrow?.destroy();
    this.sprite.destroy();
  }
}

export default Player;
