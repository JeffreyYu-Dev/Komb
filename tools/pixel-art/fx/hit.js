// PopTag player hit: a white burst star, a ring and little stars knocked out, spinning off and falling.
import { Lights, Rng, fit, clamp, ease, TAU, WHITE, hex } from "../../core/index.js";

export const meta = {
  name: "PopTag hit",
  desc: "Caught in a blast: a jagged white burst flashes, a ring snaps out, little stars are knocked out on arcs, spin, fall and wink out.",
  tags: ["poptag", "hit", "impact", "stars", "one-shot"],
  size: [136, 84],
  origin: [68, 42],
  duration: 0.8,
  loop: false,
  fps: 20,
  bg: "ground",
  options: { palette: ["#5e3a0c", "#a8680f", "#e8a218", "#ffd23c", "#fff08a"], seed: 9 },
};

const INK = hex("#1b1426");

// a 5-point star of radius r, rotated by a
function star(p, x, y, r, a, c) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 ? r * 0.45 : r, an = a + (i / 10) * TAU - Math.PI / 2;
    pts.push([x + Math.cos(an) * rr, y + Math.sin(an) * rr]);
  }
  p.poly(pts, INK);
  const inner = pts.map(([px, py]) => [x + (px - x) * 0.7, y + (py - y) * 0.7]);
  p.poly(inner, c);
}

export function create(o) {
  const C = fit(o.palette, 5), R = new Rng(o.seed), lights = new Lights();
  lights.add(0, -4, 18, C[3], 0.5, 0.2);
  const stars = Array.from({ length: 6 }, (_, i) => {
    const a = -Math.PI / 2 + ((i - 2.5) / 2.5) * 1.3 + R.range(-0.15, 0.15), sp = R.range(70, 110);
    return { x: 0, y: -6, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, rot: R.range(0, TAU), va: R.range(-12, 12), life: R.range(0.5, 0.75), r: R.range(4, 5.2) };
  });
  let t = 0;
  return {
    update(dt) {
      t += dt;
      lights.update(dt);
      for (const s of stars) {
        s.vy += 260 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.rot += s.va * dt;
      }
    },
    draw(p) {
      // the burst: a jagged star of white that shrinks away
      if (t < 0.14) {
        const k = 1 - ease.inQuad(t / 0.14), pts = [];
        for (let i = 0; i < 16; i++) {
          const r = (i % 2 ? 5 : 11 + (i % 4) * 2) * k, an = (i / 16) * TAU + 0.2;
          pts.push([Math.cos(an) * r, -4 + Math.sin(an) * r]);
        }
        p.poly(pts, t < 0.05 ? WHITE : C[4]);
        p.glow(0, -4, 14, C[4], 0.5 * k);
      }
      if (t < 0.3) {
        const u = t / 0.3, r = 6 + ease.outQuart(u) * 16;
        for (let a = 0; a < TAU; a += 0.06) p.dot(Math.cos(a) * r, -4 + Math.sin(a) * r, u < 0.4 ? WHITE : C[3], 1 - u);
      }
      for (const s of stars) {
        const u = t / s.life;
        if (u >= 1) continue;
        star(p, s.x, s.y, s.r * (u > 0.7 ? 1 - (u - 0.7) / 0.3 : 1), s.rot, u < 0.2 ? WHITE : C[3]);
        p.glow(s.x, s.y, 4, C[3], 0.25 * (1 - u));
      }
      lights.draw(p);
    },
  };
}
