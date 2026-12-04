// Generates physics test vectors from the real TypeScript code, so the Python
// port can be checked bit for bit (tests/test_physics_golden.py).
//
//   node sql_server/tests/golden/gen_physics_vectors.mjs [seed] [out.json]
//
// Run from the repo root (uses the repo's esbuild to load src/shared/*.ts).
import { build } from "esbuild";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const seed = Number(process.argv[2] ?? 12345);
const out = process.argv[3] ?? path.join(here, "physics_vectors.json");

const bundle = await build({
  stdin: {
    contents: `export * from "./src/shared/physics.ts"; export * from "./src/shared/map.ts";`,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
});
const code = bundle.outputFiles[0].text;
const m = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));

// mulberry32: small seeded PRNG.
let s = seed >>> 0;
const rand = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (a) => a[Math.floor(rand() * a.length)];

const allBoxes = [];
for (let r = 0; r < m.ROWS; r++)
  for (let c = 0; c < m.COLS; c++) if (m.MAP[r][c] === m.Tile.Box) allBoxes.push([c, r]);
const someBoxes = () => allBoxes.filter(() => rand() < 0.5);
// Box sets go in the file as a bitmask over allBoxes (row-major MAP boxes).
const mask = (boxes) => { const set = new Set(boxes); return allBoxes.map((b) => (set.has(b) ? "1" : "0")).join(""); };

const STEP = m.STEP_MICROS;
const bombCases = [];
for (let i = 0; i < 2500; i++) {
  const boxes = someBoxes();
  const solid = m.solidWith(new Set(boxes.map(([c, r]) => m.boxKey(c, r))));
  let dirX, dirY;
  const kind = rand();
  if (kind < 0.15) [dirX, dirY] = pick([[1, 0], [-1, 0], [0, 1], [0, -1]]);
  else if (kind < 0.25) [dirX, dirY] = [rand() * 4 - 2, rand() * 4 - 2]; // not unit
  else {
    const a = rand() * Math.PI * 2;
    [dirX, dirY] = [Math.cos(a), Math.sin(a)];
  }
  const speed = pick([0, 1, 160, 260, 360, 600, rand() * 600, 1.5]);
  const elapsed = pick([
    0, 1, -5,
    Math.floor(rand() * 40) * 8333, Math.floor(rand() * 40) * 8334,
    Math.floor(rand() * 3_600_000), Math.round(STEP * Math.floor(rand() * 400)),
  ]);
  // Mostly on open ground near the player lanes, sometimes anywhere.
  const x = rand() < 0.8 ? 24 + Math.floor(rand() * m.COLS) * 48 + (rand() * 20 - 10) : rand() * m.MAP_W;
  const y = rand() < 0.8 ? 24 + Math.floor(rand() * m.ROWS) * 48 + (rand() * 20 - 10) : rand() * m.MAP_H;
  const motion = { x, y, dirX, dirY, speed };
  bombCases.push({ boxes: mask(boxes), motion, elapsed, out: m.bombPosition(motion, elapsed, solid) });
}

// Chained: kick, then restart from a later point (as explodeBomb does), then continue.
const chainCases = [];
for (let i = 0; i < 300; i++) {
  const boxes = someBoxes();
  const solid = m.solidWith(new Set(boxes.map(([c, r]) => m.boxKey(c, r))));
  const a = rand() * Math.PI * 2;
  const motion = { x: 24 + 48 * Math.floor(rand() * 15), y: 24 + 48 * Math.floor(rand() * 13), dirX: Math.cos(a), dirY: Math.sin(a), speed: pick([160, 260, 360, 600]) };
  const t1 = Math.floor(rand() * 2_000_000);
  const mid = m.bombPosition(motion, t1, solid);
  const fewer = boxes.filter(() => rand() < 0.9);
  const solid2 = m.solidWith(new Set(fewer.map(([c, r]) => m.boxKey(c, r))));
  const t2 = Math.floor(rand() * 2_000_000);
  chainCases.push({ boxes: mask(boxes), motion, t1, fewer: mask(fewer), t2, mid, out: m.bombPosition(mid, t2, solid2) });
}

const blastCases = [];
for (let i = 0; i < 1500; i++) {
  const boxes = someBoxes();
  const set = new Set(boxes.map(([c, r]) => m.boxKey(c, r)));
  const col = Math.floor(rand() * m.COLS), row = Math.floor(rand() * m.ROWS);
  const power = 1 + Math.floor(rand() * 8);
  blastCases.push({ boxes: mask(boxes), col, row, power, out: m.blast(col, row, power, (c, r) => set.has(m.boxKey(c, r))) });
}

const coneCases = [];
for (let i = 0; i < 3000; i++) {
  const dx = rand() * 100 - 50, dy = rand() * 100 - 50, a = rand() * Math.PI * 2;
  const fx = Math.cos(a), fy = Math.sin(a);
  coneCases.push({ dx, dy, fx, fy, out: m.isInKickCone(dx, dy, fx, fy) });
}

const pickCases = [];
for (const roll of [0, 4 / 14, 4 / 14 - 1e-12, 8 / 14, 12 / 14, 13 / 14, 13 / 14 + 1e-12, 0.999999999]) pickCases.push({ roll, out: m.pickPowerUp(roll) });
for (let i = 0; i < 500; i++) { const roll = rand(); pickCases.push({ roll, out: m.pickPowerUp(roll) }); }

const applyCases = [];
for (let i = 0; i < 500; i++) {
  const stats = { bombPower: 2 + Math.floor(rand() * 7), speed: 180 + 30 * Math.floor(rand() * 6), maxBombs: 1 + Math.floor(rand() * 6) };
  const kind = Math.floor(rand() * 7);
  applyCases.push({ stats, kind, out: m.applyPowerUp(stats, kind) });
}

// Hex of each double, so -0 and exact bits survive JSON.
const hex = (v) => { const b = Buffer.alloc(8); b.writeDoubleLE(v); return b.toString("hex"); };
const enc = (o) => JSON.stringify(o, (_k, v) => (typeof v === "number" && !Number.isInteger(v)) || Object.is(v, -0) ? { f: hex(v) } : v);
writeFileSync(out, enc({ seed, bombCases, chainCases, blastCases, coneCases, pickCases, applyCases }));
console.log(`wrote ${out}: ${bombCases.length} bomb, ${chainCases.length} chain, ${blastCases.length} blast cases`);
