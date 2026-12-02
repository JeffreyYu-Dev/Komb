// Every client setting in one place.
//
// The game rules (map, speeds, bomb fuse, powerup effects...) are shared with
// the server, so they live in shared/map.ts and are only re-exported here.
// Everything else (connection, look and feel, controls) is client-only and
// can be changed freely.
import { GAME, POWERUPS, PowerUp, STATS, TILE } from "./shared/map";

// ---------- Game rules (shared with the server) ----------

// Edit these in src/shared/map.ts, copy it to spacetimedb/src/shared/map.ts,
// and run `npm run check:shared`.
export { GAME, POWERUPS, STATS, TILE };

// ---------- Connection ----------

/** Which server the game talks to. Same game, same scenes, either way. */
export enum Backend {
  /** The SpacetimeDB module in spacetimedb/. */
  SpacetimeDB = "spacetimedb",
  /** The FastAPI + SQLite server in sql_server/ (JSON over WebSocket). */
  Sql = "sql",
}

// Picked with ?backend=sql (or VITE_BACKEND=sql in .env); SpacetimeDB by
// default. Open one tab of each to compare them side by side.
//
// SpacetimeDB connects to the database from .env (VITE_SPACETIMEDB_HOST /
// VITE_SPACETIMEDB_DB_NAME) by default. Override with URL params:
//   ?local                      -> ws://localhost:3000, poptag
//   ?host=ws://...&db=some-db   -> anything else
// The SQL server is ws://localhost:8000/ws by default (VITE_SQL_URL, or
// ?sql=ws://...).
const params = new URLSearchParams(location.search);
const local = params.has("local");

export const backend: Backend =
  (params.get("backend") ?? import.meta.env.VITE_BACKEND) === Backend.Sql
    ? Backend.Sql
    : Backend.SpacetimeDB;

function connectionFor(which: Backend) {
  switch (which) {
    case Backend.SpacetimeDB: {
      const host =
        params.get("host") ??
        (local
          ? "ws://localhost:3000"
          : (import.meta.env.VITE_SPACETIMEDB_HOST ??
            "https://maincloud.spacetimedb.com"));
      const db =
        params.get("db") ??
        (local
          ? "poptag"
          : (import.meta.env.VITE_SPACETIMEDB_DB_NAME ?? "poptag"));
      return { backend: which, host, db };
    }
    case Backend.Sql: {
      const host =
        params.get("sql") ??
        import.meta.env.VITE_SQL_URL ??
        "ws://localhost:8000/ws";
      return { backend: which, host, db: "sqlite" };
    }
  }
}

const { host, db } = connectionFor(backend);

export const connection = {
  backend,
  host,
  db,
  // Kept in sessionStorage, not localStorage: each tab is its own player
  // (handy for testing with several tabs), but a refresh keeps the same
  // identity, so you land back in your lobby within the disconnect grace.
  tokenKey: `${backend}/${host}/${db}/auth_token`,
  // Kept in localStorage, so every tab remembers the last name you typed.
  usernameKey: "poptag/username",
} as const;

// ---------- Lobby ----------

// Must match `config` in spacetimedb/src/config.ts. The server enforces them;
// the client only uses them for the "2 / 4" count and the start button.
export const lobby = {
  minPlayers: 1,
  maxPlayers: 4,
} as const;

// ---------- Screen ----------

export const screen = {
  backgroundColor: "#242424",
  /** Fade between scenes, in ms. */
  fadeMs: 250,
  /** The arena fills this much of the window... */
  arenaFill: 0.95,
  /** ...but is never zoomed past these. */
  minZoom: 0.4,
  maxZoom: 2,
} as const;

export const fonts = {
  family: "system-ui, sans-serif",
  title: "64px",
  button: "28px",
  powerupLabel: "18px",
} as const;

export const colors = {
  text: "#ffffff",
  button: "#3498db",
  buttonHover: "#5dade2",

  /** Tile squares, in Tile order: ground, wall, box. */
  tiles: [0x2b2b2b, 0x6b6b6b, 0xa0622d],
  tileOutline: 0x000000,
  tileOutlineAlpha: 0.25,

  me: 0x3498db,
  otherPlayer: 0xe67e22,

  /** The bomb blinks between these two while the fuse burns. */
  bomb: 0xffffff,
  bombBlink: 0xffaaaa,
  fire: 0xff5522,
} as const;

// ---------- Arena objects ----------

export const player = {
  /** Size of the player rectangle; it turns to face the mouse. */
  width: 30,
  height: 18,
  /** Flash when caught in a blast. */
  hitFlashMs: 80,
  hitFlashes: 3,
} as const;

export const bomb = {
  /** Blink period, in ms, normally and during the last second. */
  blinkMs: 250,
  blinkFastMs: 100,
  /** How long the fire stays on screen, in ms. */
  fireFadeMs: 500,
  /** Gap between neighbouring fire squares, in px. */
  fireInset: 4,
} as const;

/** How each powerup kind is drawn: a coloured dot with a short label. */
export const powerups = {
  /** Dot radius, as a fraction of a tile. */
  size: 0.3,
  styles: {
    [PowerUp.BiggerRadius]: { color: 0xe74c3c, label: "R" },
    [PowerUp.RollerSkates]: { color: 0x2ecc71, label: "S" },
    [PowerUp.WaterBalloon]: { color: 0x3498db, label: "B" },
    [PowerUp.UltraBalloon]: { color: 0xf1c40f, label: "R+" },
    [PowerUp.IceSkates]: { color: 0x1abc9c, label: "S+" },
  } as Record<number, { color: number; label: string }>,
  /** Used for a kind this client doesn't know yet. */
  unknown: { color: 0xffffff, label: "?" },
};

// ---------- Controls ----------

export const controls = {
  keys: {
    up: "W",
    left: "A",
    down: "S",
    right: "D",
    bomb: "SPACE",
    kick: "E",
  },
  /**
   * Send our position to the server at most this often, in ms (50 = 20/s).
   * Independent of frame rate: other clients smooth between updates (see
   * RemoteMotion). Lower = fresher positions for hits and kicks, but every
   * send is a server transaction pushed to everyone in the game. Kicks and
   * stopping send right away regardless.
   */
  moveSendMs: 50,
} as const;
