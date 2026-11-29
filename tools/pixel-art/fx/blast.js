// PopTag blast, one 24 px cell of the cross-shaped explosion, top-down 3/4 view.
// part: "center", "arm-h", "arm-v", "end-r", "end-u", "end-d" (flip end-r for the left end).
// The fire puffs that rise and cool into smoke use pixelfx's Particles (adapted from Sprite Fusion's
// open-source explosion, https://www.spritefusion.com/pixel-art-vfx/explosion, MIT, (c) 2026 Hugo Duprez).
import { Particles, Lights, P, PF, Rng, fit, at, clamp, ease, TAU, WHITE, hex, rgb } from "../../core/index.js";

export const meta = {
  name: "PopTag blast cell",
  desc: "One cell of a cross-shaped blast: a white-hot jet that swells and gutters out, flame puffs cooling into smoke, sparks and embers, a fading scorch.",
  tags: ["poptag", "explosion", "fire", "blast", "one-shot"],
  size: [56, 84],
  origin: [28, 56],
  duration: 2.4,
  loop: false,
  fps: 20,
  bg: "ground",
  options: {
    palette: ["#4a1712", "#8a1f17", "#c9281f", "#f2561d", "#ff8a2a", "#ffc23d", "#ffe26b", "#fff3a6"],
    part: "center",
    seed: 3,
  },
};

const HALF = 12; // half a cell
const PEAK = 0.04, GONE = 0.5; // the jet swells by PEAK and is out by GONE
const SOOT = hex("#17121d");

// Jet half-width at time t: snaps open, holds, then gutters out.
function width(t) {
  if (t < PEAK) return 7.5 * ease.outQuart(t / PEAK);
  return 7.5 * Math.pow(clamp(1 - (t - PEAK) / (GONE - PEAK)), 0.7);
}

// The jet's shape for a part, as a signed "distance inside" function in local px (>0 is inside).
// Wobble along the jet is periodic over a cell, so neighbouring cells meet without a seam.
function inside(part, x, y, w, t) {
  const along = (a, across) => {
    const wob = 0.9 * Math.sin((a / (2 * HALF)) * TAU * 2 + t * 28) + 0.6 * Math.sin((a / (2 * HALF)) * TAU * 3 - t * 19);
    return w + wob * (w / 7.5) - Math.abs(across);
  };
  const end = (a, across) => {
    // the jet runs in from the cell edge (a = -HALF) to a rounded, flickering tip
    const tip = 3 + w * 0.55 + Math.sin(t * 31) * 0.8;
    const body = along(a, across);
    if (a < tip - w) return body;
    const dx = a - (tip - w), r = w - dx * dx / (2 * w) - Math.abs(across) * 0.15;
    return Math.min(body, r - Math.abs(across));
  };
  switch (part) {
    case "arm-h": return along(x, y);
    case "arm-v": return along(y, x);
    case "end-r": return end(x, y);
    case "end-u": return end(-y, x);
    case "end-d": return end(y, x);
    default: {
      // the centre: both jets plus a fireball that bulges out early
      const ball = (w * 1.25 + (t < 0.15 ? 2 : 0)) - Math.hypot(x, y);
      return Math.max(along(x, y), along(y, x), ball);
    }
  }
}

export function create(o) {
  const F = fit(o.palette, 8), part = o.part, R = new Rng(o.seed), center = part === "center";
  const ps = new Particles({ rng: R, ground: () => HALF + 2, sparks: [F[7], F[6], F[4], F[2]] });
  const lights = new Lights();
  lights.add(0, 0, center ? 30 : 20, rgb(255, 176, 96), center ? 0.55 : 0.35, 0.5);
  lights.add(0, 0, 12, WHITE, center ? 0.6 : 0.3, 0.08);

  // where along the jet things can spawn
  const spot = () => {
    const a = part.startsWith("end") ? R.range(-HALF, 5) : R.range(-HALF, HALF), b = R.range(-3, 3);
    switch (part) {
      case "arm-v": return [b, a];
      case "end-u": return [b, -a];
      case "end-d": return [b, a];
      case "center": return R.chance(0.5) ? [a * 0.7, b] : [b, a * 0.7];
      default: return [a, b];
    }
  };
  // flame puffs boil off the jet while it burns and rise, some cooling into smoke
  const puffs = center ? 16 : 9;
  for (let i = 0; i < puffs; i++) {
    const [x, y] = spot();
    ps.spawn(P.FIRE, x, y, R.range(-12, 12), -R.range(12, 40), R.range(0.35, 0.7), 0, R.range(2.6, center ? 5.2 : 4.2), R.range(0, 0.3), R.chance(0.5) ? PF.SMOKES : 0);
  }
  for (let i = 0; i < (center ? 5 : 2); i++) {
    const [x, y] = spot();
    ps.spawn(P.SMOKE, x, y - 2, R.range(-8, 8), -R.range(10, 22), R.range(0.6, 0.9), 0, R.range(2.5, 4), R.range(0.25, 0.45));
  }
  for (let i = 0; i < (center ? 18 : 5); i++) {
    const [x, y] = spot(), a = R.range(0, TAU), sp = R.range(50, center ? 150 : 90);
    ps.spawn(P.SPARK, x, y, Math.cos(a) * sp, Math.sin(a) * sp - 40, R.range(0.12, 0.3), 0, 0, R.range(0, 0.1));
  }
  for (let i = 0; i < (center ? 6 : 3); i++) {
    const [x, y] = spot();
    ps.spawn(P.EMBER, x, y, R.range(-15, 15), -R.range(15, 40), R.range(0.4, 0.7), F[4], 0, R.range(0.1, 0.4));
  }

  let t = 0;
  return {
    update(dt) { t += dt; ps.update(dt); lights.update(dt); },
    drawBack(p) {
      // a soot scorch on the floor under the jet, truly translucent, fading out
      const fade = clamp((t - 0.12) / 0.15) * clamp(1 - (t - 0.45) / 0.7);
      if (fade > 0)
        for (let y = -HALF; y < HALF; y++)
          for (let x = -HALF; x < HALF; x++) {
            const d = inside(part, x + 0.5, y + 0.5, 5.5, 0.2);
            if (d > 0) p.blend(x, y, SOOT, fade * clamp(d / 3) * 0.5);
          }
      ps.draw(p, "back");
    },
    draw(p) {
      const w = width(t);
      if (w > 0.4) {
        // white hero frame, then a hot core cooling through the ramp out to a dark rim
        const heat = t < 0.08 ? 1 : clamp(1 - (t - 0.08) / (GONE * 1.1));
        p.shade(-HALF - 6, -HALF - 6, HALF + 5, HALF + 5, (x, y, out) => {
          const d = inside(part, x, y, w, t);
          if (d < 0) return;
          if (d < 0.9) { out.c = F[1]; return; }
          const u = clamp(d / Math.max(1.5, w * 0.85)) * (0.55 + 0.45 * heat) + (t < 0.08 ? 0.6 : 0);
          out.c = at(F.slice(2), clamp(u));
          if (u > 0.82) out.c = WHITE;
        });
        // light along the jet
        p.glow(0, 0, 14 + w, F[5], 0.25 * (w / 7.5));
        if (center) p.glow(0, 0, 8, WHITE, 0.35 * (w / 7.5));
      }
      // a shock ring on the floor from the centre
      if (center && t < 0.28) {
        const u = t / 0.28, r = 6 + u * 16;
        for (let a = 0; a < TAU; a += 0.05) {
          const x = Math.cos(a) * r, y = Math.sin(a) * r * 0.72;
          p.dot(x, y, u < 0.4 ? WHITE : F[6], 1 - u);
        }
      }
      ps.draw(p, "front");
      lights.draw(p);
    },
  };
}
