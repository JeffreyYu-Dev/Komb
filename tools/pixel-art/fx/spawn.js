// PopTag player spawn: a beam drops onto the floor, a ring of light runs out, sparkles lift away.
// palette: the player's colour ramp.
import { fit, clamp, ease, rand, TAU, WHITE } from "../../core/index.js";
import { glint } from "../pickups/_lib.js";

export const meta = {
  name: "PopTag spawn",
  desc: "A column of light slams down onto the spawn spot and pinches shut, a ring of light runs out across the floor, sparkles drift up out of it.",
  tags: ["poptag", "spawn", "light", "one-shot"],
  size: [56, 80],
  origin: [28, 64],
  duration: 1.1,
  loop: false,
  fps: 20,
  bg: "ground",
  options: { palette: ["#3a0a14", "#a32a35", "#e2483c", "#ff8467", "#ffc8b8"], seed: 6 },
};

const DROP = 0.08, HOLD = 0.35;

export function draw(p, t, o) {
  const C = fit(o.palette, 5);
  // the beam: drops from the top, holds, then pinches to a line and is gone
  if (t < HOLD + 0.2) {
    const top = -60, bottom = t < DROP ? top + (0 - top) * ease.inQuad(t / DROP) : 0;
    const w = t < HOLD ? 6 : 6 * (1 - ease.inQuad((t - HOLD) / 0.2));
    for (let y = top; y < bottom; y++) {
      const fade = clamp((y - top) / 18);
      for (let x = -Math.ceil(w); x <= Math.ceil(w); x++) {
        const u = Math.abs(x) / Math.max(0.5, w);
        if (u > 1) continue;
        // a white core, then the player's colour, deeper towards the edges
        p.blend(x, y, u < 0.25 ? WHITE : u < 0.55 ? C[3] : C[2], fade * (u < 0.25 ? 0.95 : u < 0.55 ? 0.85 : 0.7));
      }
    }
    p.glowLine(0, top + 10, 0, bottom, 10, C[3], 0.35 * (w / 6));
  }
  // the landing: a flash and a ring on the floor
  if (t > DROP && t < DROP + 0.5) {
    const u = (t - DROP) / 0.5, r = 4 + ease.outQuart(u) * 18;
    for (let a = 0; a < TAU; a += 0.05) p.dot(Math.cos(a) * r, Math.sin(a) * r * 0.45, u < 0.3 ? WHITE : C[2], 1 - u);
    if (u < 0.15) p.ellipse(0, 0, 8, 3, WHITE);
    p.glow(0, 0, 16, C[3], 0.5 * (1 - u));
  }
  // sparkles lift out of the ring
  for (let i = 0; i < 12; i++) {
    const born = DROP + (i / 12) * 0.4, life = 0.45 + rand(i, o.seed, 1) * 0.25, age = t - born;
    if (age < 0 || age > life) continue;
    const k = Math.sin((age / life) * Math.PI);
    const x = (rand(i, o.seed, 2) - 0.5) * 30, y = (rand(i, o.seed, 3) - 0.5) * 8 - age * (22 + rand(i, o.seed, 4) * 26);
    glint(p, x, y, Math.max(1, Math.round(2 * k)), i % 2 ? WHITE : C[4], 0.35 * k);
  }
}
