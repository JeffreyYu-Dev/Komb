import Phaser from "phaser";
import type { Identity } from "spacetimedb";
import { onResize } from "./keys";

// Pixel art made by tools/pixel-art/generate.py, served from src/public.
export const ART_BASE = "assets/pixel-art/";

export const FONT = '"Pixelify Sans", monospace';
export const INK = "#1b1426";

/** Player colours in join order: the first player to join is red, and so on. */
export const PLAYER_COLORS = ["red", "blue", "green", "yellow"] as const;
export type PlayerColor = (typeof PLAYER_COLORS)[number];

/** Each colour's body tint, for things drawn in a player's colour. */
export const PLAYER_TINTS: Record<PlayerColor, number> = {
  red: 0xff8467,
  blue: 0x74b6ff,
  green: 0x8ee375,
  yellow: 0xffe789,
};

/** Rows of a player sheet, top to bottom. Each row has 4 walk frames. */
export const DIRS = ["down", "left", "right", "up"] as const;
export type Dir = (typeof DIRS)[number];

export type ButtonVariant = "primary" | "secondary" | "danger" | "neutral";

export const Tex = {
  tileset: "arena-tiles",
  boxBreak: "box-break",
  background: "lobby-background",
  // The play triangle doubles as the aim arrow (white, so it takes a tint).
  aim: "aim-arrow",
  player: (c: PlayerColor) => `player-${c}`,
  button: (v: ButtonVariant, state: "normal" | "hover" | "pressed") =>
    `button-${v}-${state}`,
} as const;

export const Anim = {
  walk: (c: PlayerColor, d: Dir) => `${c}-walk-${d}`,
  boxBreak: "box-break",
} as const;

/** First frame of a direction's row: the idle pose. */
export const idleFrame = (d: Dir) => DIRS.indexOf(d) * 4;

/** Colour for a player: their place in the lobby's join order. */
export function playerColor(
  id: Identity,
  members: readonly { id: Identity }[],
): PlayerColor {
  let i = members.findIndex((m) => m.id.isEqual(id));
  // Not in the member list (shouldn't happen): pick one from the identity.
  if (i < 0) i = parseInt(id.toHexString().slice(-4), 16);
  return PLAYER_COLORS[i % PLAYER_COLORS.length];
}

/** Queue every texture. Textures are global, so later scenes skip them. */
export function preloadArt(scene: Phaser.Scene) {
  const image = (key: string, path: string) => {
    if (!scene.textures.exists(key)) scene.load.image(key, ART_BASE + path);
  };
  const sheet = (key: string, path: string) => {
    if (!scene.textures.exists(key)) {
      scene.load.spritesheet(key, ART_BASE + path, {
        frameWidth: 48,
        frameHeight: 48,
      });
    }
  };

  image(Tex.tileset, "tiles/tileset.png");
  sheet(Tex.boxBreak, "tiles/box_break.png");
  image(Tex.background, "lobby/background.png");
  image(Tex.aim, "ui/icon_play.png");
  for (const c of PLAYER_COLORS) sheet(Tex.player(c), `players/player_${c}.png`);
  for (const v of ["primary", "secondary", "danger", "neutral"] as const) {
    for (const s of ["normal", "hover", "pressed"] as const) {
      image(Tex.button(v, s), `ui/button_${v}_${s}.png`);
    }
  }
}

/** Create the animations once (they are global, like textures). */
export function createAnims(scene: Phaser.Scene) {
  const anims = scene.anims;
  for (const c of PLAYER_COLORS) {
    DIRS.forEach((d, row) => {
      const key = Anim.walk(c, d);
      if (anims.exists(key)) return;
      anims.create({
        key,
        frames: anims.generateFrameNumbers(Tex.player(c), {
          start: row * 4,
          end: row * 4 + 3,
        }),
        frameRate: 8,
        repeat: -1,
      });
    });
  }
  if (!anims.exists(Anim.boxBreak)) {
    anims.create({
      key: Anim.boxBreak,
      frames: anims.generateFrameNumbers(Tex.boxBreak, { start: 0, end: 3 }),
      frameRate: 16,
    });
  }
}

/** The lobby backdrop, scaled to cover the window. */
export function addBackdrop(scene: Phaser.Scene) {
  const bg = scene.add.image(0, 0, Tex.background).setDepth(-10);
  onResize(scene, (w, h) => {
    bg.setPosition(w / 2, h / 2);
    bg.setScale(Math.max(w / bg.width, h / bg.height));
  });
  return bg;
}
