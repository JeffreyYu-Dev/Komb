import Phaser from "phaser";
import type { Identity } from "spacetimedb";
import { SceneKeys, fadeIn, onResize, switchScene } from "./keys";
import { net } from "../net";
import Bomb from "../entities/Bomb";
import Player from "../entities/Player";
import {
  COLS,
  GAME,
  MAP,
  MAP_H,
  MAP_W,
  PowerUp,
  ROWS,
  TILE,
  Tile,
  boxKey,
  tileCenter,
} from "../shared/map";
import {
  circleFits,
  solidWith,
  type IsSolid,
} from "../shared/physics";
import {
  ART_BASE,
  FEET_BELOW,
  GroundTile,
  PLAYER_ORIGIN_Y,
  WallSide,
  Tex,
  createAnims,
  playFx,
  playerColor,
  preloadArt,
  wallTile,
} from "./art";
import { h } from "../ui/dom";

/** Which pickup / collect effects each power-up kind uses. */
const POWERUP_FX = {
  [PowerUp.BiggerRadius]: "radius",
  [PowerUp.Speed]: "speed",
  [PowerUp.MoreBombs]: "bombs",
} as const;
type PowerupFx = (typeof POWERUP_FX)[keyof typeof POWERUP_FX];

const MOVE_SEND_MS = 50;

export class GameScene extends Phaser.Scene {
  private keys!: Record<string, Phaser.Input.Keyboard.Key>;
  private layer!: Phaser.Tilemaps.TilemapLayer | Phaser.Tilemaps.TilemapGPULayer;

  private players = new Map<string, Player>();
  private me: Player | null = null;
  private bombs = new Map<bigint, Bomb>();
  private powerups = new Map<bigint, { sprite: Phaser.GameObjects.Sprite; kind: PowerupFx }>();
  private ui: {
    frame: HTMLElement;
    players: HTMLElement;
    count: HTMLElement;
    stats: Record<"bombs" | "radius" | "speed", HTMLElement>;
  } | null = null;

  // Boxes the server says are still standing ("col,row").
  private boxes = new Set<string>();
  private isSolid: IsSolid = solidWith(this.boxes);

  private lastSent = { x: NaN, y: NaN, at: 0 };

  constructor() {
    super(SceneKeys.Game);
  }

  preload() {
    preloadArt(this);
  }

  create() {
    createAnims(this);
    fadeIn(this);
    this.cameras.main.setBackgroundColor("#2e2340");

    // A scene instance is reused when a new game starts; reset its state.
    this.players.clear();
    this.me = null;
    this.bombs.clear();
    this.powerups.clear();
    this.boxes = new Set();
    this.isSolid = solidWith(this.boxes);
    this.lastSent = { x: NaN, y: NaN, at: 0 };

    this.createTilemap();
    this.createLayout();

    // Fit the arena into the space left of the sidebar and above the bar,
    // and put the frame around it.
    onResize(this, (w, h) => this.layout(w, h));

    // The server decides when the game is over (host ends it, or too few
    // players are left). When our my_game row goes away, return to the lobby.
    const onChange = () => {
      if (net.synced && !net.game()) {
        switchScene(this, SceneKeys.Lobby);
        return;
      }
      this.syncFromServer();
    };
    const off = net.onChange(onChange);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, off);
    onChange();

    // WASD to move, Space to drop a bomb, E to kick the nearest bomb.
    this.keys = this.input.keyboard!.addKeys("W,A,S,D,E,SPACE") as Record<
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

  // ---------- map ----------

  private createTilemap() {
    // tileset.png holds ground, wall, box in Tile order, then shaded and
    // varied ground. Boxes start hidden; syncBoxes() shows the ones the
    // server has.
    const data = MAP.map((cells, row) =>
      cells.map((t, col) => (t === Tile.Wall ? this.wallTileAt(col, row) : this.groundTile(col, row))),
    );
    const map = this.make.tilemap({ data, tileWidth: TILE, tileHeight: TILE });
    const tileset = map.addTilesetImage(Tex.tileset)!;
    this.layer = map.createLayer(0, tileset, 0, 0)!;
  }

  /**
   * The ground frame for a cell: one of four grass variants, picked by
   * position, shaded when a wall or crate stands on the tile above.
   */
  private groundTile(col: number, row: number) {
    const v = (col * 7 + row * 13) % 4;
    const above = row > 0 && (MAP[row - 1][col] === Tile.Wall || this.boxes.has(boxKey(col, row - 1)));
    return above ? GroundTile.shaded(v) : GroundTile.plain(v);
  }

  /** The connected wall frame for a wall cell: joins every neighbouring wall. */
  private wallTileAt(col: number, row: number) {
    const wall = (c: number, r: number) =>
      r >= 0 && c >= 0 && r < ROWS && c < COLS && MAP[r][c] === Tile.Wall;
    let mask = 0;
    if (wall(col, row - 1)) mask |= WallSide.N;
    if (wall(col + 1, row)) mask |= WallSide.E;
    if (wall(col, row + 1)) mask |= WallSide.S;
    if (wall(col - 1, row)) mask |= WallSide.W;
    return wallTile(mask);
  }

  // ---------- layout: framed arena, player sidebar, abilities bar ----------

  private createLayout() {
    const btn = (variant: string, iconName: string, label: string, onClick: () => void) =>
      h(
        "button",
        { class: `px-btn px-btn-${variant} px-btn-sm flex-1`, on: { click: onClick } },
        h("img", { src: `${ART_BASE}ui/icon_${iconName}.png`, alt: "" }),
        label,
      );
    const stat = (kind: string, label: string, value: HTMLElement) =>
      h(
        "div",
        { class: "flex items-center gap-1.5", title: label },
        h("img", { src: `${ART_BASE}ui/hud_${kind}.png`, alt: label, class: "pixelated size-11" }),
        value,
      );
    const val = () => h("span", { class: "min-w-4 text-2xl font-bold" });
    const stats = { bombs: val(), radius: val(), speed: val() };
    const kickKey = val();
    kickKey.textContent = "E";

    const frame = h("div", { class: "px-frame pointer-events-none absolute" });
    const count = h("span", { class: "text-sm font-bold text-muted" });
    const players = h("ul", { class: "space-y-2" });

    const exit = btn("danger", "exit", "Exit", async () => {
      // Leave the match but stay in the lobby; the scene switches back to the
      // lobby when the server drops our my_game row.
      exit.disabled = true;
      const err = await net.call((c) => c.reducers.leaveGame({}));
      if (err) {
        console.warn("leaveGame:", err);
        exit.disabled = false;
      }
    });
    const home = btn("secondary", "home", "Home", () => {
      // Switch first: leaving the lobby also ends our game, which would
      // otherwise send us to the lobby screen.
      switchScene(this, SceneKeys.Menu);
      void net.call((c) => c.reducers.leaveLobby({}));
    });

    const sidebar = h(
      "aside",
      { class: "px-panel pointer-events-auto absolute top-3.5 right-3.5 bottom-3.5 flex w-[300px] flex-col px-2 py-1 text-ink" },
      h(
        "div",
        { class: "mb-3 flex items-baseline justify-between border-b-[3px] border-parchment-dark pb-2" },
        h("h2", { class: "text-2xl font-bold" }, "Players"),
        count,
      ),
      players,
      h("div", { class: "flex-1" }),
      h("div", { class: "flex gap-2 border-t-[3px] border-parchment-dark pt-3" }, home, exit),
    );

    const bar = h(
      "div",
      { class: "px-panel pointer-events-auto absolute bottom-3.5 left-3.5 right-[328px] flex h-[96px] items-center gap-6 px-3 text-ink" },
      h("span", { class: "text-lg font-bold text-muted uppercase" }, "Abilities"),
      stat("bombs", "Bombs you can place at once", stats.bombs),
      stat("radius", "Blast reach", stats.radius),
      stat("speed", "Speed", stats.speed),
      stat("kick", "Kick a bomb: E", kickKey),
      h(
        "p",
        { class: "ml-auto text-right text-sm leading-snug text-muted" },
        "WASD move · Mouse aim",
        h("br", {}),
        "Space bomb · E kick",
      ),
    );

    const root = h("div", { class: "absolute inset-0" }, frame, sidebar, bar);
    document.getElementById("ui")!.append(root);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => root.remove());
    this.ui = { frame, players, count, stats };
  }

  /** Size the arena camera to fit the free space, and frame it. */
  private layout(w: number, h: number) {
    // Space taken by the sidebar (300 + gaps), the bar (96 + gaps) and the
    // frame's own border (18 sides and top, 24 bottom).
    const GAP = 14, SIDEBAR = 300, BAR = 96, F = { side: 18, top: 18, bottom: 24 };
    const availW = w - SIDEBAR - 3 * GAP - 2 * F.side;
    const availH = h - BAR - 3 * GAP - F.top - F.bottom;
    const zoom = Phaser.Math.Clamp(Math.min(availW / MAP_W, availH / MAP_H), 0.25, 3);
    const vw = Math.round(MAP_W * zoom), vh = Math.round(MAP_H * zoom);
    const vx = Math.round(GAP + F.side + (availW - vw) / 2);
    const vy = Math.round(GAP + F.top + (availH - vh) / 2);

    const cam = this.cameras.main;
    cam.setViewport(vx, vy, vw, vh);
    cam.setZoom(zoom);
    cam.centerOn(MAP_W / 2, MAP_H / 2);

    if (this.ui) {
      Object.assign(this.ui.frame.style, {
        left: `${vx - F.side}px`,
        top: `${vy - F.top}px`,
        width: `${vw + 2 * F.side}px`,
        height: `${vh + F.top + F.bottom}px`,
      });
    }
  }

  /** Refresh the player list and your ability numbers. */
  private updateLayout() {
    if (!this.ui) return;
    const members = net.members();
    const rows = net.gamePlayers();
    this.ui.count.textContent = `${rows.length} playing`;

    const statIcon = (kind: string, value: number | string) =>
      h(
        "span",
        { class: "flex items-center gap-0.5" },
        h("img", { src: `${ART_BASE}ui/hud_${kind}.png`, alt: "", class: "pixelated size-[22px]" }),
        String(value),
      );
    const speedLevel = (speed: number) => Math.round((speed - GAME.playerSpeed) / GAME.speedStep) + 1;

    // in join order, so the list matches player colours
    const order = (id: Identity) => {
      const i = members.findIndex((m) => m.id.isEqual(id));
      return i < 0 ? 99 : i;
    };
    this.ui.players.replaceChildren(
      ...[...rows].sort((a, b) => order(a.id) - order(b.id)).map((row) => {
        const m = members.find((mm) => mm.id.isEqual(row.id));
        const isMe = net.isMe(row.id);
        const color = playerColor(row.id, members);
        return h(
          "li",
          {
            class: `flex items-center gap-2 border-[3px] border-ink px-1.5 py-1 shadow-[inset_0_-3px_0_var(--color-parchment-dark)] ${
              isMe ? "bg-parchment-light" : "bg-parchment"
            }`,
          },
          h("img", {
            src: `${ART_BASE}players/portrait_${color}.png`,
            alt: color,
            class: `pixelated size-14 shrink-0 ${m && !m.online ? "opacity-40 grayscale" : ""}`,
          }),
          h(
            "div",
            { class: "min-w-0 flex-1" },
            h(
              "div",
              { class: "flex items-center gap-1 font-bold" },
              h("span", { class: "truncate" }, m?.username ?? "Player"),
              isMe && h("span", { class: "shrink-0 font-normal text-muted" }, "(you)"),
              m?.isHost && h("img", { src: `${ART_BASE}ui/icon_crown.png`, alt: "Host", title: "Host", class: "pixelated size-5" }),
            ),
            h(
              "div",
              { class: "mt-0.5 flex gap-2.5 text-sm font-bold" },
              statIcon("bombs", row.maxBombs),
              statIcon("radius", row.bombPower),
              statIcon("speed", speedLevel(row.speed)),
            ),
          ),
        );
      }),
    );

    if (this.me) {
      this.ui.stats.bombs.textContent = String(this.me.getMaxBomb());
      this.ui.stats.radius.textContent = String(this.me.getBombPower());
      this.ui.stats.speed.textContent = String(speedLevel(this.me.getSpeed()));
    }
  }

  // ---------- server state -> scene ----------

  private syncFromServer() {
    this.syncBoxes();
    this.syncPowerups();
    this.syncPlayers();
    this.syncBombs();
    this.updateLayout();
  }

  private syncBoxes() {
    this.boxes = new Set(net.boxes().map((b) => boxKey(b.col, b.row)));
    this.isSolid = solidWith(this.boxes);
    // Crates, and the shadows they cast on the tile below, follow the server.
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        if (MAP[row][col] === Tile.Wall) continue;
        const want = this.boxes.has(boxKey(col, row)) ? Tile.Box : this.groundTile(col, row);
        const had = this.layer.getTileAt(col, row)?.index;
        if (had === want) continue;
        this.layer.putTileAt(want, col, row);
        if (had === Tile.Box) this.breakBox(col, row);
      }
    }
  }

  /** Play the crate splintering where a box was just destroyed. */
  private breakBox(col: number, row: number) {
    const { x, y } = tileCenter(col, row);
    playFx(this, "crate_break", x, y, { depth: 1.5 });
  }

  private syncPowerups() {
    const seen = new Set<bigint>();
    for (const p of net.powerups()) {
      seen.add(p.id);
      if (this.powerups.has(p.id)) continue;
      const { x, y } = tileCenter(p.col, p.row);
      const kind = POWERUP_FX[p.kind as keyof typeof POWERUP_FX] ?? "radius";
      // Wait for the crate to finish splintering before the token appears.
      const sprite = playFx(this, `pickup_${kind}`, x, y, { depth: 1, delay: 250 });
      this.powerups.set(p.id, { sprite, kind });
    }
    for (const [id, { sprite, kind }] of this.powerups) {
      if (seen.has(id)) continue;
      if (net.game()) playFx(this, `collect_${kind}`, sprite.x, sprite.y, { depth: 4 });
      sprite.destroy();
      this.powerups.delete(id);
    }
  }

  private syncPlayers() {
    const seen = new Set<string>();
    const members = net.members();
    for (const row of net.gamePlayers()) {
      const id = row.id.toHexString();
      const isMe = net.isMe(row.id);
      seen.add(id);
      let player = this.players.get(id);
      if (!player) {
        const color = playerColor(row.id, members);
        // Origin a little below centre so the body, not the feet, sits on
        // the collision circle.
        const sprite = this.add
          .sprite(row.x, row.y, Tex.player(color), 0)
          .setOrigin(0.5, PLAYER_ORIGIN_Y)
          .setDepth(2)
          .setAlpha(0);
        player = new Player(id, sprite, color);
        // Beam in: the player appears as the light lands.
        playFx(this, `spawn_${color}`, row.x, row.y + FEET_BELOW, { depth: 3 });
        this.tweens.add({ targets: sprite, alpha: 1, delay: 90, duration: 220 });
        this.players.set(id, player);
        if (isMe) {
          this.me = player;
          player.enableAim();
        }
      }
      player.sync(row, isMe);
    }
    for (const [id, player] of this.players) {
      if (seen.has(id)) continue;
      player.destroy();
      this.players.delete(id);
      if (player === this.me) this.me = null;
    }
  }

  private syncBombs() {
    const seen = new Set<bigint>();
    for (const row of net.bombs()) {
      seen.add(row.id);
      const bomb = this.bombs.get(row.id);
      if (bomb) bomb.setRow(row);
      else this.bombs.set(row.id, new Bomb(this, row));
    }
    for (const [id, bomb] of this.bombs) {
      if (seen.has(id)) continue;
      // The server exploded it before our timer did (our clock estimate runs
      // a little behind): show the blast now.
      if (bomb.getIsActive() && net.game()) this.explode(bomb);
      bomb.destroy();
      this.bombs.delete(id);
    }
  }

  // ---------- gameplay ----------

  private explode(bomb: Bomb) {
    const result = bomb.explode(this, this.isSolid, (c, r) =>
      this.boxes.has(boxKey(c, r)),
    );
    if (!result || !this.me) return;

    // The server breaks the boxes; we only check whether we got caught.
    const sprite = this.me.getSprite();
    const col = Math.floor(sprite.x / TILE);
    const row = Math.floor(sprite.y / TILE);
    if (result.cells.some(([c, r]) => c === col && r === row)) {
      this.me.hit(this);
    }
  }

  private kickNearestBomb() {
    if (!this.me) return;
    const { x, y } = this.me.getSprite();
    const now = net.serverNowMicros();
    const reach = GAME.playerRadius + GAME.bombRadius + GAME.kickReach;

    let best: { id: bigint; dist: number } | null = null;
    for (const bomb of this.bombs.values()) {
      if (!bomb.getIsActive()) continue;
      const p = bomb.position(now, this.isSolid);
      const dist = Math.hypot(p.x - x, p.y - y);
      if (dist <= reach && (!best || dist < best.dist)) {
        best = { id: bomb.getId(), dist };
      }
    }
    if (!best) return;
    const bombId = best.id;
    void net.call((c) =>
      c.reducers.kickBomb({ bombId, power: GAME.kickSpeed }),
    );
  }

  private moveMe(delta: number) {
    const sprite = this.me!.getSprite();
    let dx = 0;
    let dy = 0;
    if (this.keys.W.isDown) dy -= 1;
    if (this.keys.S.isDown) dy += 1;
    if (this.keys.A.isDown) dx -= 1;
    if (this.keys.D.isDown) dx += 1;

    const dir = new Phaser.Math.Vector2(dx, dy).normalize();
    const step = this.me!.getSpeed() * (delta / 1000);
    const r = GAME.playerRadius;

    // One axis at a time, so you slide along walls instead of sticking.
    const before = { x: sprite.x, y: sprite.y };
    const nx = sprite.x + dir.x * step;
    if (dir.x && circleFits(nx, sprite.y, r, this.isSolid)) sprite.x = nx;
    const ny = sprite.y + dir.y * step;
    if (dir.y && circleFits(sprite.x, ny, r, this.isSolid)) sprite.y = ny;

    // Face the mouse (the walk cycle plays whichever way we face).
    const pointer = this.input.activePointer;
    pointer.updateWorldPoint(this.cameras.main);
    this.me!.aimAt(
      Phaser.Math.Angle.Between(sprite.x, sprite.y, pointer.worldX, pointer.worldY),
    );
    if (sprite.x !== before.x || sprite.y !== before.y) {
      this.me!.stepped(this.time.now);
    }

    // Tell the server where we are, a few times a second at most.
    const now = this.time.now;
    const moved = sprite.x !== this.lastSent.x || sprite.y !== this.lastSent.y;
    if (moved && now - this.lastSent.at >= MOVE_SEND_MS) {
      this.lastSent = { x: sprite.x, y: sprite.y, at: now };
      const { x, y } = sprite;
      void net.call((c) => c.reducers.movePlayer({ x, y }));
    }
  }

  update(time: number, delta: number) {
    if (this.me) {
      this.moveMe(delta);
      if (Phaser.Input.Keyboard.JustDown(this.keys.SPACE)) {
        void net.call((c) => c.reducers.placeBomb({}));
      }
      if (Phaser.Input.Keyboard.JustDown(this.keys.E)) {
        this.kickNearestBomb();
      }
    }

    for (const player of this.players.values()) player.update(time);

    const now = net.serverNowMicros();
    for (const bomb of this.bombs.values()) {
      if (bomb.update(now, this.isSolid)) this.explode(bomb);
    }
  }
}
