import Phaser from "phaser";
import { GAME } from "../shared/map";

/** The fields of a my_game_players row the client uses. */
export interface PlayerRow {
  x: number;
  y: number;
  speed: number;
  bombPower: number;
  maxBombs: number;
}

// A player in the arena. Stats (speed, bomb power, bomb count) come from the
// server, which raises them when powerups are picked up.
class Player {
  private id: string;
  private speed: number = GAME.playerSpeed;
  private maxBombs: number = GAME.maxBombs;
  private bombPower: number = GAME.bombPower;
  private sprite: Phaser.GameObjects.Rectangle;
  private isAlive: boolean = true;

  constructor(id: string, sprite: Phaser.GameObjects.Rectangle) {
    this.id = id;
    this.sprite = sprite;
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
    if (!isMe) this.sprite.setPosition(row.x, row.y);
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
