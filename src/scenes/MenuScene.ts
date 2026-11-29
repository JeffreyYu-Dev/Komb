import Phaser from "phaser";
import { SceneKeys, addButton, fadeIn, onResize, switchScene } from "./keys";
import { FONT, INK, addBackdrop, createAnims, preloadArt } from "./art";

export class MenuScene extends Phaser.Scene {
  constructor() {
    super(SceneKeys.Menu);
  }

  // The menu is the first scene, so it loads the art every scene uses.
  preload() {
    preloadArt(this);
  }

  create() {
    createAnims(this);
    fadeIn(this);
    addBackdrop(this);

    const title = this.add
      .text(0, 0, "PopTag", {
        fontFamily: FONT,
        fontStyle: "bold",
        fontSize: "96px",
        color: "#fff8ec",
        stroke: INK,
        strokeThickness: 12,
        shadow: { offsetX: 0, offsetY: 8, color: INK, fill: true, stroke: true },
      })
      .setOrigin(0.5);

    const play = addButton(this, 0, 0, "Play", () =>
      switchScene(this, SceneKeys.Lobby),
    );

    onResize(this, (width, height) => {
      title.setPosition(width / 2, height / 4);
      play.setPosition(width / 2, height / 4 + 130);
    });

    this.input.keyboard!.once("keydown-ENTER", () =>
      switchScene(this, SceneKeys.Lobby),
    );
  }
}
