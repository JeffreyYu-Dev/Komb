# PopTag

A multiplayer pixel-art party game. The client is Phaser + Vite; the server is a
TypeScript SpacetimeDB module.

## Layout

- `src/` — browser client (entry: `src/main.ts`, scenes in `src/scenes/`)
- `src/module_bindings/` — generated client bindings (`bun run spacetime:generate`)
- `spacetimedb/` — SpacetimeDB module (tables, reducers, views)
- `src/shared/` and `spacetimedb/src/shared/` — map/physics code used by both sides; keep them identical (`bun run check:shared`)
- `tools/pixel-art/` — scripts that generate the art in `src/public/assets/pixel-art/`
- `loadtest/` — bot load test with Prometheus/Grafana monitoring

## Run

```bash
bun install
bun run dev                    # client at http://localhost:5173
bun run spacetime:publish      # publish the module to maincloud
bun run spacetime:generate     # regenerate bindings after changing the module
```

Add `?local` to the URL to connect to a local `spacetime start` server instead.
