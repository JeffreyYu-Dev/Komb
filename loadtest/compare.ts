// Side-by-side load test: the same bots against SpacetimeDB and the FastAPI +
// SQLite server in sql_server/. (bots.ts is the SpacetimeDB-only soak test
// with live Grafana graphs; this one steps the load up and writes results to
// compare, see plot.py.)
//
//   npm run loadtest:compare -- --backend sql
//   npm run loadtest:compare -- --backend spacetime   # needs `spacetime start`
//
// Bots play in games of 4. Each bot sends movePlayer at --rate Hz (open loop,
// like the real client), and the run steps through --steps game counts. Both
// backends are driven through the game's own adapters (src/backend/*), so the
// client side of the measurement is identical.
//
// One file, two roles: the orchestrator (default) starts the server, forks
// worker processes, samples server CPU and writes loadtest/results/<backend>-<time>.json;
// a worker (--worker, forked) runs whole games, so every bot of a game shares
// one clock and the fan-out latency (mover -> server -> other players) is exact.
import { fork, spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cpus, totalmem, platform, release } from "node:os";
import { performance, monitorEventLoopDelay } from "node:perf_hooks";
import { connectSpacetime } from "../src/backend/spacetime";
import { connectSql } from "../src/backend/sql/client";
import type { Backend, BackendHooks, Reducers, ViewName, ViewRows } from "../src/backend/types";

// The bundle lives in loadtest/dist/, so the repo is two levels up.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

type BackendName = "spacetime" | "sql";

interface Config {
  backend: BackendName;
  host: string;
  db: string;
  rate: number; // moves per second per bot
  warmupMs: number;
  measureMs: number;
  steps: number[]; // games per step
  workers: number;
  sync: string; // SQL synchronous mode
}

// ---------- stats ----------

interface Summary {
  count: number;
  mean: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  max: number;
}

function summarize(xs: number[]): Summary {
  if (xs.length === 0) return { count: 0, mean: NaN, p50: NaN, p90: NaN, p95: NaN, p99: NaN, max: NaN };
  const s = Float64Array.from(xs).sort();
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  let sum = 0;
  for (const x of s) sum += x;
  return { count: s.length, mean: sum / s.length, p50: at(0.5), p90: at(0.9), p95: at(0.95), p99: at(0.99), max: s[s.length - 1] };
}

// What a worker reports for its games.
interface WorkerReport {
  sent: number; // moves sent during the window
  ok: number; // of those, how many the server confirmed
  failed: number;
  pending: number; // still unanswered when the window closed
  rtt: number[]; // send -> result, ms
  fanout: number[]; // send -> another player's copy updated, ms
  missedFanout: number; // moves no other player ever saw (counted per observer)
  cpuMs: number; // this worker's CPU time during the window
  loopP99Ms: number; // event-loop delay: high means the generator itself was the bottleneck
  setupMs: number;
}

// ---------- worker: bots ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(f: () => T | null | undefined | false, timeoutMs: number, what: string): Promise<T> {
  const end = performance.now() + timeoutMs;
  for (;;) {
    const v = f();
    if (v) return v;
    if (performance.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(15);
  }
}

class Bot {
  backend!: Backend;
  idHex = "";
  private applied = false;
  // Fan-out matching, shared by the bots of one game.
  constructor(
    readonly name: string,
    private readonly game: GameRun,
    cfg: Config,
  ) {
    const hooks: BackendHooks = {
      connected: (id) => {
        this.idHex = id.toHexString();
      },
      disconnected: () => {},
      applied: () => {
        this.applied = true;
      },
      row: (view, event, row) => {
        if (view === "gamePlayerPos" && event !== "delete") {
          const p = row as ViewRows["gamePlayerPos"];
          this.game.observe(this, p.id.toHexString(), p.x);
        }
      },
    };
    const opts = { host: cfg.host, db: cfg.db, token: undefined, hooks };
    this.backend = cfg.backend === "spacetime" ? connectSpacetime(opts) : connectSql(opts);
  }

  ready() {
    return until(() => this.applied && this.idHex, 20_000, `${this.name} to connect`);
  }

  get reducers(): Reducers {
    return this.backend.reducers;
  }

  first<V extends ViewName>(view: V): ViewRows[V] | null {
    for (const r of this.backend.rows(view)) return r;
    return null;
  }

  ownPos() {
    for (const p of this.backend.rows("gamePlayerPos")) if (p.id.toHexString() === this.idHex) return p;
    return null;
  }
}

class GameRun {
  bots: Bot[] = [];
  private timers: ReturnType<typeof setInterval>[] = [];
  // (mover id | f32 x) -> send time. Every move changes x, so keys are unique
  // within the time a move can take to arrive.
  private sentAt = new Map<string, number>();
  private seen = new Map<string, number>(); // key -> observers that saw it

  constructor(
    readonly index: number,
    private readonly cfg: Config,
    private readonly stats: WorkerStats,
  ) {}

  async setup() {
    this.bots = [0, 1, 2, 3].map((i) => new Bot(`g${this.index}b${i}`, this, this.cfg));
    await Promise.all(this.bots.map((b) => b.ready()));
    const [host, ...rest] = this.bots;
    await host.reducers.createLobby({ username: host.name });
    const code = (await until(() => host.first("myLobby"), 10_000, "the lobby")).code;
    for (const b of rest) await b.reducers.joinLobby({ username: b.name, code });
    await Promise.all(this.bots.map((b) => b.reducers.toggleReady({})));
    await host.reducers.startGame({});
    await until(() => this.bots.every((b) => b.ownPos()), 15_000, "spawn positions");
    // Nobody can move during the start countdown (GAME.countdownMicros).
    await sleep(3_300);
  }

  start() {
    const period = 1000 / this.cfg.rate;
    this.bots.forEach((bot, i) => {
      const spawn = bot.ownPos()!;
      let seq = 0;
      const tick = () => {
        seq++;
        // Wobble up to 8 px inside the spawn tile; the server accepts any
        // position (moves are client-authoritative), so no pathing is needed.
        const x = spawn.x + ((seq % 400) + 1) * 0.02;
        const key = `${bot.idHex}|${Math.fround(x)}`;
        const t0 = performance.now();
        const measuring = this.stats.measuring;
        this.sentAt.set(key, t0);
        if (measuring) this.stats.sent++;
        bot.reducers.movePlayer({ x, y: spawn.y }).then(
          () => {
            if (!measuring) return;
            this.stats.ok++;
            this.stats.rtt.push(performance.now() - t0);
          },
          () => {
            if (measuring) this.stats.failed++;
          },
        );
      };
      // Spread the bots over the period so a game doesn't send in bursts.
      setTimeout(() => this.timers.push(setInterval(tick, period)), (period * i) / 4 + Math.random() * 5);
    });
    // Forget moves nobody will report any more.
    this.timers.push(
      setInterval(() => {
        const old = performance.now() - 5_000;
        for (const [k, t] of this.sentAt) {
          if (t >= old) continue;
          if (this.stats.measuring && (this.seen.get(k) ?? 0) < this.bots.length - 1) this.stats.missedFanout++;
          this.sentAt.delete(k);
          this.seen.delete(k);
        }
      }, 1_000),
    );
  }

  observe(observer: Bot, moverHex: string, x: number) {
    if (moverHex === observer.idHex) return;
    const key = `${moverHex}|${x}`;
    const t0 = this.sentAt.get(key);
    if (t0 === undefined) return;
    this.seen.set(key, (this.seen.get(key) ?? 0) + 1);
    if (this.stats.measuring && t0 >= this.stats.windowStart) this.stats.fanout.push(performance.now() - t0);
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  async leave() {
    await Promise.allSettled(this.bots.map((b) => b.reducers.leaveGame({})));
    await Promise.allSettled(this.bots.map((b) => b.reducers.leaveLobby({})));
  }
}

class WorkerStats {
  measuring = false;
  windowStart = 0;
  sent = 0;
  ok = 0;
  failed = 0;
  rtt: number[] = [];
  fanout: number[] = [];
  missedFanout = 0;
}

async function runWorker() {
  const msg = await new Promise<{ cfg: Config; games: number[] }>((r) => process.once("message", r as never));
  const { cfg, games } = msg;
  const stats = new WorkerStats();
  const runs = games.map((g) => new GameRun(g, cfg, stats));
  const t0 = performance.now();
  // Set games up a few at a time so connection bursts don't skew setup.
  for (let i = 0; i < runs.length; i += 4) await Promise.all(runs.slice(i, i + 4).map((r) => r.setup()));
  const setupMs = performance.now() - t0;
  for (const r of runs) r.start();
  process.send!({ type: "ready" });

  const loop = monitorEventLoopDelay({ resolution: 10 });
  let cpu0 = process.cpuUsage();
  process.on("message", async (m: { type: string }) => {
    if (m.type === "start") {
      stats.measuring = true;
      stats.windowStart = performance.now();
      cpu0 = process.cpuUsage();
      loop.enable();
    } else if (m.type === "stop") {
      stats.measuring = false;
      const cpu = process.cpuUsage(cpu0);
      loop.disable();
      const report: WorkerReport = {
        sent: stats.sent,
        ok: stats.ok,
        failed: stats.failed,
        pending: stats.sent - stats.ok - stats.failed,
        rtt: stats.rtt,
        fanout: stats.fanout,
        missedFanout: stats.missedFanout,
        cpuMs: (cpu.user + cpu.system) / 1000,
        loopP99Ms: loop.percentile(99) / 1e6,
        setupMs,
      };
      process.send!({ type: "report", report });
    } else if (m.type === "quit") {
      for (const r of runs) r.stop();
      await Promise.race([Promise.all(runs.map((r) => r.leave())), sleep(5_000)]);
      process.exit(0);
    }
  });
}

// ---------- orchestrator ----------

function arg(name: string, fallback: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

/** Total CPU seconds a process has used (user + system). */
function cpuSeconds(pid: number): number {
  const out = execFileSync("ps", ["-o", "time=", "-p", String(pid)]).toString().trim();
  // [[hh:]mm:]ss.ss
  return out.split(":").reduce((acc, part) => acc * 60 + parseFloat(part), 0);
}

function rssMb(pid: number): number {
  return parseInt(execFileSync("ps", ["-o", "rss=", "-p", String(pid)]).toString().trim(), 10) / 1024;
}

function listenerPid(port: number): number {
  const out = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]).toString().trim();
  return parseInt(out.split("\n")[0], 10);
}

async function startSqlServer(cfg: Config, dir: string): Promise<{ proc: ChildProcess; pid: number }> {
  const port = new URL(cfg.host).port;
  const dbFile = join(dir, "bench.sqlite");
  for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) rmSync(f, { force: true });
  const log = openSync(join(dir, "sql-server.log"), "w");
  const proc = spawn(
    join(ROOT, "sql_server/.venv/bin/python"),
    ["-m", "poptag_sql", "--db", dbFile, "--port", port, "--sync", cfg.sync],
    { cwd: ROOT, env: { ...process.env, PYTHONPATH: join(ROOT, "sql_server") }, stdio: ["ignore", log, log] },
  );
  const http = cfg.host.replace(/^ws/, "http").replace(/\/ws$/, "");
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${http}/health`)).ok) break;
    } catch {
      await sleep(100);
    }
  }
  return { proc, pid: proc.pid! };
}

function resetSpacetime(cfg: Config) {
  execFileSync(
    "spacetime",
    ["publish", cfg.db, "--server", "local", "--module-path", "spacetimedb", "--delete-data=always", "--yes"],
    { cwd: ROOT, stdio: "ignore" },
  );
  return listenerPid(parseInt(new URL(cfg.host).port, 10));
}

interface StepResult {
  games: number;
  bots: number;
  offeredPerSec: number;
  achievedPerSec: number;
  sent: number;
  ok: number;
  failed: number;
  pending: number;
  rtt: Summary;
  fanout: Summary;
  missedFanout: number;
  serverCpuCores: number; // average cores busy during the window
  serverRssMb: number;
  generatorCpuCores: number;
  generatorLoopP99Ms: number;
  setupMs: number;
}

async function runStep(cfg: Config, games: number, serverPid: number): Promise<StepResult> {
  const nWorkers = Math.min(cfg.workers, games);
  const self = fileURLToPath(import.meta.url);
  const workers = Array.from({ length: nWorkers }, () => fork(self, ["--worker"], { stdio: "inherit" }));
  const assign = workers.map((_, w) => Array.from({ length: games }, (_, g) => g).filter((g) => g % nWorkers === w));
  const ready = workers.map((w) => new Promise((r) => w.once("message", r)));
  workers.forEach((w, i) => w.send({ cfg, games: assign[i] }));
  const t0 = performance.now();
  await Promise.all(ready);
  const setupMs = performance.now() - t0;
  await sleep(cfg.warmupMs);

  const cpu0 = cpuSeconds(serverPid);
  const w0 = performance.now();
  workers.forEach((w) => w.send({ type: "start" }));
  let rss = 0;
  const sampler = setInterval(() => (rss = Math.max(rss, rssMb(serverPid))), 1_000);
  await sleep(cfg.measureMs);
  const reports = workers.map((w) => new Promise<WorkerReport>((r) => w.once("message", (m: { report: WorkerReport }) => r(m.report))));
  workers.forEach((w) => w.send({ type: "stop" }));
  const cpu1 = cpuSeconds(serverPid);
  const wallS = (performance.now() - w0) / 1000;
  clearInterval(sampler);
  rss = Math.max(rss, rssMb(serverPid));
  const rs = await Promise.all(reports);

  const exited = workers.map((w) => new Promise((r) => w.once("exit", r)));
  workers.forEach((w) => w.send({ type: "quit" }));
  await Promise.race([Promise.all(exited), sleep(10_000)]);
  for (const w of workers) if (w.exitCode === null) w.kill();

  const sum = (f: (r: WorkerReport) => number) => rs.reduce((a, r) => a + f(r), 0);
  const window = cfg.measureMs / 1000;
  return {
    games,
    bots: games * 4,
    offeredPerSec: games * 4 * cfg.rate,
    achievedPerSec: sum((r) => r.ok) / window,
    sent: sum((r) => r.sent),
    ok: sum((r) => r.ok),
    failed: sum((r) => r.failed),
    pending: sum((r) => r.pending),
    rtt: summarize(rs.flatMap((r) => r.rtt)),
    fanout: summarize(rs.flatMap((r) => r.fanout)),
    missedFanout: sum((r) => r.missedFanout),
    serverCpuCores: (cpu1 - cpu0) / wallS,
    serverRssMb: rss,
    generatorCpuCores: sum((r) => r.cpuMs) / 1000 / window,
    generatorLoopP99Ms: Math.max(...rs.map((r) => r.loopP99Ms)),
    setupMs,
  };
}

function gitSha() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT }).toString().trim();
  } catch {
    return "unknown";
  }
}

async function runOrchestrator() {
  const backend = arg("backend", "sql") as BackendName;
  const cfg: Config = {
    backend,
    host: arg("host", backend === "sql" ? "ws://127.0.0.1:8100/ws" : "ws://127.0.0.1:3000"),
    db: arg("db", backend === "sql" ? "sqlite" : "poptag-bench"),
    rate: Number(arg("rate", "20")),
    warmupMs: Number(arg("warmup", "5")) * 1000,
    measureMs: Number(arg("measure", "20")) * 1000,
    steps: arg("steps", "1,2,4,8,16,32").split(",").map(Number),
    workers: Number(arg("workers", "4")),
    sync: arg("sync", "normal"),
  };
  const outDir = join(ROOT, "loadtest/results");
  mkdirSync(outDir, { recursive: true });

  let server: ChildProcess | null = null;
  let pid: number;
  if (backend === "sql") {
    const s = await startSqlServer(cfg, outDir);
    server = s.proc;
    pid = s.pid;
  } else {
    pid = resetSpacetime(cfg);
  }
  console.log(`${backend}: server pid ${pid}, ${cfg.rate} moves/s per bot, steps ${cfg.steps.join(",")}`);

  const steps: StepResult[] = [];
  try {
    for (const games of cfg.steps) {
      const r = await runStep(cfg, games, pid);
      steps.push(r);
      console.log(
        `  ${String(games).padStart(3)} games  ${r.achievedPerSec.toFixed(0).padStart(5)}/${r.offeredPerSec} moves/s` +
          `  rtt p50 ${r.rtt.p50.toFixed(1)} p99 ${r.rtt.p99.toFixed(1)} ms` +
          `  fanout p50 ${r.fanout.p50.toFixed(1)} p99 ${r.fanout.p99.toFixed(1)} ms` +
          `  server ${r.serverCpuCores.toFixed(2)} cores ${r.serverRssMb.toFixed(0)} MB` +
          `  gen loop p99 ${r.generatorLoopP99Ms.toFixed(0)} ms  failed ${r.failed} pending ${r.pending}`,
      );
      await sleep(2_000); // let disconnects settle
    }
  } finally {
    server?.kill();
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const label = backend === "sql" ? `sql-${cfg.sync}` : "spacetime";
  const file = join(outDir, `${label}-${stamp}.json`);
  writeFileSync(
    file,
    JSON.stringify(
      {
        backend: label,
        config: cfg,
        machine: { cpu: cpus()[0]?.model, cores: cpus().length, memGb: totalmem() / 2 ** 30, os: `${platform()} ${release()}`, node: process.version },
        git: gitSha(),
        at: new Date().toISOString(),
        steps,
      },
      null,
      2,
    ),
  );
  console.log(`wrote ${file}`);
  process.exit(0);
}

if (process.argv.includes("--worker")) void runWorker();
else void runOrchestrator();
