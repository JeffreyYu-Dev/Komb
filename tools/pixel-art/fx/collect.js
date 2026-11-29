// PopTag pickup collect: a quick pop when a power-up is taken.
// The pop (flash, ring, curving twinkles) follows Sprite Fusion's open-source pickup
// (https://www.spritefusion.com/pixel-art-vfx/pickup), MIT License, Copyright (c) 2026 Hugo Duprez.
import { Lights, Rng, fit, clamp, ease, TAU, WHITE } from "../../core/index.js";
import { glint } from "../pickups/_lib.js";

export const meta = {
  name: "PopTag collect",
  desc: "A power-up is taken: a white flash and a cross of light, a ring snapping out, twinkles thrown on curving paths that brake and wink out.",
  tags: ["poptag", "pickup", "collect", "one-shot"],
  size: [56, 56],
  origin: [28, 28],
  duration: 0.7,
  loop: false,
  fps: 20,
  bg: "ground",
  options: { palette: ["#3a0a0e", "#701a14", "#a8301a", "#e0561e", "#ff8a2a", "#ffc46a", "#fff3a6"], seed: 3 },
};

export function create(o) {
  const C = fit(o.palette, 7), R = new Rng(o.seed), lights = new Lights();
  lights.add(0, 0, 20, C[5], 0.7, 0.25);
  lights.add(0, 0, 8, WHITE, 0.7, 0.06);
  const stars = Array.from({ length: 9 }, (_, i) => ({
    x: 0, y: 0, a: (i / 9) * TAU + R.range(-0.2, 0.2), sp: R.range(70, 110), turn: (i % 2 ? 1 : -1) * R.range(3, 5),
    life: R.range(0.35, 0.6), age: 0, c: i % 3 === 0 ? WHITE : i % 2 ? C[6] : C[5],
  }));
  let t = 0;
  return {
    update(dt) {
      t += dt;
      lights.update(dt);
      for (const s of stars) {
        if (s.age > s.life) continue;
        s.age += dt;
        s.a += s.turn * dt;
        const v = s.sp * Math.pow(clamp(1 - s.age / s.life), 2);
        s.x += Math.cos(s.a) * v * dt;
        s.y += Math.sin(s.a) * v * dt;
      }
    },
    draw(p) {
      if (t < 0.08) {
        const k = 1 - t / 0.08;
        p.circle(0, 0, 3 + 3 * (1 - k), WHITE);
        for (let d = 1; d < 9 * k + 2; d++) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) p.px(dx * (d + 3), dy * (d + 3), d < 4 ? WHITE : C[6]);
      }
      if (t < 0.3) {
        const u = t / 0.3, r = 3 + ease.outQuart(u) * 15;
        for (let a = 0; a < TAU; a += 0.07) p.dot(Math.cos(a) * r, Math.sin(a) * r, u < 0.35 ? WHITE : C[5], 1 - u);
      }
      for (const s of stars) {
        if (s.age > s.life) continue;
        const k = 1 - s.age / s.life;
        glint(p, s.x, s.y, Math.round(1 + k * 1.5), s.c, 0.35 * k);
      }
      lights.draw(p);
    },
  };
}
