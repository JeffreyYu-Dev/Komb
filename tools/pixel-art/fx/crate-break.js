// PopTag crate break, top-down 3/4 view: a wooden crate bursts into planks, splinters and dust.
// Debris and dust use pixelfx's Bits and Particles (from Sprite Fusion's open-source VFX,
// https://www.spritefusion.com/pixel-art-vfx, MIT, (c) 2026 Hugo Duprez).
import { Particles, Bits, Lights, P, B, Rng, fit, clamp, ease, TAU, WHITE, hex } from "../../core/index.js";

export const meta = {
  name: "PopTag crate break",
  desc: "A crate jolts, flashes white and bursts: planks and the lid tumble out and bounce, splinters spray, a ring of dust rolls out and settles.",
  tags: ["poptag", "crate", "break", "debris", "wood", "one-shot"],
  size: [96, 96],
  origin: [48, 50],
  duration: 1.4,
  loop: false,
  fps: 20,
  bg: "ground",
  options: {
    palette: ["#2e1a0c", "#4a2c14", "#6a421e", "#8e5c2c", "#b47c40", "#d8a464", "#f3d9a4"],
    seed: 5,
  },
};

const INK = hex("#1b1426"), HALF = 11, DUST = hex("#b89f78");

export function create(o) {
  const W = fit(o.palette, 7), R = new Rng(o.seed);
  // Top-down: debris thrown "down" the screen lands lower, so each lane gets its own floor.
  const LANES = [-4, 2, 8, 14];
  const lane = (dy) => clamp(Math.floor((dy + 1) * 2), 0, LANES.length - 1);
  const ps = new Particles({ rng: R, ground: () => 9, sparks: [WHITE, W[6], W[5], W[3]] });
  const grits = LANES.map((f) => new Particles({ rng: R, ground: () => f }));
  const bitsets = LANES.map((f) => new Bits({ ground: () => f }));
  const bits = { add: (b, dy) => bitsets[lane(dy)].add(b) }, lights = new Lights();
  lights.add(0, -2, 22, W[5], 0.35, 0.25);

  // planks and the lid: rigid chunks thrown out and up, tumbling, bouncing on the floor
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + R.range(-0.3, 0.3), sp = R.range(40, 95);
    bits.add({
      kind: B.CHUNK, x: Math.cos(a) * R.range(2, 8), y: Math.sin(a) * R.range(2, 7) - 2,
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6 - R.range(90, 170),
      a: R.range(0, TAU), va: R.range(-14, 14), s: R.int(2, 4), ramp: W.slice(1, 7),
      g: 1, drag: 0.6, bounce: 0.35, life: R.range(0.8, 1.2),
    }, Math.sin(a));
  }
  // splinters: thin shards that spin off fast
  for (let i = 0; i < 14; i++) {
    const a = R.range(0, TAU), sp = R.range(70, 160);
    bits.add({ kind: B.SHARD, x: 0, y: -2, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6 - R.range(60, 140),
      a: R.range(0, TAU), va: R.range(-20, 20), s: R.int(2, 4), c: W[5], g: 1, drag: 1, bounce: 0.2, life: R.range(0.5, 0.9) }, Math.sin(a));
  }
  // grit and a ring of dust rolling out along the floor
  for (let i = 0; i < 18; i++) {
    const a = R.range(0, TAU), sp = R.range(30, 90);
    const l = lane(Math.sin(a)); // start above that lane's floor so it lands on it
    grits[l].spawn(P.GRIT, R.range(-6, 6), Math.min(R.range(-4, 4), LANES[l] - 3), Math.cos(a) * sp, -R.range(40, 110), R.range(0.6, 1.0), R.pick([W[2], W[3], W[4]]), R.chance(0.3) ? 2 : 1);
  }
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU, sp = R.range(30, 55);
    ps.spawn(P.DUST, Math.cos(a) * 6, 4 + Math.sin(a) * 4, Math.cos(a) * sp, Math.sin(a) * sp * 0.5 - 6, R.range(0.6, 1.0), DUST, R.range(2.5, 4.2), R.range(0.02, 0.1));
  }
  for (let i = 0; i < 4; i++)
    ps.spawn(P.SMOKE, R.range(-5, 5), R.range(-2, 4), R.range(-10, 10), -R.range(12, 26), R.range(0.8, 1.2), DUST, R.range(3, 5), R.range(0.05, 0.2));
  for (let i = 0; i < 10; i++) {
    const a = R.range(0, TAU), sp = R.range(80, 160);
    ps.spawn(P.SPARK, 0, -2, Math.cos(a) * sp, Math.sin(a) * sp - 50, R.range(0.1, 0.22));
  }

  let t = 0;
  return {
    update(dt) {
      t += dt;
      ps.update(dt);
      lights.update(dt);
      for (const g of grits) g.update(dt);
      for (const b of bitsets) b.update(dt);
    },
    drawBack(p) { ps.draw(p, "back"); },
    draw(p) {
      // the crate itself for the first frames: it swells, flashes white, and is gone
      if (t < 0.1) {
        const k = ease.outQuad(t / 0.1), s = HALF + k * 2, white = t > 0.03;
        p.rect(-s, -s, s * 2, s * 2, INK);
        p.rect(-s + 1, -s + 1, s * 2 - 2, s * 2 - 2, white ? WHITE : W[3]);
        if (!white) {
          p.rect(-s + 1, -s + 1, s * 2 - 2, 5, W[5]);
          p.rect(-s + 1, -s + 6, s * 2 - 2, 1, W[1]);
          p.line(-s + 3, s - 2, s - 3, -s + 8, W[1]);
        }
      }
      // a bright ring snapping out
      if (t > 0.03 && t < 0.25) {
        const u = (t - 0.03) / 0.22, r = 8 + ease.outQuart(u) * 16;
        for (let a = 0; a < TAU; a += 0.06) p.dot(Math.cos(a) * r, Math.sin(a) * r * 0.7, u < 0.4 ? WHITE : W[6], clamp(1 - u));
      }
      for (const b of bitsets) b.draw(p);
      for (const g of grits) g.draw(p, "front");
      ps.draw(p, "front");
      lights.draw(p);
    },
  };
}
