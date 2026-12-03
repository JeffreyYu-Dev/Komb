// Poptag load generator: headless bots that play the game through the real
// SpacetimeDB TypeScript SDK (the same generated bindings the browser uses),
// one WebSocket connection and one anonymous identity per bot.
//
// Bots form lobbies of --group players, ready up, the host starts the game,
// and everyone runs around (movePlayer at the client's 20 Hz), drops bombs and
// kicks them. When a game ends they go back to the lobby and play again until
// the run is over.
//
//   bun loadtest/bots.ts --bots=8 --duration=60          # live Maincloud "poptag"
//   bun loadtest/bots.ts --local --bots=40 --duration=180 # local `spacetime start`
//
// Metrics are served on http://localhost:9464/metrics for Prometheus, and a
// percentile summary is printed at the end.

import type { Identity } from "spacetimedb";
import { DbConnection, tables } from "../src/module_bindings";
import { GAME } from "../src/shared/map";
import { bombPosition, isInKickCone, movePlayerCircle, solidWith } from "../src/shared/physics";
import { Counter, Gauge, Histogram, serveMetrics } from "./metrics";

// ---------- options ----------

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, "").split("=");
    return [k, v.length ? v.join("=") : "true"] as const;
  }),
);
const opt = (name: string, env: string, fallback: string) =>
  args.get(name) ?? process.env[env] ?? fallback;

// Defaults to the live Maincloud database. `--local` targets `spacetime start`
// on this machine instead; `--host` / `--db` override either.
const LOCAL = args.has("local");
const HOST = opt(
  "host",
  "POPTAG_HOST",
  LOCAL ? "ws://localhost:3000" : "wss://maincloud.spacetimedb.com",
);
const DB = opt("db", "POPTAG_DB", "poptag");
const BOTS = Number(opt("bots", "POPTAG_BOTS", "20"));
const GROUP = Math.min(4, Math.max(1, Number(opt("group", "POPTAG_GROUP", "4"))));
const RAMP_S = Number(opt("ramp", "POPTAG_RAMP", "10"));
const DURATION_S = Number(opt("duration", "POPTAG_DURATION", "120"));
const MAX_GAME_S = Number(opt("max-game", "POPTAG_MAX_GAME", "90"));
const MOVE_HZ = Number(opt("move-hz", "POPTAG_MOVE_HZ", "20"));
const METRICS_PORT = Number(opt("metrics-port", "POPTAG_METRICS_PORT", "9464"));
const LINGER_S = Number(opt("linger", "POPTAG_LINGER", "10"));

// ---------- metrics ----------

const mBotsConnected = new Gauge("poptag_bots_connected", "Bots with an open connection");
const mBotsTarget = new Gauge("poptag_bots_target", "Bots this run is ramping to");
const mBotsInGame = new Gauge("poptag_bots_in_game", "Bots currently in a running game");
const mConnect = new Histogram("poptag_connect_seconds", "WebSocket connect + identity handshake time");
const mSubApplied = new Histogram("poptag_subscription_applied_seconds", "Time from connect to initial subscription applied");
const mConnectErrors = new Counter("poptag_connect_errors_total", "Failed connection attempts");
const mDisconnects = new Counter("poptag_disconnects_total", "Unexpected disconnects");
const mRtt = new Histogram("poptag_reducer_rtt_seconds", "Reducer call round trip (send to result), by reducer");
const mCalls = new Counter("poptag_reducer_calls_total", "Reducer calls, by reducer and outcome (ok|rejected|error)");
const mFanout = new Histogram(
  "poptag_move_fanout_seconds",
  "Time from one bot sending movePlayer to another bot in the same game seeing the new position",
);
const mRowEvents = new Counter("poptag_row_events_total", "Row callbacks received, by table and op");
const mGamesStarted = new Counter("poptag_games_started_total", "Games started");
const mGamesFinished = new Counter("poptag_games_finished_total", "Games finished, by how (won|timeout)");
const mGameDuration = new Histogram("poptag_game_duration_seconds", "Game length", [5, 10, 20, 30, 45, 60, 90, 120, 180, 300]);
const mLoopLag = new Histogram("poptag_loadgen_event_loop_lag_seconds", "Load generator event loop lag; if this is high the bots, not the server, are the bottleneck");

// Event loop lag of the load generator itself.
{
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    mLoopLag.observe(Math.max(0, now - last - 100) / 1000);
    last = now;
  }, 100).unref?.();
}

// ---------- helpers ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.random() * (b - a);
let running = true;

async function waitFor<T>(fn: () => T | null | undefined | false, timeoutMs = 10_000, what = "condition"): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(20);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// Positions in flight, for the fan-out metric: "<identity>:<x>:<y>" -> sent at.
const pendingMoves = new Map<string, number>();
setInterval(() => {
  const cutoff = performance.now() - 5000;
  for (const [k, t] of pendingMoves) if (t < cutoff) pendingMoves.delete(k);
}, 2000).unref?.();

// ---------- bot ----------

class Bot {
  conn!: DbConnection;
  identity!: Identity;
  hex = "";
  connected = false;
  // local simulation state while in a game
  x = 0;
  y = 0;
  dir = { x: 0, y: 0 };
  nextTurn = 0;
  nextBomb = 0;
  lastSentAt = 0;
  // Subscription to game_player_pos for the game we're in (as src/net.ts).
  posSub: { gameId: bigint; handle: { unsubscribe(): void } } | null = null;

  constructor(readonly name: string) {}

  connect(): Promise<void> {
    const started = performance.now();
    return new Promise((resolve, reject) => {
      this.conn = DbConnection.builder()
        .withUri(HOST)
        .withDatabaseName(DB)
        .onConnect((conn, identity) => {
          mConnect.observe((performance.now() - started) / 1000);
          this.identity = identity;
          this.hex = identity.toHexString();
          this.connected = true;
          mBotsConnected.inc();
          conn
            .subscriptionBuilder()
            .onApplied(() => {
              mSubApplied.observe((performance.now() - started) / 1000);
              resolve();
            })
            .onError((ctx) => reject(new Error(`subscription error: ${String(ctx.event)}`)))
            .subscribe([
              tables.myLobby,
              tables.myLobbyMembers,
              tables.myLobbyChat,
              tables.myGame,
              tables.myGamePlayers,
              tables.myGameBoxes,
              tables.myGameBombs,
              tables.myGamePowerups,
              tables.activeGames,
            ]);
        })
        .onConnectError((_ctx, err) => {
          mConnectErrors.inc();
          reject(err);
        })
        .onDisconnect(() => {
          if (this.connected) {
            this.connected = false;
            mBotsConnected.dec();
            if (running) mDisconnects.inc();
          }
        })
        .build();

      this.countRowEvents();
      this.conn.db.myGame.onInsert(() => this.followGamePositions());
      this.conn.db.myGame.onDelete(() => this.followGamePositions());
      // Fan-out: another bot's position arriving at this bot.
      this.conn.db.gamePlayerPos.onUpdate((_ctx, _old, row) => {
        if (row.id.isEqual(this.identity)) return;
        const sent = pendingMoves.get(`${row.id.toHexString()}:${row.x}:${row.y}`);
        if (sent !== undefined) mFanout.observe((performance.now() - sent) / 1000);
      });
    });
  }

  /** Keep a position subscription for the game we're in, like the client. */
  private followGamePositions() {
    const gameId = this.game()?.id ?? null;
    if (this.posSub?.gameId === gameId) return;
    const old = this.posSub;
    this.posSub =
      gameId === null
        ? null
        : {
            gameId,
            handle: this.conn
              .subscriptionBuilder()
              .subscribe([tables.gamePlayerPos.where((r) => r.gameId.eq(gameId))]),
          };
    try {
      old?.handle.unsubscribe();
    } catch {
      // already ended
    }
  }

  private countRowEvents() {
    const db = this.conn.db;
    const t = {
      my_lobby: db.myLobby,
      my_lobby_members: db.myLobbyMembers,
      my_lobby_chat: db.myLobbyChat,
      my_game: db.myGame,
      my_game_players: db.myGamePlayers,
      game_player_pos: db.gamePlayerPos,
      my_game_boxes: db.myGameBoxes,
      my_game_bombs: db.myGameBombs,
      my_game_powerups: db.myGamePowerups,
      active_games: db.activeGames,
    };
    for (const [name, table] of Object.entries(t)) {
      (table as any).onInsert(() => mRowEvents.inc({ table: name, op: "insert" }));
      (table as any).onDelete(() => mRowEvents.inc({ table: name, op: "delete" }));
      (table as any).onUpdate?.(() => mRowEvents.inc({ table: name, op: "update" }));
    }
  }

  /** Call a reducer, timing it. Returns the error message, or null on success. */
  async call(reducer: string, fn: (c: DbConnection) => Promise<void>): Promise<string | null> {
    if (!this.connected) {
      mCalls.inc({ reducer, outcome: "error" });
      return "not connected";
    }
    const start = performance.now();
    try {
      await fn(this.conn);
      mRtt.observe((performance.now() - start) / 1000, { reducer });
      mCalls.inc({ reducer, outcome: "ok" });
      return null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // A SenderError still went all the way to the server and back.
      const rejected = !/disconnect|connection|UnknownCallResult/i.test(msg);
      if (rejected) mRtt.observe((performance.now() - start) / 1000, { reducer });
      mCalls.inc({ reducer, outcome: rejected ? "rejected" : "error" });
      return msg;
    }
  }

  lobby() {
    return [...this.conn.db.myLobby.iter()][0] ?? null;
  }
  members() {
    return [...this.conn.db.myLobbyMembers.iter()];
  }
  me() {
    return this.members().find((m) => m.id.isEqual(this.identity)) ?? null;
  }
  game() {
    return [...this.conn.db.myGame.iter()][0] ?? null;
  }
  gamePlayer() {
    return [...this.conn.db.myGamePlayers.iter()].find((p) => p.id.isEqual(this.identity)) ?? null;
  }
  /** Our position as the server has it. */
  serverPos() {
    return this.identity ? this.conn.db.gamePlayerPos.id.find(this.identity) : null;
  }

  /** Start of a game: take the spawn position from the server. */
  resetForGame() {
    const p = this.serverPos();
    if (p) {
      this.x = p.x;
      this.y = p.y;
    }
    this.nextTurn = 0;
    this.nextBomb = performance.now() + rand(1000, 3000);
  }

  /** One client frame: walk, maybe bomb, maybe kick. Same rate as the real client. */
  tick(dtMs: number) {
    const p = this.gamePlayer();
    if (!p || p.health === 0) return;
    const nowMicros = Date.now() * 1000;
    if (p.hitAt && nowMicros - Number(p.hitAt.microsSinceUnixEpoch) < GAME.knockdownMicros) {
      // Knocked down: the server ignores moves; resync to where it has us.
      const at = this.serverPos();
      if (at) {
        this.x = at.x;
        this.y = at.y;
      }
      return;
    }

    const boxes = new Set([...this.conn.db.myGameBoxes.iter()].map((b) => `${b.col},${b.row}`));
    const isSolid = solidWith(boxes);
    const now = performance.now();

    // Wander: pick a new direction now and then, or when stuck.
    if (now >= this.nextTurn) {
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]];
      const [dx, dy] = dirs[Math.floor(Math.random() * dirs.length)];
      this.dir = { x: dx, y: dy };
      this.nextTurn = now + rand(300, 1500);
    }
    const step = p.speed * (dtMs / 1000);
    const next = movePlayerCircle(this.x, this.y, this.dir.x * step, this.dir.y * step, GAME.playerRadius, isSolid);
    if (next.x === this.x && next.y === this.y) this.nextTurn = 0;
    this.x = next.x;
    this.y = next.y;

    // movePlayer takes f32: round now so the fan-out lookup matches the row.
    const x = Math.fround(this.x);
    const y = Math.fround(this.y);
    pendingMoves.set(`${this.hex}:${x}:${y}`, performance.now());
    void this.call("move_player", (c) => c.reducers.movePlayer({ x, y }));

    // Bombs: drop one every few seconds if we have any left.
    const bombs = [...this.conn.db.myGameBombs.iter()];
    if (now >= this.nextBomb) {
      this.nextBomb = now + rand(2000, 5000);
      const mine = bombs.filter((b) => b.owner.isEqual(this.identity)).length;
      if (mine < p.maxBombs) void this.call("place_bomb", (c) => c.reducers.placeBomb({}));
    }

    // Kick a nearby bomb sometimes.
    if (Math.random() < 0.05) {
      const reach = GAME.playerRadius + GAME.bombRadius + GAME.kickReach;
      for (const b of bombs) {
        const since = nowMicros - Number(b.kickedAt.microsSinceUnixEpoch);
        const pos = bombPosition(b, since, isSolid);
        const dx = pos.x - this.x;
        const dy = pos.y - this.y;
        const dist = Math.hypot(dx, dy);
        if (dist > reach || dist < 1) continue;
        const aim = Math.atan2(dy, dx);
        if (!isInKickCone(dx, dy, Math.cos(aim), Math.sin(aim))) continue;
        const power = GAME.kickSpeeds[Math.floor(Math.random() * GAME.kickSpeeds.length)];
        void this.call("kick_bomb", (c) =>
          c.reducers.kickBomb({ bombId: b.id, power, aimAngle: aim, dirX: dx, dirY: dy }),
        );
        break;
      }
    }
  }

  async shutdown() {
    if (!this.connected) return;
    if (this.gamePlayer()) await this.call("leave_game", (c) => c.reducers.leaveGame({}));
    if (this.lobby()) await this.call("leave_lobby", (c) => c.reducers.leaveLobby({}));
    this.conn.disconnect();
  }
}

// ---------- a group of bots playing together ----------

async function runGroup(groupId: number, bots: Bot[]) {
  const [host, ...guests] = bots;
  const err = await host.call("create_lobby", (c) => c.reducers.createLobby({ username: host.name }));
  if (err) throw new Error(`createLobby: ${err}`);
  const code = (await waitFor(() => host.lobby(), 10_000, "lobby code")).code;

  for (const g of guests) {
    const e = await g.call("join_lobby", (c) => c.reducers.joinLobby({ username: g.name, code }));
    if (e) throw new Error(`joinLobby ${code}: ${e}`);
  }
  await waitFor(() => host.members().length === bots.length, 10_000, "everyone in the lobby");

  while (running) {
    // Lobby: chat a bit, then ready up.
    for (const b of bots) {
      if (Math.random() < 0.5) {
        void b.call("send_chat", (c) => c.reducers.sendChat({ text: `gl hf from ${b.name}` }));
      }
    }
    await sleep(rand(300, 1500));
    for (const b of bots) {
      if (!b.me()?.ready) await b.call("toggle_ready", (c) => c.reducers.toggleReady({}));
    }
    await waitFor(
      () => host.members().length === bots.length && host.members().every((m) => m.ready),
      10_000,
      "everyone ready",
    );
    if (!running) break;

    const startErr = await host.call("start_game", (c) => c.reducers.startGame({}));
    if (startErr) {
      console.warn(`[group ${groupId}] startGame: ${startErr}`);
      await sleep(1000);
      continue;
    }
    await Promise.all(bots.map((b) => waitFor(() => b.gamePlayer(), 10_000, "game start")));
    mGamesStarted.inc();
    mBotsInGame.inc({}, bots.length);
    // Nobody can act during the start countdown; the server ignores moves
    // and bombs until it's over, so don't send (or time) any.
    await sleep(GAME.countdownMicros / 1000);
    if (!running) break;
    const startedAt = performance.now();
    bots.forEach((b) => b.resetForGame());

    // Play: every bot ticks at MOVE_HZ, like the browser's movePlayer throttle.
    const frameMs = 1000 / MOVE_HZ;
    let last = performance.now();
    let how: "won" | "timeout" | "stopped" = "stopped";
    while (running) {
      await sleep(frameMs);
      const now = performance.now();
      const dt = now - last;
      last = now;
      for (const b of bots) b.tick(dt);
      if (host.game()?.winnerName !== undefined || !host.game()) {
        how = "won";
        break;
      }
      if (now - startedAt > MAX_GAME_S * 1000) {
        how = "timeout";
        await host.call("end_game_early", (c) => c.reducers.endGameEarly({}));
        break;
      }
    }
    mBotsInGame.dec({}, bots.length);
    if (how !== "stopped") {
      mGamesFinished.inc({ how });
      mGameDuration.observe((performance.now() - startedAt) / 1000);
    }

    // Back to the lobby (as the end screen's Lobby button does).
    for (const b of bots) {
      if (b.gamePlayer()) await b.call("leave_game", (c) => c.reducers.leaveGame({}));
    }
    await sleep(rand(500, 2000));
  }
}

// ---------- main ----------

async function main() {
  await serveMetrics(METRICS_PORT);
  mBotsTarget.set(BOTS);
  console.log(
    `poptag load test: ${BOTS} bots in groups of ${GROUP} -> ${HOST}/${DB}\n` +
      `  ramp ${RAMP_S}s, run ${DURATION_S}s, ${MOVE_HZ} Hz moves, max game ${MAX_GAME_S}s\n` +
      `  metrics: http://localhost:${METRICS_PORT}/metrics`,
  );

  const all: Bot[] = [];
  const groups: Promise<void>[] = [];
  const groupCount = Math.ceil(BOTS / GROUP);
  const gap = groupCount > 1 ? (RAMP_S * 1000) / (groupCount - 1) : 0;
  const stopAt = Date.now() + (RAMP_S + DURATION_S) * 1000;

  const stop = () => {
    if (running) console.log("\nstopping...");
    running = false;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const timer = setTimeout(stop, (RAMP_S + DURATION_S) * 1000);

  // Status line every 5 s.
  const status = setInterval(() => {
    const rtt = mRtt.summary().find((s) => s.labels.includes("move_player"));
    console.log(
      `[${new Date().toISOString().slice(11, 19)}] bots ${all.filter((b) => b.connected).length}/${BOTS}` +
        (rtt ? `  move_player p50 ${(rtt.p50 * 1000).toFixed(1)}ms p99 ${(rtt.p99 * 1000).toFixed(1)}ms` : ""),
    );
  }, 5000);

  for (let g = 0; g < groupCount && running && Date.now() < stopAt; g++) {
    const size = Math.min(GROUP, BOTS - g * GROUP);
    const bots = Array.from({ length: size }, (_, i) => new Bot(`bot${g}_${i}`));
    all.push(...bots);
    groups.push(
      (async () => {
        try {
          await Promise.all(bots.map((b) => b.connect()));
          await runGroup(g, bots);
        } catch (e) {
          console.error(`[group ${g}]`, e instanceof Error ? e.message : e);
        }
      })(),
    );
    if (gap) await sleep(gap);
  }

  await Promise.all(groups);
  clearTimeout(timer);
  clearInterval(status);
  await Promise.all(all.map((b) => b.shutdown().catch(() => {})));

  printSummary();
  if (LINGER_S > 0) {
    console.log(`\nkeeping /metrics up for ${LINGER_S}s so Prometheus gets the final scrape...`);
    await sleep(LINGER_S * 1000);
  }
  process.exit(0);
}

function printSummary() {
  const ms = (s: number) => `${(s * 1000).toFixed(1)}ms`.padStart(9);
  const table = (title: string, h: Histogram) => {
    const rows = h.summary();
    if (!rows.length) return;
    console.log(`\n${title}`);
    console.log(`  ${"".padEnd(26)}${"count".padStart(8)}${"p50".padStart(9)}${"p95".padStart(9)}${"p99".padStart(9)}${"max".padStart(9)}`);
    for (const r of rows) {
      const label = (r.labels.match(/"([^"]*)"/)?.[1] ?? "all").padEnd(26);
      console.log(`  ${label}${String(r.count).padStart(8)}${ms(r.p50)}${ms(r.p95)}${ms(r.p99)}${ms(r.max)}`);
    }
  };
  console.log("\n================ summary ================");
  table("Reducer round trip", mRtt);
  table("Move fan-out (sender -> other players)", mFanout);
  table("Connect", mConnect);
  table("Subscription applied", mSubApplied);
  table("Load generator event loop lag", mLoopLag);
  console.log(`\nReducer outcomes\n${mCalls.render().split("\n").filter((l) => !l.startsWith("#")).map((l) => "  " + l).join("\n")}`);
  console.log(`\nGames\n${[mGamesStarted, mGamesFinished].map((m) => m.render().split("\n").filter((l) => !l.startsWith("#")).map((l) => "  " + l).join("\n")).join("\n")}`);
}

void main();
