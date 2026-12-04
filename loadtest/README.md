# Load testing Poptag

Headless bots play Poptag through the real SpacetimeDB TypeScript SDK and the
same generated `src/module_bindings` the browser uses. Each bot has its own
WebSocket connection and anonymous identity. Bots form lobbies, ready up, and
play full games: they walk (movePlayer at the client's 20 Hz), drop and kick
bombs, and chat. When a game ends they play another. Prometheus and Grafana
graph what the bots measure next to SpacetimeDB's own server metrics.

## Run it

By default the bots play on the **live Maincloud `poptag` database**, the one
real players use. Anyone playing at the same time shares the load, and each
bot leaves a permanent row in the `player` table (named `bot0_0` and so on).
Each run also uses Maincloud energy.

```bash
npm run monitoring:up                              # Prometheus :9090, Grafana :3001
npm run loadtest -- --bots=8 --duration=60         # live Maincloud poptag
```

Against a local server (gives the full dashboard, including server metrics):

```bash
spacetime start                                    # local server, port 3000
npm run spacetime:publish:local -- poptag --yes    # publish the module
npm run loadtest -- --local --bots=100 --duration=120
```

Open <http://localhost:3001>. The "Poptag load test" dashboard is the home
page. You don't need to log in to view it; log in as admin/admin to edit.

| Option            | Env                   | Default               |                                                                 |
| ----------------- | --------------------- | --------------------- | --------------------------------------------------------------- |
| `--bots`          | `POPTAG_BOTS`         | 20                    | total bots                                                      |
| `--group`         | `POPTAG_GROUP`        | 4                     | players per lobby/game (1-4)                                    |
| `--ramp`          | `POPTAG_RAMP`         | 10                    | seconds to spread lobby creation over                           |
| `--duration`      | `POPTAG_DURATION`     | 120                   | seconds to run after the ramp                                   |
| `--max-game`      | `POPTAG_MAX_GAME`     | 90                    | host ends a game early after this many seconds                  |
| `--move-hz`       | `POPTAG_MOVE_HZ`      | 20                    | movePlayer rate per bot (client sends every 50 ms)              |
| `--local`         |                       |                       | use ws://localhost:3000 instead of Maincloud                    |
| `--host` / `--db` | `POPTAG_HOST` / `_DB` | wss://maincloud.spacetimedb.com, poptag |                                         |
| `--metrics-port`  | `POPTAG_METRICS_PORT` | 9464                  |                                                                 |
| `--linger`        |                       | 10                    | keep /metrics up after the run so Prometheus gets a last scrape |

The bots print a percentile summary when they finish. Press Ctrl-C to stop
early; they leave their lobbies cleanly.

## What is measured

The bots measure:
- `poptag_reducer_rtt_seconds{reducer}`: time from sending a reducer call to
  getting its result.
- `poptag_move_fanout_seconds`: time from bot A sending movePlayer to bot B in
  the same game receiving A's new position. This is the lag players feel.
  The bots share a process, so the clock is exact.
- Connect time, subscription-applied time, failed calls (rejected = SenderError,
  error = connection), games per minute, and row updates received per table.
- `poptag_loadgen_event_loop_lag_seconds`: if this rises past about 20 ms, the
  bot process is the bottleneck, not the server. Run several bot processes with
  different `--metrics-port` values and add them to `prometheus/prometheus.yml`.

SpacetimeDB reports (`/v1/metrics`, local server only; Maincloud doesn't expose it): transactions/s per reducer, reducer time
plus subscription update time, queue wait, transaction CPU, bytes sent to
clients, view rows rewritten, V8 heap, and table sizes.

A database runs its reducers one at a time. The "Module busy" panel near 100%
means this database has hit its throughput limit.

## Comparing SpacetimeDB with the SQL server

`compare.ts` runs the same bots against SpacetimeDB and the FastAPI + SQLite
server in `sql_server/`, through the game's own adapters (`src/backend/*`). It
steps up the number of games (4 bots each, `movePlayer` at 20 Hz, no bombs, so
games never end) and records, per step: move round trip, move fan-out to the
other players, committed moves/s, and server CPU and memory. Both servers run on
this machine, so there is no network in the numbers.

```bash
spacetime start                                    # local SpacetimeDB, port 3000
npm run loadtest:compare -- --backend spacetime    # publishes poptag-bench (wipes it) and runs
npm run loadtest:compare -- --backend sql          # starts its own SQL server on :8100
```

Options: `--steps 1,2,4,8,16,32,48,64` (games), `--rate 20` (moves/s per bot),
`--warmup 5` and `--measure 20` (seconds per step), `--workers 4` (bot
processes), `--sync normal|full|off` (SQLite durability). Results go to
`loadtest/results/<backend>-<time>.json`.

Charts (newest result of each backend):

```bash
python3 -m venv loadtest/.venv && loadtest/.venv/bin/pip install matplotlib
loadtest/.venv/bin/python loadtest/plot.py
```

This writes `loadtest/results/overview.png` and one PNG per metric. If a step's
`generatorLoopP99Ms` is above ~20 ms, the bots were the bottleneck, not the
server: close other apps or add `--workers`.
