import Phaser from "phaser";
import { SceneKeys, fadeIn, switchScene } from "./keys";
import { net } from "../net";

export class GameScene extends Phaser.Scene {
  private player!: Phaser.GameObjects.Rectangle;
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
    this.player = this.add.rectangle(
      this.scale.width / 2,
      this.scale.height / 2,
      50,
      25,
      0x3498db,
    );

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
    const speed = 200;
    const movement = speed * (delta / 1000);

    let x = 0;
    let y = 0;

    if (this.keys.W.isDown) y -= 1;
    if (this.keys.S.isDown) y += 1;
    if (this.keys.A.isDown) x -= 1;
    if (this.keys.D.isDown) x += 1;

    const direction = new Phaser.Math.Vector2(x, y);
    direction.normalize();

    this.player.x += direction.x * movement;
    this.player.y += direction.y * movement;

    // Prevent player from leaving the arena (the visible screen, which can
    // change size when the window is resized)
    const { width, height } = this.scale;
    this.player.x = Phaser.Math.Clamp(this.player.x, 20, width - 20);
    this.player.y = Phaser.Math.Clamp(this.player.y, 20, height - 20);

    // Mouse aiming and player rotation
    const pointer = this.input.activePointer;
    const angle = Phaser.Math.Angle.Between(
      this.player.x,
      this.player.y,
      pointer.worldX,
      pointer.worldY,
    );
    this.player.setRotation(angle);

    // Place bomb
    if (Phaser.Input.Keyboard.JustDown(this.keys.SPACE)) {
      const bomb = this.add.circle(this.player.x, this.player.y, 10, 0xffffff);
      this.time.delayedCall(3000, () => {
        const explosion = this.add.circle(bomb.x, bomb.y, 20, 0xff0000);
        const explosionDistance = Phaser.Math.Distance.Between(
          this.player.x,
          this.player.y,
          explosion.x,
          explosion.y,
        );
        if (explosionDistance <= explosion.radius) {
          console.log("Player hit!");
        }
        bomb.destroy();
        this.time.delayedCall(500, () => {
          explosion.destroy();
        });
      });
    }
  }
}
