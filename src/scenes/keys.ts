import Phaser from "phaser";
import { colors, fonts, screen } from "../config";

// Scene keys in one place, so a typo is a compile error instead of a blank screen.
export const SceneKeys = {
  Menu: "MenuScene",
  Lobby: "LobbyScene",
  Game: "GameScene",
} as const;

export type SceneKey = (typeof SceneKeys)[keyof typeof SceneKeys];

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

// A simple clickable text button.
export function addButton(
  scene: Phaser.Scene,
  x: number,
  y: number,
  label: string,
  onClick: () => void,
) {
  const btn = scene.add
    .text(x, y, label, {
      fontFamily: fonts.family,
      fontSize: fonts.button,
      color: colors.text,
      backgroundColor: colors.button,
      padding: { x: 20, y: 10 },
    })
    .setOrigin(0.5)
    .setInteractive({ useHandCursor: true });

  btn.on("pointerover", () => btn.setBackgroundColor(colors.buttonHover));
  btn.on("pointerout", () => btn.setBackgroundColor(colors.button));
  btn.on("pointerup", onClick);
  return btn;
}
