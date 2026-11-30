import Phaser from "phaser";
import {
  SceneKeys,
  addButton,
  fadeIn,
  onResize,
  sceneForGame,
  switchScene,
} from "./keys";
import { net } from "../net";
import { FONT, INK, addBackdrop, createAnims, preloadArt } from "./art";

// Shows the winner's name and a button back to the lobby.
//
// The server picks the winner (checkWin in the module) and saves the name on
// the game row. Every client still in the game sees that and comes here.
//
// TODO: once players can die, "1 player alive" should also win.
export class EndScene extends Phaser.Scene {
  constructor() {
    super(SceneKeys.End);
  }

  preload() {
    preloadArt(this);
  }

  create() {
    createAnims(this);
    fadeIn(this);
    addBackdrop(this);

    const winner = net.game()?.winnerName;
    const title = this.add
      .text(0, 0, winner === "" ? "Draw!" : winner ? `${winner} wins!` : "Game over", {
        fontFamily: FONT,
        fontStyle: "bold",
        fontSize: "96px",
        color: "#fff8ec",
        stroke: INK,
        strokeThickness: 12,
        shadow: { offsetX: 0, offsetY: 8, color: INK, fill: true, stroke: true },
      })
      .setOrigin(0.5);

    // Leave the finished game. The scene switches when the server has removed
    // us from it (see onChange); switching sooner would bounce us back here.
    let leaving = false;
    const lobby = addButton(this, 0, 0, "Lobby", async () => {
      if (leaving) return;
      leaving = true;
      const err = await net.call((c) => c.reducers.leaveGame({}));
      if (err) {
        console.warn("leaveGame:", err);
        leaving = false;
      }
    });

    onResize(this, (width, height) => {
      // Shrink long names to fit the window.
      title.setScale(Math.min(1, (width - 32) / title.width));
      title.setPosition(width / 2, height / 4);
      lobby.setPosition(width / 2, height / 4 + 130);
    });

    const onChange = () => {
      const scene = sceneForGame();
      if (net.synced && scene !== SceneKeys.End) switchScene(this, scene);
    };
    const off = net.onChange(onChange);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, off);
    onChange();
  }
}
