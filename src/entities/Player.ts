import Phaser from "phaser";
import type { Timestamp } from "spacetimedb";
import { GAME, STATS } from "../config";
import type { IsSolid } from "../shared/physics";
import { RemoteMotion } from "./RemoteMotion";
import {
  Anim,
  FEET_BELOW,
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

// The heart pips shown over a player's head after a hit: how high above the
// body's centre, and how far apart, in px.
const PIPS_ABOVE = 40;
const PIP_SPACING = 16;
// Where a lost heart pops up and breaks, above the body's centre.
const HEART_BREAK_ABOVE = 34;
// How long an eliminated player reels before bursting into smoke, in ms.
const KO_DELAY_MS = 550;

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
  // Hearts over the head, shown for a while after each hit.
  private pips: Phaser.GameObjects.Image[] = [];
  private synced = false;
  // Out of the game: reeling, then gone from the board.
  private eliminated = false;
  // Smooths other players' movement. Not used for the local player.
  private motion: RemoteMotion;

  constructor(id: string, sprite: Phaser.GameObjects.Sprite, color: PlayerColor) {
    this.id = id;
    this.sprite = sprite;
    this.color = color;
    this.motion = new RemoteMotion(sprite.x, sprite.y);
    sprite.setFrame(idleFrame(this.facing));
    for (let i = 0; i < GAME.maxHealth; i++) {
      this.pips.push(sprite.scene.add.image(sprite.x, sprite.y, Tex.pip(true)).setDepth(4).setVisible(false));
    }
  }

  isEliminated() {
    return this.eliminated;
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
    // The first sync only catches up (e.g. rejoining mid-game): no effects.
    const tookDamage = this.synced && row.health < this.health;
    const firstSync = !this.synced;
    this.synced = true;
    this.health = row.health;
    this.hitAtMicros = row.hitAt ? Number(row.hitAt.microsSinceUnixEpoch) : -Infinity;
    if (this.eliminated) return;
    if (tookDamage) {
      // Knocked down: be exactly where the server says, with no gliding.
      const scene = this.sprite.scene;
      this.sprite.setPosition(row.x, row.y);
      this.motion.moveTo(row.x, row.y);
      this.lastStepAt = -Infinity;
      playFx(scene, "hit", row.x, row.y - 6, { depth: 4 });
      playFx(scene, "heart_break", row.x, row.y - HEART_BREAK_ABOVE, { depth: 4.5 });
      // Squash on impact.
      scene.tweens.add({ targets: this.sprite, scaleX: 1.25, scaleY: 0.8, duration: 70, yoyo: true });
    }
    if (row.health === 0) {
      this.eliminate(firstSync);
      return;
    }
    if (isMe) return;
    const move = this.motion.receive(row.x, row.y, row.speed, performance.now());
    if (move) this.face(move.dx, move.dy);
  }

  /** Move another player's sprite on by one frame (see RemoteMotion). */
  updateRemote(delta: number, isSolid: IsSolid) {
    if (this.eliminated) return;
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

  /**
   * Out of hearts: reel dizzily for a moment, then burst into smoke (the
   * ghost floats away) and leave the board. `instantly` skips the show, for
   * players who were already out when we first saw them.
   */
  private eliminate(instantly: boolean) {
    this.eliminated = true;
    for (const arrow of this.aimArrows) arrow.setVisible(false);
    for (const pip of this.pips) pip.setVisible(false);
    const sprite = this.sprite;
    if (instantly) {
      sprite.setVisible(false);
      return;
    }
    const scene = sprite.scene;
    sprite.clearTint().setTintMode(Phaser.TintModes.MULTIPLY).setAngle(0);
    sprite.anims.play(Anim.hurt(this.color), true);
    sprite.setDepth(2 + sprite.y / 10_000);
    // Reel: a wobble that grows until the pop.
    scene.tweens.add({
      targets: sprite,
      angle: { from: -6, to: 6 },
      duration: 90,
      yoyo: true,
      repeat: Math.floor(KO_DELAY_MS / 180) - 1,
    });
    scene.time.delayedCall(KO_DELAY_MS, () => {
      if (!sprite.active) return;
      playFx(scene, `ko_${this.color}`, sprite.x, sprite.y + FEET_BELOW, { depth: 4 });
      sprite.anims.stop();
      sprite.setVisible(false);
    });
  }

  /** Pick the walk, idle or dizzy loop and keep nearer players in front. */
  update(now: number, serverNow: number) {
    if (this.eliminated) return;
    const canAct = this.canAct(serverNow);
    const elapsed = serverNow - this.hitAtMicros;
    const recovering = elapsed < GAME.knockdownMicros + GAME.invincibilityMicros;
    const flashing = canAct && recovering
      && Math.floor((elapsed - GAME.knockdownMicros) / 90_000) % 2 === 0;
    if (flashing) {
      this.sprite.setTint(0xffffff).setTintMode(Phaser.TintModes.FILL);
    } else {
      this.sprite.clearTint().setTintMode(Phaser.TintModes.MULTIPLY);
    }

    const walking = now - this.lastStepAt < WALK_GRACE_MS;
    const key = walking ? Anim.walk(this.color, this.facing) : Anim.idle(this.color, this.facing);
    // Knocked down: dizzy, stars circling, until the knockdown wears off.
    this.sprite.anims.play(canAct ? key : Anim.hurt(this.color), true);
    this.sprite.setDepth(2 + this.sprite.y / 10_000);

    // Hearts left, over the head, while knocked down and invincible.
    const left = this.sprite.x - ((GAME.maxHealth - 1) * PIP_SPACING) / 2;
    this.pips.forEach((pip, i) => {
      pip
        .setVisible(recovering)
        .setTexture(Tex.pip(i < this.health))
        .setPosition(left + i * PIP_SPACING, this.sprite.y - PIPS_ABOVE);
    });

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
    for (const pip of this.pips) pip.destroy();
    this.sprite.destroy();
  }
}

export default Player;
