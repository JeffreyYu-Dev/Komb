import Phaser from "phaser";
import type { Timestamp } from "spacetimedb";
import { GAME, STATS } from "../config";
import type { IsSolid } from "../shared/physics";
import { RemoteMotion } from "./RemoteMotion";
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
  health: number;
  hitAt?: Timestamp;
}

// How long after the last step a player keeps the walk animation going.
// This keeps it from flickering when another player's updates are late.
const WALK_GRACE_MS = 150;

// How far the first aim arrow sits from the player's centre, in px.
const AIM_DISTANCE = 30;
// Distance from one aim arrow to the next, in px. The arrow image is 12px
// long, so anything above that leaves a gap.
const AIM_SPACING = 15;
// The highest power setting, and so the most aim arrows shown: one per speed.
const MAX_POWER_SETTING = GAME.kickSpeeds.length;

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
  // 1 to MAX_POWER_SETTING: how hard we kick and how many aim arrows are shown.
  private powerSetting = 1;

  // Only the local player aims (other players' cursors aren't sent), so this
  // stays empty for everyone else. Nearest arrow first.
  private aimArrows: Phaser.GameObjects.Image[] = [];
  private aimAngle = 0;
  private health: number = GAME.maxHealth;
  private hitAtMicros = -Infinity;
  // Smooths other players' movement. Not used for the local player.
  private motion: RemoteMotion;

  constructor(id: string, sprite: Phaser.GameObjects.Sprite, color: PlayerColor) {
    this.id = id;
    this.sprite = sprite;
    this.color = color;
    this.motion = new RemoteMotion(sprite.x, sprite.y);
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

  /** Set the power level; anything outside 1 to MAX_POWER_SETTING is clamped. */
  setPowerSetting(level: number) {
    this.powerSetting = Phaser.Math.Clamp(level, 1, MAX_POWER_SETTING);
  }

  /** How fast our kicks send a bomb at this power setting, in px/s. */
  getKickSpeed() {
    return GAME.kickSpeeds[this.powerSetting - 1];
  }

  canAct(serverNow: number) {
    return this.health > 0 && serverNow - this.hitAtMicros >= GAME.knockdownMicros;
  }

  /**
   * Copy stats from the server row. For other players, also pass on their new
   * position; updateRemote() moves the sprite there smoothly.
   */
  sync(row: PlayerRow, isMe: boolean) {
    this.speed = row.speed;
    this.maxBombs = row.maxBombs;
    this.bombPower = row.bombPower;
    const tookDamage = row.health < this.health;
    this.health = row.health;
    this.hitAtMicros = row.hitAt ? Number(row.hitAt.microsSinceUnixEpoch) : -Infinity;
    if (tookDamage) {
      // Knocked down: be exactly where the server says, with no gliding.
      this.sprite.setPosition(row.x, row.y);
      this.motion.moveTo(row.x, row.y);
      this.lastStepAt = -Infinity;
      playFx(this.sprite.scene, "hit", row.x, row.y - 6, { depth: 4 });
    }
    if (isMe) return;
    const move = this.motion.receive(row.x, row.y, row.speed, performance.now());
    if (move) this.face(move.dx, move.dy);
  }

  /** Move another player's sprite on by one frame (see RemoteMotion). */
  updateRemote(delta: number, isSolid: IsSolid) {
    const walking = this.motion.update(performance.now(), delta, isSolid);
    this.sprite.setPosition(this.motion.x, this.motion.y);
    if (walking) this.stepped(this.sprite.scene.time.now);
  }

  /** Show arrows pointing at the cursor. Call once, for the local player. */
  enableAim() {
    if (this.aimArrows.length > 0) return;
    for (let i = 0; i < MAX_POWER_SETTING; i++) {
      this.aimArrows.push(
        this.sprite.scene.add
          .image(this.sprite.x, this.sprite.y, Tex.aim)
          .setTint(PLAYER_TINTS[this.color])
          .setDepth(3)
          .setVisible(false), // update() shows the ones in use
      );
    }
  }

  /** Face and point the arrows at `angle` (radians, 0 = right, +y = down). */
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
  update(now: number, serverNow: number) {
    const canAct = this.canAct(serverNow);
    const elapsed = serverNow - this.hitAtMicros;
    const flashing = canAct && elapsed < GAME.knockdownMicros + GAME.invincibilityMicros
      && Math.floor((elapsed - GAME.knockdownMicros) / 90_000) % 2 === 0;
    this.sprite.setAngle(canAct ? 0 : 90);
    if (flashing) {
      this.sprite.setTint(0xffffff).setTintMode(Phaser.TintModes.FILL);
    } else {
      this.sprite.clearTint().setTintMode(Phaser.TintModes.MULTIPLY);
    }

    const walking = now - this.lastStepAt < WALK_GRACE_MS;
    const key = walking ? Anim.walk(this.color, this.facing) : Anim.idle(this.color, this.facing);
    if (canAct) {
      this.sprite.anims.play(key, true);
    } else {
      this.sprite.anims.stop();
      this.sprite.setFrame(idleFrame(this.facing));
    }
    this.sprite.setDepth(2 + this.sprite.y / 10_000);

    // One arrow per power level, in a line along the aim angle.
    const aimX = Math.cos(this.aimAngle);
    const aimY = Math.sin(this.aimAngle);
    this.aimArrows.forEach((arrow, i) => {
      const distance = AIM_DISTANCE + i * AIM_SPACING;
      arrow
        .setVisible(canAct && i < this.powerSetting)
        .setPosition(
          this.sprite.x + aimX * distance,
          this.sprite.y + aimY * distance,
        )
        .setRotation(this.aimAngle)
        .setAlpha(this.sprite.alpha);
    });
  }

  destroy() {
    for (const arrow of this.aimArrows) arrow.destroy();
    this.sprite.destroy();
  }
}

export default Player;
