import Phaser from "phaser";
import { screen } from "../config";
import { net } from "../net";
import { FONT, INK, Tex, type ButtonVariant } from "./art";

// Scene keys in one place, so a typo is a compile error instead of a blank screen.
export const SceneKeys = {
  Menu: "MenuScene",
  Lobby: "LobbyScene",
  Game: "GameScene",
  End: "EndScene",
} as const;

export type SceneKey = (typeof SceneKeys)[keyof typeof SceneKeys];

// The scene that matches the server's game state: no game, playing, or won.
// Lobby, Game and End all follow this, so every client switches together.
export function sceneForGame() {
  const game = net.game();
  if (!game) return SceneKeys.Lobby;
  return game.winnerName === undefined ? SceneKeys.Game : SceneKeys.End;
}

// Scenes currently fading out to another scene.
const leaving = new WeakSet<Phaser.Scene>();

// Fade out, then stop the current scene and start the target one.
// `data` is passed to the target scene's init(data) / create(data).
export function switchScene(from: Phaser.Scene, to: SceneKey, data?: object) {
  // Ignore extra clicks/key presses/server updates while already leaving.
  // (Not fadeEffect.isRunning: that is also true during the fade-in, and a
  // switch requested then, e.g. by a server update, would be lost.)
  if (leaving.has(from)) return;
  leaving.add(from);
  from.events.once(Phaser.Scenes.Events.SHUTDOWN, () => leaving.delete(from));

  from.input.enabled = false;
  // force = true: interrupt a fade-in that is still running.
  from.cameras.main.fade(screen.fadeMs, 0, 0, 0, true);
  from.cameras.main.once(Phaser.Cameras.Scene2D.Events.FADE_OUT_COMPLETE, () =>
    from.scene.start(to, data),
  );
}

// Call at the top of create() so every scene fades in.
export function fadeIn(scene: Phaser.Scene) {
  scene.cameras.main.fadeIn(screen.fadeMs, 0, 0, 0);
}

// Run `layout(width, height)` now and again whenever the window is resized.
// The listener is removed when the scene shuts down, so it doesn't pile up
// each time the scene is started again.
export function onResize(
  scene: Phaser.Scene,
  layout: (width: number, height: number) => void,
) {
  const handler = (size: Phaser.Structs.Size) =>
    layout(size.width, size.height);
  layout(scene.scale.width, scene.scale.height);
  scene.scale.on(Phaser.Scale.Events.RESIZE, handler);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () =>
    scene.scale.off(Phaser.Scale.Events.RESIZE, handler),
  );
}

// A chunky pixel-art button: a 9-slice sprite with the label drawn on top.
// The art has a 2px "depth" edge; pressing pushes the face (and label) down.
export function addButton(
  scene: Phaser.Scene,
  x: number,
  y: number,
  label: string,
  onClick: () => void,
  variant: ButtonVariant = "primary",
) {
  const width = Math.max(240, label.length * 22 + 72);
  const height = 66;
  // Slice sizes match the art: 12px sides and top, 15px bottom (depth edge).
  const bg = scene.add.nineslice(0, 0, Tex.button(variant, "normal"), undefined, width, height, 12, 12, 12, 15);
  const text = scene.add
    .text(0, 0, label, {
      fontFamily: FONT,
      fontStyle: "bold",
      fontSize: "30px",
      color: "#fff8ec",
      stroke: INK,
      strokeThickness: 6,
    })
    .setOrigin(0.5);
  const btn = scene.add.container(x, y, [bg, text]).setSize(width, height);
  btn.setInteractive({ useHandCursor: true });

  // Face centre of the art: 3px above the middle normally, 3px below pressed.
  const show = (state: "normal" | "hover" | "pressed") => {
    bg.setTexture(Tex.button(variant, state));
    bg.setSlices(width, height, 12, 12, 12, 15);
    text.setY(state === "pressed" ? 4 : -4);
  };
  show("normal");
  btn.on("pointerover", () => show("hover"));
  btn.on("pointerout", () => show("normal"));
  btn.on("pointerdown", () => show("pressed"));
  btn.on("pointerup", () => {
    show("hover");
    onClick();
  });
  return btn;
}
