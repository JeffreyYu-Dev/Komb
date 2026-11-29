import Phaser from "phaser";
// Connect to SpacetimeDB right away, so lobby state is ready by the time the
// player clicks Play.
import "./net";
import { MenuScene } from "./scenes/MenuScene";
import { LobbyScene } from "./scenes/LobbyScene";
import { GameScene } from "./scenes/GameScene";
import { screen } from "./config";

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  backgroundColor: screen.backgroundColor,
  parent: "game",
  scale: {
    // The canvas always matches the size of #game (the whole window) and
    // follows it when the window is resized. Scenes read this.scale.width /
    // this.scale.height instead of assuming a fixed size.
    mode: Phaser.Scale.RESIZE,
  },
  // The first scene in the list starts automatically.
  scene: [MenuScene, LobbyScene, GameScene],
};

new Phaser.Game(config);
