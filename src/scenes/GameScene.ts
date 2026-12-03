import Phaser from "phaser";
import type { Identity } from "spacetimedb";
import {
  SceneKeys,
  fadeIn,
  onResize,
  sceneForGame,
  switchScene,
} from "./keys";
import { net } from "../net";
import Bomb from "../entities/Bomb";
import Player from "../entities/Player";
import { REST_NUDGE } from "../entities/RemoteMotion";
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
  movePlayerCircle,
  isInKickCone,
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

/** Which pickup / collect effects each power-up kind uses (by the stat it raises). */
const POWERUP_FX = {
  [PowerUp.BiggerRadius]: "radius",
  [PowerUp.RollerSkates]: "speed",
  [PowerUp.WaterBalloon]: "bombs",
  [PowerUp.UltraBalloon]: "radius",
  [PowerUp.IceSkates]: "speed",
} as const;
type PowerupFx = (typeof POWERUP_FX)[keyof typeof POWERUP_FX];

const MOVE_SEND_MS = 10;
/** How long the final knockout plays before the results come up. */
const RESULTS_DELAY_MS = 1200;
/** Number keys for power settings 1, 2 and 3 (Phaser's key names). */
const POWER_KEYS = ["ONE", "TWO", "THREE"] as const;
const KICK_REACH = GAME.playerRadius + GAME.bombRadius + GAME.kickReach;

// Kick debugging: draws the facing and kick directions and logs each kick.
// Yellow = the way you face (aimAngle). Red = where the bomb would go if you
// kicked now (bomb -> cursor). Green = the last kick actually sent.
const DEBUG_KICK = false;
const DEBUG_LINE = 120; // px
const DEBUG_LAST_KICK_MS = 1500;

export class GameScene extends Phaser.Scene {
  private keys!: Record<string, Phaser.Input.Keyboard.Key>;
  private layer!: Phaser.Tilemaps.TilemapLayer | Phaser.Tilemaps.TilemapGPULayer;
  private kickZone!: Phaser.GameObjects.Graphics;
  private debug!: Phaser.GameObjects.Graphics;
  private debugText!: Phaser.GameObjects.Text;
  private lastKick: {
    x: number;
    y: number;
    dirX: number;
    dirY: number;
    at: number;
    result: string;
  } | null = null;

  private players = new Map<string, Player>();
  private me: Player | null = null;
  private bombs = new Map<bigint, Bomb>();
  private powerups = new Map<bigint, { sprite: Phaser.GameObjects.Sprite; kind: PowerupFx }>();
  private ui: {
    frame: HTMLElement;
    sidebar: HTMLElement;
    bar: HTMLElement;
    players: HTMLElement;
    count: HTMLElement;
    out: HTMLElement;
    countdown: HTMLElement;
    stats: Record<"bombs" | "radius" | "speed", HTMLElement>;
  } | null = null;

  // Set once the server has picked a winner: controls stop and the results
  // panel comes up over the arena.
  private finished = false;

  // Boxes the server says are still standing ("col,row").
  private boxes = new Set<string>();
  private isSolid: IsSolid = solidWith(this.boxes);

  // `resting`: we have told the others that we stopped there.
  private lastSent = { x: NaN, y: NaN, at: 0, resting: false };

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
    this.lastSent = { x: NaN, y: NaN, at: 0, resting: false };
    this.finished = false;

    this.createTilemap();
    this.lastKick = null;
    this.debug = this.add.graphics().setDepth(5).setVisible(DEBUG_KICK);
    this.debugText = this.add
      .text(0, 0, "", {
        fontFamily: "monospace",
        fontSize: "12px",
        color: "#ffff66",
        backgroundColor: "#000000aa",
        padding: { x: 4, y: 2 },
      })
      .setOrigin(0.5, 1)
      .setDepth(5)
      .setVisible(DEBUG_KICK);
    this.kickZone = this.add.graphics().setDepth(1).setVisible(false);
    // Bombs inside this wedge (towards the cursor) can be kicked.
    this.kickZone.fillStyle(0x74d9ff, 0.16);
    this.kickZone.beginPath();
    this.kickZone.moveTo(0, 0);
    this.kickZone.arc(0, 0, KICK_REACH, -GAME.kickHalfAngle, GAME.kickHalfAngle);
    this.kickZone.closePath();
    this.kickZone.fillPath();
    this.kickZone.lineStyle(1, 0x74d9ff, 0.5);
    this.kickZone.strokePath();
    this.createLayout();

    // Fit the arena into the space left of the sidebar and above the bar,
    // and put the frame around it.
    onResize(this, (w, h) => this.layout(w, h));

    // The server decides when the game is over. If someone won, show the
    // results over the arena; if our my_game row is gone (we left, or the
    // host ended the game), go back to the lobby.
    const onChange = () => {
      const scene = sceneForGame();
      if (net.synced && scene !== SceneKeys.Game) {
        switchScene(this, scene);
        return;
      }
      this.syncFromServer();
      const game = net.game();
      if (game && game.winnerName !== undefined && !this.finished) {
        this.finish(game.winnerName);
      }
    };
    const off = net.onChange(onChange);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, off);
    onChange();

    // WASD to move, Space to drop a bomb, E to kick a bomb in front of you,
    // 1-3 to pick the power setting.
    this.keys = this.input.keyboard!.addKeys("W,A,S,D,E,SPACE,ONE,TWO,THREE") as Record<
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
    // Past the edges: the same grass, dimmed, with a line marking the bounds.
    // (Nothing out there is playable: off-map counts as wall.)
    const tex = this.textures.get(Tex.tileset);
    if (!tex.has("ground-field")) tex.add("ground-field", 0, 0, 0, TILE, TILE);
    this.add
      .tileSprite(MAP_W / 2, MAP_H / 2, MAP_W * 5, MAP_H * 5, Tex.tileset, "ground-field")
      .setTint(0x6c6a88)
      .setDepth(-2);
    this.add
      .rectangle(MAP_W / 2, MAP_H / 2, MAP_W + 6, MAP_H + 6)
      .setStrokeStyle(6, 0x1b1426, 0.85)
      .setDepth(-1);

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
    const stat = (kind: string, label: string, value?: HTMLElement) =>
      h(
        "div",
        { class: "flex items-center gap-1.5" },
        h("img", { src: `${ART_BASE}ui/hud_${kind}.png`, alt: label, class: "pixelated size-11" }),
        value,
      );
    const val = () => h("span", { class: "min-w-4 text-2xl font-bold" });
    const stats = { bombs: val(), radius: val(), speed: val() };

    // Shown over the arena once we're out of hearts.
    const out = h(
      "div",
      { class: "px-panel absolute left-1/2 top-6 hidden -translate-x-1/2 px-5 py-2 text-center text-ink" },
      h("div", { class: "text-2xl font-bold" }, "You're out!"),
      h("div", { class: "text-sm font-bold text-muted" }, "Watching the rest of the match"),
    );
    // 3, 2, 1, GO! over the arena while the game starts (see updateCountdown).
    const countdown = h("div", { class: "results-title countdown hidden" });
    const frame = h(
      "div",
      { class: "px-frame pointer-events-none absolute" },
      out,
      h("div", { class: "absolute inset-0 grid place-items-center" }, countdown),
    );
    const count = h("span", { class: "text-sm font-bold text-muted" });
    const players = h("ul", { class: "-mx-3 divide-y-[3px] divide-parchment-dark border-y-[3px] border-parchment-dark" });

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
      { class: "px-panel pointer-events-auto absolute flex flex-col px-3 text-ink" },
      h(
        "div",
        { class: "flex items-baseline justify-between pb-1" },
        h("h2", { class: "text-2xl font-bold" }, "Players"),
        count,
      ),
      players,
      h("div", { class: "flex-1" }),
      h("div", { class: "flex gap-2 pt-2" }, home, exit),
    );

    const bar = h(
      "div",
      { class: "px-panel pointer-events-auto absolute flex items-center gap-6 px-2 text-ink" },
      h("span", { class: "text-lg font-bold text-muted uppercase" }, "Abilities"),
      stat("bombs", "Bombs", stats.bombs),
      stat("radius", "Blast reach", stats.radius),
      stat("speed", "Speed", stats.speed),
      stat("kick", "Kick"),
    );

    const root = h("div", { class: "absolute inset-0" }, frame, sidebar, bar);
    document.getElementById("ui")!.append(root);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => root.remove());
    this.ui = { frame, sidebar, bar, players, count, out, countdown, stats };
  }

  /**
   * Lay the screen out with an 8px margin and 8px gaps: the framed arena at
   * the top left, the player list on the right (260 to 340px wide), and a
   * fixed-height abilities bar under the arena. The map is drawn as big as
   * fits; any spare room inside the frame shows as dimmed grass past its
   * edges.
   */
  private layout(w: number, h: number) {
    const M = 8, GAP = 8, SIDE_MIN = 260, SIDE_MAX = 340, BAR_H = 88;
    const F = { side: 18, top: 18, bottom: 24 }; // the frame's border
    const frameH = h - 2 * M - GAP - BAR_H;
    const innerH = frameH - F.top - F.bottom;
    const zoom = Phaser.Math.Clamp(
      Math.min((w - 2 * M - GAP - SIDE_MIN - 2 * F.side) / MAP_W, innerH / MAP_H),
      0.25,
      4,
    );
    const mapW = Math.round(MAP_W * zoom);
    const sideW = Phaser.Math.Clamp(w - 2 * M - GAP - (mapW + 2 * F.side), SIDE_MIN, SIDE_MAX);
    const colW = w - 2 * M - GAP - sideW; // the arena column: frame and bar

    // The camera fills the frame's inside; the map sits in its middle.
    const cam = this.cameras.main;
    cam.setViewport(M + F.side, M + F.top, colW - 2 * F.side, innerH);
    cam.setZoom(zoom);
    cam.centerOn(MAP_W / 2, MAP_H / 2);

    if (!this.ui) return;
    const place = (el: HTMLElement, left: number, top: number, width: number, height: number) =>
      Object.assign(el.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    place(this.ui.frame, M, M, colW, frameH);
    place(this.ui.bar, M, M + frameH + GAP, colW, BAR_H);
    place(this.ui.sidebar, M + colW + GAP, M, sideW, h - 2 * M);
  }

  /** Refresh the player list and your ability numbers. */
  private updateLayout() {
    if (!this.ui) return;
    const members = net.members();
    const rows = net.gamePlayers();
    this.ui.count.textContent = `${rows.filter((row) => row.health > 0).length} playing`;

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
        const out = row.health === 0;
        return h(
          "li",
          { class: `flex items-center gap-2 px-3 py-1.5 ${isMe ? "bg-parchment-light" : ""}` },
          h("img", {
            src: `${ART_BASE}players/portrait_${color}.png`,
            alt: color,
            class: `pixelated size-14 shrink-0 ${(m && !m.online) || out ? "opacity-40 grayscale" : ""}`,
          }),
          h(
            "div",
            { class: "min-w-0 flex-1" },
            h(
              "div",
              { class: "flex items-center gap-1 font-bold" },
              h("span", { class: "truncate" }, m?.username ?? "Player"),
              isMe && h("span", { class: "shrink-0 font-normal text-muted" }, "(you)"),
              out && h("span", { class: "shrink-0 text-sm text-berry" }, "OUT"),
              m?.isHost && h("img", { src: `${ART_BASE}ui/icon_crown.png`, alt: "Host", title: "Host", class: "pixelated size-5" }),
            ),
            h(
              "div",
              {
                role: "img",
                "aria-label": `${row.health} of ${GAME.maxHealth} hearts`,
                class: "flex gap-1",
              },
              ...Array.from({ length: GAME.maxHealth }, (_, i) =>
                h("img", {
                  src: `${ART_BASE}ui/heart_${i < row.health ? "full" : "empty"}.png`,
                  alt: "",
                  class: "pixelated h-4 w-[18px]",
                }),
              ),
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

    const myRow = rows.find((row) => net.isMe(row.id));
    this.ui.out.classList.toggle("hidden", !myRow || myRow.health > 0 || this.finished);

    if (this.me) {
      this.ui.stats.bombs.textContent = String(this.me.getMaxBomb());
      this.ui.stats.radius.textContent = String(this.me.getBombPower());
      this.ui.stats.speed.textContent = String(speedLevel(this.me.getSpeed()));
    }
  }

  // ---------- start countdown ----------

  /** True once the start countdown is over (the server enforces the same). */
  private hasStarted(now: number) {
    const game = net.game();
    return !!game && now >= Number(game.startedAt.microsSinceUnixEpoch) + GAME.countdownMicros;
  }

  /** Show 3, 2, 1, then GO! for a moment, then nothing. */
  private updateCountdown(now: number) {
    const el = this.ui?.countdown;
    const game = net.game();
    if (!el || !game) return;
    const left = Number(game.startedAt.microsSinceUnixEpoch) + GAME.countdownMicros - now;
    const text = left > 0 ? String(Math.ceil(left / 1_000_000)) : left > -700_000 ? "GO!" : "";
    if (el.textContent === text) return;
    el.textContent = text;
    el.classList.toggle("hidden", text === "");
    el.classList.toggle("countdown-go", text === "GO!");
    // Restart the pop animation for each new number.
    el.style.animation = "none";
    void el.offsetWidth;
    el.style.animation = "";
  }

  // ---------- results ----------

  /**
   * The game is won (or drawn). Stop the controls, let the last knockout
   * play, then show the results. The table is a snapshot of this moment:
   * players who leave the results screen afterwards stay in it.
   */
  private finish(winnerName: string) {
    this.finished = true;
    this.kickZone.setVisible(false);
    const members = net.members();
    const rows = net.gamePlayers();
    this.time.delayedCall(RESULTS_DELAY_MS, () => this.showResults(winnerName, rows, members));
  }

  private showResults(
    winnerName: string,
    rows: ReturnType<typeof net.gamePlayers>,
    members: ReturnType<typeof net.members>,
  ) {
    if (!this.ui) return;
    const draw = winnerName === "";

    // Survivors first, then whoever was knocked out last. Players knocked
    // out by the same blast share a place.
    const outAt = (r: (typeof rows)[number]) =>
      r.health > 0 ? Infinity : r.hitAt ? Number(r.hitAt.microsSinceUnixEpoch) : 0;
    const sorted = [...rows].sort(
      (a, b) => outAt(b) - outAt(a) || b.kills - a.kills || b.hits - a.hits,
    );
    const places: number[] = [];
    sorted.forEach((r, i) => {
      places.push(i > 0 && outAt(r) === outAt(sorted[i - 1]) ? places[i - 1] : i + 1);
    });
    type Result = "win" | "lose" | "draw";
    const resultOf = (place: number): Result =>
      place === 1 ? (draw ? "draw" : "win") : "lose";

    const myIndex = sorted.findIndex((r) => net.isMe(r.id));
    const mine: Result = myIndex >= 0 ? resultOf(places[myIndex]) : draw ? "draw" : "lose";
    const TITLE: Record<Result, string> = { win: "WIN!!", lose: "LOSE!!", draw: "DRAW!!" };
    const CHIP: Record<Result, string> = {
      win: "bg-leaf text-parchment-light",
      lose: "bg-berry text-parchment-light",
      draw: "bg-sky text-parchment-light",
    };

    const GRID = "grid grid-cols-[2.5rem_4.5rem_minmax(0,1fr)_3.5rem_3.5rem_4.5rem] items-center gap-x-2";
    const cell = (text: string | number) => h("span", { class: "text-center text-xl font-bold tabular-nums" }, String(text));

    const header = h(
      "div",
      { class: `${GRID} px-2 pb-1 text-xs font-bold uppercase tracking-wide text-muted` },
      h("span", { class: "text-center" }, "#"),
      h("span", {}, ""),
      h("span", {}, "Player"),
      h("span", { class: "text-center", title: "Players knocked out" }, "KOs"),
      h("span", { class: "text-center", title: "Hearts taken from others" }, "Hits"),
      h("span", { class: "text-center" }, "Hearts"),
    );

    const list = sorted.map((row, i) => {
      const member = members.find((m) => m.id.isEqual(row.id));
      const isMe = net.isMe(row.id);
      const color = playerColor(row.id, members);
      const result = resultOf(places[i]);
      const li = h(
        "li",
        {
          class: `results-row ${GRID} border-[3px] px-2 py-1 ${
            isMe ? "border-ink bg-sun-bright/70" : "border-transparent"
          }`,
        },
        h(
          "span",
          { class: "mx-auto grid size-8 place-items-center border-2 border-ink bg-parchment-light text-lg font-bold" },
          String(places[i]),
        ),
        h(
          "span",
          { class: `border-2 border-ink py-0.5 text-center text-sm font-bold uppercase ${CHIP[result]}` },
          result,
        ),
        h(
          "span",
          { class: "flex min-w-0 items-center gap-2" },
          h("img", {
            src: `${ART_BASE}players/portrait_${color}.png`,
            alt: "",
            class: `pixelated size-10 shrink-0 ${row.health === 0 ? "grayscale" : ""}`,
          }),
          h("span", { class: "truncate text-lg font-bold" }, member?.username ?? "Player"),
          isMe && h("span", { class: "shrink-0 text-sm text-muted" }, "(you)"),
        ),
        cell(row.kills),
        cell(row.hits),
        h(
          "span",
          { class: "flex justify-center gap-0.5" },
          ...Array.from({ length: GAME.maxHealth }, (_, k) =>
            h("img", {
              src: `${ART_BASE}ui/heart_${k < row.health ? "full" : "empty"}.png`,
              alt: "",
              class: "pixelated h-3 w-[14px]",
            }),
          ),
        ),
      );
      li.style.animationDelay = `${250 + i * 90}ms`;
      return li;
    });

    let leaving = false;
    const lobby = h(
      "button",
      {
        class: "px-btn px-btn-primary",
        on: {
          click: async () => {
            // Leave the finished game; the scene switches back to the lobby
            // when the server drops our my_game row.
            if (leaving) return;
            leaving = true;
            lobby.disabled = true;
            const err = await net.call((c) => c.reducers.leaveGame({}));
            if (err) {
              console.warn("leaveGame:", err);
              leaving = false;
              lobby.disabled = false;
            }
          },
        },
      },
      h("img", { src: `${ART_BASE}ui/icon_back.png`, alt: "" }),
      "Back to lobby",
    );

    const subtitle = draw
      ? "Nobody made it out standing"
      : mine === "win"
        ? "Last one standing!"
        : `${winnerName} wins the round`;

    const overlay = h(
      "div",
      {
        class:
          "results-backdrop pointer-events-auto absolute inset-0 flex flex-col items-center overflow-y-auto bg-ink/55 p-4 [&>*]:shrink-0",
      },
      h("div", { class: "flex-1" }),
      h("h1", { class: `results-title results-title-${mine}` }, TITLE[mine]),
      h("p", { class: "results-sub mb-3 text-xl font-bold text-parchment-light" }, subtitle),
      h(
        "div",
        { class: "results-panel px-panel w-full max-w-[680px] text-ink" },
        header,
        h("ul", { class: "flex flex-col gap-1" }, ...list),
        h("div", { class: "flex justify-center pt-3" }, lobby),
      ),
      h("div", { class: "flex-1" }),
    );
    this.ui.frame.append(overlay);
    this.ui.out.classList.add("hidden");
  }

  // ---------- server state -> scene ----------

  private syncFromServer() {
    // Bombs first: a bomb the server already exploded must be drawn against
    // the boxes as they were before that blast, or its fire would run
    // through the box it just broke and on to the one behind it.
    this.syncBombs();
    this.syncBoxes();
    this.syncPowerups();
    this.syncPlayers();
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
        // Beam in: the player appears as the light lands. (Not if they're
        // already out, e.g. when we rejoin mid-match.)
        if (row.health > 0) {
          playFx(this, `spawn_${color}`, row.x, row.y + FEET_BELOW, { depth: 3 });
          this.tweens.add({ targets: sprite, alpha: 1, delay: 90, duration: 220 });
        }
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
    bomb.explode(this, this.isSolid, (c, r) => this.boxes.has(boxKey(c, r)));
  }

  /** The bomb E would kick right now: the nearest one in your kick cone. */
  private findKickTarget() {
    if (!this.me) return null;
    // Facing (player -> cursor) picks which bombs can be kicked.
    const { x, y } = this.me.getSprite();
    const aimAngle = this.me.getAimAngle();
    const faceX = Math.cos(aimAngle);
    const faceY = Math.sin(aimAngle);
    const now = net.serverNowMicros();

    let best: { id: bigint; dist: number; x: number; y: number } | null = null;
    for (const bomb of this.bombs.values()) {
      if (!bomb.getIsActive()) continue;
      const p = bomb.position(now, this.isSolid);
      const dx = p.x - x;
      const dy = p.y - y;
      if (!isInKickCone(dx, dy, faceX, faceY)) continue;
      const dist = Math.hypot(dx, dy);
      if (dist <= KICK_REACH && (!best || dist < best.dist)) {
        best = { id: bomb.getId(), dist, x: p.x, y: p.y };
      }
    }
    return best;
  }

  /** Bomb -> cursor. moveMe() already put the cursor in arena pixels. */
  private kickDirection(bombX: number, bombY: number) {
    const pointer = this.input.activePointer;
    return { dirX: pointer.worldX - bombX, dirY: pointer.worldY - bombY };
  }

  private kickNearestBomb() {
    if (!this.me) return;
    const aimAngle = this.me.getAimAngle();
    const target = this.findKickTarget();
    if (!target) {
      if (DEBUG_KICK) console.log("[kick] no bomb in your kick cone");
      return;
    }
    const bombId = target.id;
    const { dirX, dirY } = this.kickDirection(target.x, target.y);

    // The server makes the direction length 1; the speed is `power`, set by
    // the power setting (keys 1-3).
    const power = this.me.getKickSpeed();
    const args = { bombId, power, aimAngle, dirX, dirY };
    const kick = { x: target.x, y: target.y, dirX, dirY, at: this.time.now };
    this.lastKick = { ...kick, result: "sent" };

    void net
      .call((c) => c.reducers.kickBomb(args))
      .then((error) => {
        if (this.lastKick?.at === kick.at) {
          this.lastKick.result = error ?? "ok";
        }
        if (!DEBUG_KICK) return;
        const deg = (a: number) => `${Math.round((a * 180) / Math.PI)}°`;
        console.log(
          `[kick] bomb ${bombId} face ${deg(aimAngle)} ` +
            `dir ${deg(Math.atan2(dirY, dirX))} ->`,
          error ?? "ok",
        );
      });
  }

  /** Redraw the kick debug lines (see DEBUG_KICK). */
  private drawKickDebug() {
    const g = this.debug;
    g.clear();
    if (!this.me) {
      this.debugText.setText("");
      return;
    }
    const { x, y } = this.me.getSprite();
    const aimAngle = this.me.getAimAngle();
    const deg = (a: number) => Math.round((a * 180) / Math.PI);

    // Yellow: facing.
    g.lineStyle(2, 0xffff00, 1);
    g.lineBetween(
      x,
      y,
      x + Math.cos(aimAngle) * DEBUG_LINE,
      y + Math.sin(aimAngle) * DEBUG_LINE,
    );

    // Red: where a kick right now would send the target bomb.
    let info = `face ${deg(aimAngle)}°`;
    const target = this.findKickTarget();
    if (target) {
      const { dirX, dirY } = this.kickDirection(target.x, target.y);
      const len = Math.hypot(dirX, dirY) || 1;
      g.lineStyle(2, 0xff3333, 1);
      g.strokeCircle(target.x, target.y, GAME.bombRadius + 3);
      g.lineBetween(
        target.x,
        target.y,
        target.x + (dirX / len) * DEBUG_LINE,
        target.y + (dirY / len) * DEBUG_LINE,
      );
      info += `  kick ${deg(Math.atan2(dirY, dirX))}°`;
    } else {
      info += "  (no bomb in cone)";
    }

    // Green: the last kick sent, and what the server said.
    const k = this.lastKick;
    if (k && this.time.now - k.at < DEBUG_LAST_KICK_MS) {
      const len = Math.hypot(k.dirX, k.dirY) || 1;
      g.lineStyle(3, 0x33ff66, 1);
      g.lineBetween(
        k.x,
        k.y,
        k.x + (k.dirX / len) * DEBUG_LINE,
        k.y + (k.dirY / len) * DEBUG_LINE,
      );
      info += `\nlast kick: ${k.result}`;
    }

    this.debugText.setPosition(x, y - GAME.playerRadius - 6).setText(info);
  }

  private moveMe(delta: number, kicking: boolean) {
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

    const before = { x: sprite.x, y: sprite.y };
    const next = movePlayerCircle(
      sprite.x,
      sprite.y,
      dir.x * step,
      dir.y * step,
      r,
      this.isSolid,
    );
    sprite.setPosition(next.x, next.y);

    // Face the mouse (the walk cycle plays whichever way we face).
    const pointer = this.input.activePointer;
    pointer.updateWorldPoint(this.cameras.main);
    this.me!.aimAt(
      Phaser.Math.Angle.Between(sprite.x, sprite.y, pointer.worldX, pointer.worldY),
    );
    if (sprite.x !== before.x || sprite.y !== before.y) {
      this.me!.stepped(this.time.now);
    }

    // Send the current position before a kick so the server checks from there.
    const now = this.time.now;
    const moved = sprite.x !== this.lastSent.x || sprite.y !== this.lastSent.y;
    const due = now - this.lastSent.at >= MOVE_SEND_MS;
    const { x, y } = sprite;
    if (moved && (kicking || due)) {
      this.lastSent = { x, y, at: now, resting: false };
      void net.call((c) => c.reducers.movePlayer({ x, y }));
    } else if (!moved && due && !this.lastSent.resting) {
      // We stopped: send it once, so the others don't predict us walking on.
      this.lastSent.resting = true;
      this.lastSent.at = now;
      void net.call((c) => c.reducers.movePlayer({ x: x + REST_NUDGE, y }));
    }
  }

  update(time: number, delta: number) {
    const now = net.serverNowMicros();
    this.updateCountdown(now);
    const canAct = !this.finished && this.hasStarted(now) && (this.me?.canAct(now) ?? false);
    this.kickZone.setVisible(canAct);
    if (this.me && canAct) {
      const kicking = Phaser.Input.Keyboard.JustDown(this.keys.E);
      this.moveMe(delta, kicking);
      const { x, y } = this.me.getSprite();
      this.kickZone.setPosition(x, y).setRotation(this.me.getAimAngle());
      if (Phaser.Input.Keyboard.JustDown(this.keys.SPACE)) {
        void net.call((c) => c.reducers.placeBomb({}));
      }
      POWER_KEYS.forEach((key, i) => {
        if (Phaser.Input.Keyboard.JustDown(this.keys[key])) {
          this.me!.setPowerSetting(i + 1);
        }
      });
      if (kicking) {
        this.kickNearestBomb();
      }
    }
    if (DEBUG_KICK) this.drawKickDebug();

    for (const player of this.players.values()) {
      if (player !== this.me) player.updateRemote(delta, this.isSolid);
      player.update(time, now);
    }

    for (const bomb of this.bombs.values()) {
      if (bomb.update(now, this.isSolid)) this.explode(bomb);
    }
  }
}
