import Phaser from "phaser";
import { SceneKeys, fadeIn, switchScene } from "./keys";
import { net } from "../net";
import Player from '../entities/Player';

export class GameScene extends Phaser.Scene {
  private player!: Player;
  private keys!: Record<string, Phaser.Input.Keyboard.Key>;

  constructor() {
    super(SceneKeys.Game);
  }

  create() {
    fadeIn(this);

    // The server decides when the game is over (host ends it, or too few
    // players are left). When our my_game row goes away, return to the lobby.
    const backToLobby = () => {
      if (net.synced && !net.game()) switchScene(this, SceneKeys.Lobby);
    };
    const off = net.onChange(backToLobby);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, off);
    backToLobby();

    // Esc: the host ends the game for everyone. Other players stay in; there
    // is no "leave game but stay in lobby" reducer yet.
    this.input.keyboard!.on("keydown-ESC", () => {
      if (net.isHost()) void net.call((c) => c.reducers.endGameEarly({}));
    });

    // Create a blue rectangle in the middle of the screen
    this.player = new Player("1", this.add.rectangle(400, 300, 50, 25, 0x3498db));

    // Register WASAD keyboard controls
    this.keys = this.input.keyboard!.addKeys("W, A, S, D, SPACE") as Record<
      string,
      Phaser.Input.Keyboard.Key
    >;
    // addKeys() captures these keys window-wide (preventDefault), and Phaser
    // does not release captures on shutdown, so without this you couldn't
    // type W/A/S/D or space into the lobby inputs after a game.
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () =>
      this.input.keyboard!.clearCaptures(),
    );
  }

  update(_time: number, delta: number) {
    const sprite = this.player.getSprite();
    const speed = this.player.getSpeed();
    const movement = speed * (delta / 1000);

    let x = 0;
    let y = 0;

    if (this.keys.W.isDown) y -= 1;
    if (this.keys.S.isDown) y += 1;
    if (this.keys.A.isDown) x -= 1;
    if (this.keys.D.isDown) x += 1;

    const direction = new Phaser.Math.Vector2(x,y);
    direction.normalize();

    sprite.x += direction.x * movement;
    sprite.y += direction.y * movement;

    // Prevent player from leaving the arena
    sprite.x = Phaser.Math.Clamp(sprite.x, 20, 780);
    sprite.y = Phaser.Math.Clamp(sprite.y, 20, 580);

    // Mouse aiming and player rotation
    const pointer = this.input.activePointer;
    const angle = Phaser.Math.Angle.Between(sprite.x, sprite.y, pointer.worldX, pointer.worldY);
    sprite.setRotation(angle);

    // Place bomb
    if (Phaser.Input.Keyboard.JustDown(this.keys.SPACE)) {
      const bomb = this.player.getAvailableBomb();
      if (bomb != null) {
        bomb.deploy(this, sprite.x, sprite.y);
        this.time.delayedCall(bomb.getFuseTime(), () => {
            bomb.explode(this);
        })
      }
    }
  }
}
