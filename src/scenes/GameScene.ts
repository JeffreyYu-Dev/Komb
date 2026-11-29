import Phaser from "phaser";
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
  isInKickCone,
  solidWith,
  type IsSolid,
} from "../shared/physics";

const TILESET_KEY = "arena-tiles";
// Tile colours, in Tile order (ground, wall, box). Squares for now.
const TILE_COLORS = [0x2b2b2b, 0x6b6b6b, 0xa0622d];

const POWERUP_STYLE: Record<number, { color: number; label: string }> = {
  [PowerUp.BiggerRadius]: { color: 0xe74c3c, label: "R" },
  [PowerUp.Speed]: { color: 0x2ecc71, label: "S" },
  [PowerUp.MoreBombs]: { color: 0x9b59b6, label: "B" },
};

const MOVE_SEND_MS = 50;
const KICK_REACH = GAME.playerRadius + GAME.bombRadius + GAME.kickReach;

// Kick debugging: draws the facing and kick directions and logs each kick.
// Yellow = the way you face (aimAngle). Red = where the bomb would go if you
// kicked now (bomb -> cursor). Green = the last kick actually sent.
const DEBUG_KICK = true;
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
  private powerups = new Map<bigint, Phaser.GameObjects.GameObject[]>();

  // Boxes the server says are still standing ("col,row").
  private boxes = new Set<string>();
  private isSolid: IsSolid = solidWith(this.boxes);

  private lastSent = { x: NaN, y: NaN, at: 0 };

  constructor() {
    super(SceneKeys.Game);
  }

  create() {
    fadeIn(this);

    // A scene instance is reused when a new game starts; reset its state.
    this.players.clear();
    this.me = null;
    this.bombs.clear();
    this.powerups.clear();
    this.boxes = new Set();
    this.isSolid = solidWith(this.boxes);
    this.lastSent = { x: NaN, y: NaN, at: 0 };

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

    // Fit the arena in the window.
    onResize(this, (w, h) => {
      const cam = this.cameras.main;
      cam.setZoom(Phaser.Math.Clamp(Math.min(w / MAP_W, h / MAP_H) * 0.95, 0.4, 2));
      cam.centerOn(MAP_W / 2, MAP_H / 2);
    });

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

    // Esc: the host ends the game for everyone. Other players stay in; there
    // is no "leave game but stay in lobby" reducer yet.
    this.input.keyboard!.on("keydown-ESC", () => {
      if (net.isHost()) void net.call((c) => c.reducers.endGameEarly({}));
    });

    // WASD to move, Space to drop a bomb, E to kick a bomb in front of you.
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
    // Bake one square per tile type into a texture to use as the tileset.
    if (!this.textures.exists(TILESET_KEY)) {
      const g = this.add.graphics();
      TILE_COLORS.forEach((color, i) => {
        g.fillStyle(color);
        g.fillRect(i * TILE, 0, TILE, TILE);
        g.lineStyle(2, 0x000000, 0.25);
        g.strokeRect(i * TILE + 1, 1, TILE - 2, TILE - 2);
      });
      g.generateTexture(TILESET_KEY, TILE * TILE_COLORS.length, TILE);
      g.destroy();
    }

    // Boxes start hidden; syncBoxes() shows the ones the server has.
    const data = MAP.map((row) =>
      row.map((t) => (t === Tile.Box ? Tile.Ground : t)),
    );
    const map = this.make.tilemap({ data, tileWidth: TILE, tileHeight: TILE });
    const tileset = map.addTilesetImage(TILESET_KEY)!;
    this.layer = map.createLayer(0, tileset, 0, 0)!;
  }

  // ---------- server state -> scene ----------

  private syncFromServer() {
    this.syncBoxes();
    this.syncPowerups();
    this.syncPlayers();
    this.syncBombs();
  }

  private syncBoxes() {
    this.boxes = new Set(net.boxes().map((b) => boxKey(b.col, b.row)));
    this.isSolid = solidWith(this.boxes);
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        if (MAP[row][col] !== Tile.Box) continue;
        const want = this.boxes.has(boxKey(col, row)) ? Tile.Box : Tile.Ground;
        if (this.layer.getTileAt(col, row)?.index !== want) {
          this.layer.putTileAt(want, col, row);
        }
      }
    }
  }

  private syncPowerups() {
    const seen = new Set<bigint>();
    for (const p of net.powerups()) {
      seen.add(p.id);
      if (this.powerups.has(p.id)) continue;
      const { x, y } = tileCenter(p.col, p.row);
      const style = POWERUP_STYLE[p.kind] ?? { color: 0xffffff, label: "?" };
      const dot = this.add.circle(x, y, TILE * 0.3, style.color).setDepth(1);
      const label = this.add
        .text(x, y, style.label, {
          fontFamily: "system-ui, sans-serif",
          fontSize: "18px",
          color: "#ffffff",
        })
        .setOrigin(0.5)
        .setDepth(1);
      this.powerups.set(p.id, [dot, label]);
    }
    for (const [id, objs] of this.powerups) {
      if (seen.has(id)) continue;
      objs.forEach((o) => o.destroy());
      this.powerups.delete(id);
    }
  }

  private syncPlayers() {
    const seen = new Set<string>();
    for (const row of net.gamePlayers()) {
      const id = row.id.toHexString();
      const isMe = net.isMe(row.id);
      seen.add(id);
      let player = this.players.get(id);
      if (!player) {
        const sprite = this.add
          .rectangle(row.x, row.y, 30, 18, isMe ? 0x3498db : 0xe67e22)
          .setDepth(2);
        player = new Player(id, sprite);
        this.players.set(id, player);
        if (isMe) this.me = player;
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

  /** The bomb E would kick right now: the nearest one in your kick cone. */
  private findKickTarget() {
    if (!this.me) return null;
    // Facing (player -> cursor) picks which bombs can be kicked.
    const { x, y, rotation: aimAngle } = this.me.getSprite();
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
    const aimAngle = this.me.getSprite().rotation;
    const target = this.findKickTarget();
    if (!target) {
      if (DEBUG_KICK) console.log("[kick] no bomb in your kick cone");
      return;
    }
    const bombId = target.id;
    const { dirX, dirY } = this.kickDirection(target.x, target.y);

    // The server makes the direction length 1; the speed is `power`.
    const args = { bombId, power: GAME.kickSpeed, aimAngle, dirX, dirY };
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
    const { x, y, rotation: aimAngle } = this.me.getSprite();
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

    // One axis at a time, so you slide along walls instead of sticking.
    const nx = sprite.x + dir.x * step;
    if (dir.x && circleFits(nx, sprite.y, r, this.isSolid)) sprite.x = nx;
    const ny = sprite.y + dir.y * step;
    if (dir.y && circleFits(sprite.x, ny, r, this.isSolid)) sprite.y = ny;

    // Face the mouse.
    const pointer = this.input.activePointer;
    pointer.updateWorldPoint(this.cameras.main);
    const aimX = pointer.worldX - sprite.x;
    const aimY = pointer.worldY - sprite.y;
    if (aimX || aimY) sprite.setRotation(Math.atan2(aimY, aimX));

    // Send the current position before a kick so the server checks from there.
    const now = this.time.now;
    const moved = sprite.x !== this.lastSent.x || sprite.y !== this.lastSent.y;
    if (moved && (kicking || now - this.lastSent.at >= MOVE_SEND_MS)) {
      this.lastSent = { x: sprite.x, y: sprite.y, at: now };
      const { x, y } = sprite;
      void net.call((c) => c.reducers.movePlayer({ x, y }));
    }
  }

  update(_time: number, delta: number) {
    this.kickZone.setVisible(this.me !== null);
    if (this.me) {
      const kicking = Phaser.Input.Keyboard.JustDown(this.keys.E);
      this.moveMe(delta, kicking);
      const { x, y, rotation } = this.me.getSprite();
      this.kickZone.setPosition(x, y).setRotation(rotation);
      if (Phaser.Input.Keyboard.JustDown(this.keys.SPACE)) {
        void net.call((c) => c.reducers.placeBomb({}));
      }
      if (kicking) {
        this.kickNearestBomb();
      }
    }
    if (DEBUG_KICK) this.drawKickDebug();

    const now = net.serverNowMicros();
    for (const bomb of this.bombs.values()) {
      if (bomb.update(now, this.isSolid)) this.explode(bomb);
    }
  }
}
