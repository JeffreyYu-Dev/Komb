import Phaser from "phaser";
// Connect to SpacetimeDB right away, so lobby state is ready by the time the
// player clicks Play.
import "./net";
import { MenuScene } from "./scenes/MenuScene";
import { LobbyScene } from "./scenes/LobbyScene";
import { GameScene } from "./scenes/GameScene";
import { EndScene } from "./scenes/EndScene";

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  // Transparent, so the page's pattern shows around the framed arena.
  transparent: true,
  // Nearest-neighbour scaling keeps the pixel art crisp.
  pixelArt: true,
  roundPixels: true,
  parent: "game",
  scale: {
    // The canvas always matches the size of #game (the whole window) and
    // follows it when the window is resized. Scenes read this.scale.width /
    // this.scale.height instead of assuming a fixed size.
    mode: Phaser.Scale.RESIZE,
  },
  // The first scene in the list starts automatically.
  scene: [MenuScene, LobbyScene, GameScene, EndScene],
};

// Canvas text can't wait for a web font, so load the pixel font first (but
// don't hold the game up for long if it fails).
const fontReady = Promise.all([
  document.fonts.load('400 16px "Pixelify Sans"'),
  document.fonts.load('700 16px "Pixelify Sans"'),
]);
const timeout = new Promise((resolve) => setTimeout(resolve, 2000));
void Promise.race([fontReady, timeout])
  .catch(() => {})
  .then(() => new Phaser.Game(config));
