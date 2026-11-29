// PopTag bomb, top-down 3/4 view: a round iron bomb with a lit fuse.
// Rendered by tools/pixel-art/build-fx.mjs inside a pixelfx checkout (src/fx/poptag/bomb.js).
import { cycle, fit, at, clamp, TAU, WHITE, hex, mix } from "../../core/index.js";
import { blobShadow, glint } from "../pickups/_lib.js";

export const meta = {
  name: "PopTag bomb",
  desc: "A round iron bomb breathing on its fuse: lit from the top left, a sparking fuse tip throwing sparks and smoke. hot: 1 pulses red and fast.",
  tags: ["poptag", "bomb", "fuse", "loop"],
  size: [48, 52],
  origin: [24, 32],
  duration: 1.2,
  loop: true,
  fps: 20,
  bg: "ground",
  options: {
    palette: ["#0e0b16", "#1b1728", "#2a2540", "#3c365c", "#555083", "#7d78b4", "#b4b0e4"],
    fire: ["#8a1f17", "#c9281f", "#f2561d", "#ff8a2a", "#ffc23d", "#ffe26b", "#fff3a6"],
    hot: 0,
    seed: 4,
  },
};

const INK = hex("#1b1426"), R = 7, METAL = ["#2e3648", "#4a5468", "#6e7a90", "#9aa6ba", "#d0d8e6"].map(hex);
const ROPE = ["#4a2c14", "#8e5c2c", "#d8a464"].map(hex);
// the fuse, from the collar up and to the right, ending at the burning tip
const FUSE = [[1, -8], [2, -10], [3, -11], [5, -12], [6, -14]];

function pulse(t, o) {
  const n = o.hot ? 4 : 1; // beats per loop
  return 0.5 - 0.5 * Math.cos((t / meta.duration) * TAU * n);
}

export function drawBack(p, t, o) {
  const k = pulse(t, o);
  blobShadow(p, 0.5, R + 0.5 + k * 0.6, 0.75, 6);
}

export function draw(p, t, o) {
  const C = fit(o.palette, 7), F = fit(o.fire, 7), k = pulse(t, o), hot = o.hot ? 1 : 0;
  // squash and stretch on each beat: wider and lower, then back
  const sx = 1 + k * (hot ? 0.12 : 0.07), sy = 1 - k * (hot ? 0.1 : 0.05), cy = (1 - sy) * R;
  const redK = hot ? 0.25 + 0.55 * k : 0;
  const RED = ["#3a0a14", "#6a101c", "#a01824", "#d42a30", "#ff5a50", "#ff9a8a", "#ffd0c8"].map(hex);

  // warm glow round the fuse, red glow round a hot bomb
  p.glow(6, -14, 10, F[4], 0.35);
  if (hot) p.glow(0, cy, 16, RED[4], 0.25 * k + 0.1);

  // the body: a lit sphere with an ink outline, a rim of reflected fuse light at the bottom right
  const lx = -0.55, ly = -0.65, lz = 0.52;
  p.shade(-R * sx - 2, -R * sy + cy - 2, R * sx + 2, R * sy + cy + 2, (x, y, out) => {
    const dx = x / (R * sx), dy = (y - cy) / (R * sy), d2 = dx * dx + dy * dy;
    const edge = Math.sqrt(d2) * R;
    if (edge > R + 0.95) return;
    if (edge > R - 0.05) { out.c = INK; return; }
    const z = Math.sqrt(Math.max(0, 1 - d2)), lam = clamp(dx * lx + dy * ly + z * lz);
    let c = at(C, 0.12 + lam * 0.82);
    // a band of reflected warm light on the lower right rim
    if (d2 > 0.62 && dx > 0.15 && dy > 0.1) c = mix(c, F[2], 0.35);
    if (redK) c = mix(c, at(RED, 0.15 + lam * 0.8), redK);
    out.c = c;
  });
  // specular highlight
  p.px(-3, -4 + cy, WHITE); p.px(-4, -4 + cy, C[6]); p.px(-3, -3 + cy, C[6]); p.px(-2, -5 + cy, C[5]);
  p.glow(-3, -4 + cy, 3, WHITE, 0.25);

  // the collar the fuse comes out of
  const top = -R * sy + cy;
  p.rect(-2, top - 2, 5, 3, INK);
  p.rect(-1, top - 1, 3, 1, METAL[3]);
  p.px(-1, top - 1, METAL[4]);
  p.px(1, top - 1, METAL[1]);

  // the fuse: a twisted rope, light and dark turns alternating
  for (let i = 0; i < FUSE.length - 1; i++) {
    const [x0, y0] = FUSE[i], [x1, y1] = FUSE[i + 1];
    p.line(x0, y0 + cy * 0.5, x1, y1 + cy * 0.5, (u) => ((i * 2 + Math.round(u * 2)) % 2 ? ROPE[1] : ROPE[2]));
  }
  const [tx, ty0] = FUSE[FUSE.length - 1], ty = ty0 + cy * 0.5;

  // the burning tip: a white-hot point that flickers, its glow, sparks thrown and falling, a thread of smoke
  const flick = 0.5 + 0.5 * Math.sin(t * TAU * 7) * Math.sin(t * TAU * 3.3);
  p.px(tx, ty, WHITE);
  p.px(tx + 1, ty, F[5]); p.px(tx, ty - 1, F[5]);
  if (flick > 0.4) p.px(tx - 1, ty - 1, F[6]);
  p.glow(tx + 0.5, ty + 0.5, 5 + flick * 2, F[5], 0.55);

  const sparkN = hot ? 10 : 6;
  cycle(t, meta.duration / (hot ? 3 : 2), sparkN, o.seed, (g) => 0.22 + g.next() * 0.18, (age, life, g) => {
    const u = age / life, a = -Math.PI / 2 + (g.next() - 0.5) * 2.6, sp = 26 + g.next() * 30;
    const x = tx + Math.cos(a) * sp * age, y = ty + Math.sin(a) * sp * age + 60 * age * age;
    const c = u < 0.3 ? WHITE : u < 0.65 ? F[5] : F[3];
    p.px(x, y, c);
    if (u < 0.5) p.dot(x - Math.cos(a), y - Math.sin(a), F[4], 0.6);
    p.glow(x + 0.5, y + 0.5, 2.5, F[4], 0.3 * (1 - u));
  });
  cycle(t, meta.duration, 3, o.seed + 7, 0.9, (age, life, g) => {
    const u = age / life, x = tx + Math.sin(u * 5 + g.next() * 6) * 1.5 + u * 2, y = ty - 2 - u * 12;
    p.disc(x, y, 0.8 + u * 1.6, hex("#6e6676"), 0.4 * (1 - u));
  });
  if (flick > 0.75) glint(p, tx, ty - 1, 2, F[6], 0.3);
}
