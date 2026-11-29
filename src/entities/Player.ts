import Phaser from "phaser";
import { GAME } from "../shared/map";
import { Anim, idleFrame, type Dir, type PlayerColor } from "../scenes/art";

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

// A player in the arena. Stats (speed, bomb power, bomb count) come from the
// server, which raises them when powerups are picked up.
class Player {
  private id: string;
  private speed: number = GAME.playerSpeed;
  private maxBombs: number = GAME.maxBombs;
  private bombPower: number = GAME.bombPower;
  private sprite: Phaser.GameObjects.Sprite;
  private color: PlayerColor;
  private facing: Dir = "down";
  private lastStepAt = -Infinity;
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

  /** Pick the walk or idle pose and keep nearer players in front. */
  update(now: number) {
    if (now - this.lastStepAt < WALK_GRACE_MS) {
      this.sprite.anims.play(Anim.walk(this.color, this.facing), true);
    } else if (this.sprite.anims.isPlaying || this.sprite.frame.name !== String(idleFrame(this.facing))) {
      this.sprite.anims.stop();
      this.sprite.setFrame(idleFrame(this.facing));
    }
    this.sprite.setDepth(2 + this.sprite.y / 10_000);
  }

  /** Caught in a blast. There is no death yet: just flash. */
  hit(scene: Phaser.Scene) {
    console.log("Player hit!");
    scene.tweens.add({
      targets: this.sprite,
      alpha: 0.2,
      yoyo: true,
      repeat: 3,
      duration: 80,
    });
  }

  destroy() {
    this.sprite.destroy();
  }
}

export default Player;
