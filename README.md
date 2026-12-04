# Komb

A multiplayer pixel-art party game. The client is Phaser + Vite; the server is a
TypeScript SpacetimeDB module. A FastAPI + SQLite version of the server lives in
`sql_server/` for comparison.

## Layout

- `src/` — browser client (entry: `src/main.ts`, scenes in `src/scenes/`)
- `src/module_bindings/` — generated client bindings (`npm run spacetime:generate`)
- `src/backend/` — the two backends the client can talk to (SpacetimeDB, SQL server)
- `spacetimedb/` — SpacetimeDB module (tables, reducers, views)
- `src/shared/` and `spacetimedb/src/shared/` — map/physics code used by both sides; keep them identical (`npm run check:shared`)
- `sql_server/` — FastAPI + SQLite twin of the module
- `tools/pixel-art/` — scripts that generate the art in `src/public/assets/pixel-art/`
- `loadtest/` — bot load tests and the SpacetimeDB vs SQL comparison (see `loadtest/README.md`)

`bun` works in place of `npm` for every command below.

## Run locally with SpacetimeDB

### Once

1. Install the SpacetimeDB CLI (see https://spacetimedb.com/install):

   ```bash
   curl -sSf https://install.spacetimedb.com | sh
   ```

2. Install dependencies for the client and for the module:

   ```bash
   npm install
   ```

   ```bash
   npm install --prefix spacetimedb
   ```

### Every time

1. Start a local SpacetimeDB server and leave it running. It listens on
   `http://127.0.0.1:3000` and keeps its data between restarts.

   ```bash
   spacetime start
   ```

2. In a second terminal, publish the module to it. This builds `spacetimedb/`
   and creates (or updates) a database named `komb`:

   ```bash
   npm run spacetime:publish:local
   ```

3. Start the client:

   ```bash
   npm run dev
   ```

4. Open **http://localhost:5173/?local**. The `?local` flag points the
   client at `ws://localhost:3000` and the `komb` database. Without it, the
   client connects to maincloud (or whatever `.env` sets).

Each browser tab is its own player, so open a few tabs to fill a lobby.

### After changing the module

Republish, and regenerate the client bindings if you changed tables,
reducers or views:

```bash
npm run spacetime:publish:local
```

```bash
npm run spacetime:generate
```

If publishing fails with a schema conflict, wipe the local database and
publish again:

```bash
npm run spacetime:publish:local -- --delete-data=always --yes
```

### Looking inside

```bash
spacetime logs komb --server local -f
```

```bash
spacetime sql komb --server local "SELECT * FROM game"
```

## Other ways to run

| Target | Publish / start | Open |
|---|---|---|
| Maincloud (production) | `npm run spacetime:publish` | http://localhost:5173 |
| Any SpacetimeDB server | `spacetime publish <db> --server <url>` | `http://localhost:5173/?host=ws://…&db=<db>` |
| FastAPI + SQLite server | `cd sql_server && python -m venv .venv && .venv/bin/pip install -e . && .venv/bin/python -m komb_sql --db dev.sqlite --port 8000` | http://localhost:5173/?backend=sql |

All connection settings are in `src/config.ts`.
