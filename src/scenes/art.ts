import Phaser from "phaser";
import type { Identity } from "spacetimedb";
import { onResize } from "./keys";
import manifest from "../generated/pixel-art-manifest.json";

// Pixel art made by tools/pixel-art/generate.py, served from src/public.
// In-game art is drawn on a 24px grid at 2x; effects are pixelfx sheets.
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

/** Rows of a player sheet, top to bottom. */
export const DIRS = ["down", "left", "right", "up"] as const;
export type Dir = (typeof DIRS)[number];
/** Columns of a player sheet: two idle (breathing) frames, then four walk frames. */
const PLAYER_COLS = 6;
const PLAYER_FRAME = manifest.files.player_red;

/** Where the feet are, in px below a player sprite's position (its body centre). */
export const PLAYER_ORIGIN_Y = 0.55;
export const FEET_BELOW = PLAYER_FRAME.frameHeight * (1 - PLAYER_ORIGIN_Y) - 4;

/** Tileset frames after the three Tile ones: shaded and varied ground. */
export const GroundTile = {
  /** Variant 0..3 of plain ground. */
  plain: (v: number) => (v === 0 ? 0 : 3 + v),
  /** Variant 0..3 with the shadow of a block on the tile above. */
  shaded: (v: number) => (v === 0 ? 3 : 6 + v),
} as const;

/** Tileset frame for a wall, by which neighbours are walls too (N=1, E=2, S=4, W=8). */
export const wallTile = (mask: number) => 10 + mask;
export const WallSide = { N: 1, E: 2, S: 4, W: 8 } as const;

export type ButtonVariant = "primary" | "secondary" | "danger" | "neutral";

export type FxName = keyof typeof manifest.fx;

export const Tex = {
  tileset: "arena-tiles",
  background: "lobby-background",
  aim: "aim-arrow",
  pip: (full: boolean) => (full ? "pip-full" : "pip-empty"),
  player: (c: PlayerColor) => `player-${c}`,
  /** A knocked-down player: dizzy, stars circling. */
  hurt: (c: PlayerColor) => `hurt-${c}`,
  fx: (name: FxName) => `fx-${name}`,
  button: (v: ButtonVariant, state: "normal" | "hover" | "pressed") =>
    `button-${v}-${state}`,
} as const;

export const Anim = {
  walk: (c: PlayerColor, d: Dir) => `${c}-walk-${d}`,
  idle: (c: PlayerColor, d: Dir) => `${c}-idle-${d}`,
  hurt: (c: PlayerColor) => `${c}-hurt`,
  fx: (name: FxName) => `fx-${name}`,
} as const;

/** First frame of a direction's row: the idle pose. */
export const idleFrame = (d: Dir) => DIRS.indexOf(d) * PLAYER_COLS;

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
    if (!scene.textures.exists(key)) scene.load.image(key, path);
  };
  const sheet = (key: string, path: string, frameWidth: number, frameHeight: number) => {
    if (!scene.textures.exists(key)) {
      scene.load.spritesheet(key, path, { frameWidth, frameHeight });
    }
  };
  const f = manifest.files;

  image(Tex.tileset, f.tileset.path);
  image(Tex.background, f.lobby_background.path);
  image(Tex.aim, f.aim.path);
  image(Tex.pip(true), f.pip_full.path);
  image(Tex.pip(false), f.pip_empty.path);
  for (const c of PLAYER_COLORS) {
    const p = f[`player_${c}`];
    sheet(Tex.player(c), p.path, p.frameWidth, p.frameHeight);
    const hurt = f[`hurt_${c}`];
    sheet(Tex.hurt(c), hurt.path, hurt.frameWidth, hurt.frameHeight);
  }
  for (const [name, fx] of Object.entries(manifest.fx)) {
    sheet(Tex.fx(name as FxName), fx.path, fx.frameWidth, fx.frameHeight);
  }
  for (const v of ["primary", "secondary", "danger", "neutral"] as const) {
    for (const s of ["normal", "hover", "pressed"] as const) {
      image(Tex.button(v, s), f[`button_${v}_${s}`].path);
    }
  }
}

/** Create the animations once (they are global, like textures). */
export function createAnims(scene: Phaser.Scene) {
  const anims = scene.anims;
  const make = (key: string, tex: string, start: number, end: number, frameRate: number, repeat: number) => {
    if (anims.exists(key)) return;
    anims.create({ key, frames: anims.generateFrameNumbers(tex, { start, end }), frameRate, repeat });
  };
  for (const c of PLAYER_COLORS) {
    DIRS.forEach((d, row) => {
      const first = row * PLAYER_COLS;
      make(Anim.idle(c, d), Tex.player(c), first, first + 1, 2.5, -1);
      make(Anim.walk(c, d), Tex.player(c), first + 2, first + 5, 10, -1);
    });
    make(Anim.hurt(c), Tex.hurt(c), 0, manifest.files[`hurt_${c}`].frames - 1, 8, -1);
  }
  for (const [name, fx] of Object.entries(manifest.fx)) {
    const n = name as FxName;
    make(Anim.fx(n), Tex.fx(n), 0, fx.frames - 1, fx.fps, fx.loop ? -1 : 0);
  }
}

/**
 * Play a pixelfx effect with its anchor at (x, y). One-shots remove
 * themselves when done; loops keep playing until you destroy them.
 */
export function playFx(
  scene: Phaser.Scene,
  name: FxName,
  x: number,
  y: number,
  opts: { depth?: number; flipX?: boolean; delay?: number } = {},
) {
  const fx = manifest.fx[name];
  const sprite = scene.add
    .sprite(x, y, Tex.fx(name), 0)
    .setOrigin(opts.flipX ? 1 - fx.originX : fx.originX, fx.originY)
    .setFlipX(!!opts.flipX)
    .setDepth(opts.depth ?? 3);
  sprite.play({ key: Anim.fx(name), delay: opts.delay ?? 0 });
  if (opts.delay) sprite.setVisible(false).once(Phaser.Animations.Events.ANIMATION_START, () => sprite.setVisible(true));
  if (!fx.loop) {
    sprite.once(Phaser.Animations.Events.ANIMATION_COMPLETE, () => sprite.destroy());
  }
  return sprite;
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
