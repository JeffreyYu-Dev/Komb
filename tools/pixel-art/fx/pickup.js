// PopTag power-up pickups: a beveled token hovering over its shadow, an icon in the middle, a shine sweeping
// across, twinkles round it. kind: "radius" (flame), "speed" (bolt), "bombs" (bomb), "kick" (boot).
// The hover, shadow and glints follow Sprite Fusion's open-source pickup
// (https://www.spritefusion.com/pixel-art-vfx/pickup), MIT License, Copyright (c) 2026 Hugo Duprez.
import { cycle, fit, at, clamp, TAU, WHITE, hex, mix, rand } from "../../core/index.js";
import { blobShadow, glint } from "../pickups/_lib.js";

export const meta = {
  name: "PopTag power-up",
  desc: "A beveled token with an icon bobbing over its shadow: lit from the top left, a shine sweeping across, twinkles winking round it, a pool of its own light.",
  tags: ["poptag", "pickup", "powerup", "loop"],
  size: [40, 40],
  origin: [20, 22],
  duration: 1.6,
  loop: true,
  fps: 20,
  bg: "ground",
  options: { kind: "radius", seed: 2 },
};

// Each kind: its ramp (dark to bright) and icon. In icons: a = icon outline, b = body, c = highlight.
const KINDS = {
  radius: {
    ramp: ["#3a0a0e", "#701a14", "#a8301a", "#e0561e", "#ff8a2a", "#ffc46a", "#fff3a6"],
    icon: [
      "....a....",
      "...aca...",
      "...abca..",
      "..abbba.a",
      ".abbcbbaa",
      ".abccbbba",
      "abbcccbba",
      "abbcccbba",
      ".abbcbba.",
      "..aaaaa..",
    ],
  },
  speed: {
    ramp: ["#24160a", "#5e3a0c", "#a8680f", "#e8a218", "#ffd23c", "#fff08a", "#ffffff"],
    icon: [
      ".....aaaa",
      "....acca.",
      "...acba..",
      "..acba...",
      ".acbbaaaa",
      "aaaabbca.",
      "...abca..",
      "..abca...",
      ".abca....",
      ".aaa.....",
    ],
  },
  bombs: {
    ramp: ["#140a26", "#2b1252", "#481c88", "#6b2cc0", "#9a48ec", "#c684ff", "#ecc8ff"],
    // a dark bomb with a lit fuse, on the bright token
    dark: true,
    icon: [
      "......ycy",
      ".....a.y.",
      "....aa...",
      "..aaaaa..",
      ".adbbbba.",
      "adwdbbbba",
      "adddbbbba",
      "abbbbbbba",
      ".abbbbba.",
      "..aaaaa..",
    ],
  },
  kick: {
    ramp: ["#041418", "#08303a", "#0c5260", "#108088", "#18b4b0", "#4ce8d8", "#b4fff0"],
    // a boot kicking right, with motion lines
    icon: [
      "...aaaa..",
      "...abba..",
      "c..abba..",
      "...abbaa.",
      "c.abbbbba",
      "..abccbba",
      "c.abbbbba",
      "..aaaaaaa",
      ".........",
      ".........",
    ],
  },
};

const INK = hex("#1b1426"), RAD = 9, HOVER = 2;

const bob = (t) => -HOVER - 1.5 * Math.sin((t / meta.duration) * TAU);

export function drawBack(p, t, o) {
  const y = bob(t);
  blobShadow(p, 0.5, 6.5 + (y + HOVER) * 0.4, 0.8, 9);
}

export function draw(p, t, o) {
  const K = KINDS[o.kind] ?? KINDS.radius, C = fit(K.ramp, 7), y = Math.round(bob(t)), ph = t / meta.duration;
  p.glow(0, y, 18, C[4], 0.28);

  // the token: outline, a rim lit top-left, a dark inset face
  p.shade(-RAD - 1, y - RAD - 1, RAD + 1, y + RAD + 1, (x, yy, out) => {
    const dx = x, dy = yy - y, d = Math.hypot(dx, dy);
    if (d > RAD + 0.5) return;
    if (d > RAD - 0.5) { out.c = INK; return; }
    const lit = (-dx - dy) / (d || 1);
    if (d > RAD - 2.5) { out.c = at(C.slice(2), 0.5 + lit * 0.45); return; }
    if (d > RAD - 3.3) { out.c = lit > 0 ? C[1] : C[3]; return; } // the bevel: shadowed on the lit side
    out.c = mix(C[0], C[1], 0.5 + 0.4 * (dy / RAD));
  });

  // the icon, centred
  // most icons are bright on the dark face; the bomb is dark with a lit fuse
  const pal = K.dark
    ? { a: INK, b: hex("#2a2540"), d: hex("#555083"), w: WHITE, c: WHITE, y: hex("#ffc23d") }
    : { a: INK, b: C[4], c: C[6] };
  const rows = K.icon, ox = -Math.floor(rows[0].length / 2), oy = y - Math.floor(rows.length / 2);
  rows.forEach((row, j) => [...row].forEach((ch, i) => { if (pal[ch]) p.px(ox + i, oy + j, pal[ch]); }));

  // a shine sweeping diagonally across the token, once a loop
  const sweep = -16 + ((ph * 1.6) % 1.6) * 20;
  p.shade(-RAD, y - RAD, RAD, y + RAD, (x, yy, out) => {
    const dx = x, dy = yy - y;
    if (Math.hypot(dx, dy) > RAD - 0.6) return;
    const u = dx + dy - sweep;
    if (Math.abs(u) > 1.2) return;
    out.c = WHITE;
    out.a = 0.55;
  });
  // highlight dot on the rim
  p.px(-5, y - 5, WHITE);
  p.glow(-5, y - 5, 3, WHITE, 0.2);

  // twinkles winking round it in turn
  cycle(t, meta.duration, 4, o.seed, 0.4, (age, life, g, i) => {
    const k = Math.sin((age / life) * Math.PI), a = rand(i, o.seed, 1) * TAU + i * 1.7, d = 10 + rand(i, o.seed, 2) * 3;
    glint(p, Math.cos(a) * d, y + Math.sin(a) * d * 0.8 - age * 6, Math.round(2 * k), i % 2 ? C[6] : WHITE, 0.3 * k);
  });
}
