import Phaser from "phaser";
import { SceneKeys, addButton, fadeIn, onResize, switchScene } from "./keys";
import { colors, fonts } from "../config";

export class MenuScene extends Phaser.Scene {
  constructor() {
    super(SceneKeys.Menu);
  }

  create() {
    fadeIn(this);

    const title = this.add
      .text(0, 0, "PopTag", {
        fontFamily: fonts.family,
        fontSize: fonts.title,
        color: colors.text,
      })
      .setOrigin(0.5);

    const play = addButton(this, 0, 0, "Play", () =>
      switchScene(this, SceneKeys.Lobby),
    );

    onResize(this, (width, height) => {
      title.setPosition(width / 2, height / 3);
      play.setPosition(width / 2, height / 2 + 40);
    });

    this.input.keyboard!.once("keydown-ENTER", () =>
      switchScene(this, SceneKeys.Lobby),
    );
  }
}
