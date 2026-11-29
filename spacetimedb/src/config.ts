// Game configuration.
//
// SpacetimeDB modules run inside the database's V8 sandbox, not Node: there is
// no `process.env`, and `.env` files are never loaded at build or publish time.
// Config must live in code (or in a table if it needs to change without a
// republish).

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;
const DISCONNECT_GRACE_SECONDS = 30n;

export const config = {
  min_players: MIN_PLAYERS,
  max_players: MAX_PLAYERS,
  /** Microseconds, to add directly to `ctx.timestamp.microsSinceUnixEpoch`. */
  disconnect_grace: DISCONNECT_GRACE_SECONDS * 1_000_000n,
} as const;

// ---------- Items ----------

/**
 * Player stats ("abilities") that items change. Every player starts a game
 * at `base`; items can't raise a stat past `max`.
 */
export const STATS = {
  balloon_count: { base: 1, max: 6 },
  blast_range: { base: 1, max: 7 },
  speed: { base: 1, max: 8 },
} as const satisfies Record<string, { base: number; max: number }>;

export type ItemStat = keyof typeof STATS;

type ItemDef = {
  name: string;
  /** How many fit in one inventory slot. */
  maxStack: number;
  stat: ItemStat;
  /** "add": raise the stat by `amount`. "max": set the stat to its maximum. */
  effect: { kind: "add"; amount: number } | { kind: "max" };
};

/** Every item type that can exist. Add new item types here. */
export const ITEM_TYPES = {
  water_balloon: {
    name: "Water Balloon",
    maxStack: 5,
    stat: "balloon_count",
    effect: { kind: "add", amount: 1 },
  },
  ultra_balloon: {
    name: "Ultra Balloon",
    maxStack: 1,
    stat: "blast_range",
    effect: { kind: "max" },
  },
  roller_skates: {
    name: "Roller Skates",
    maxStack: 5,
    stat: "speed",
    effect: { kind: "add", amount: 1 },
  },
  ice_skates: {
    name: "Ice Skates",
    maxStack: 1,
    stat: "speed",
    effect: { kind: "max" },
  },
} as const satisfies Record<string, ItemDef>;

export type ItemType = keyof typeof ITEM_TYPES;

export const itemConfig = {
  /** Inventory slots per player. */
  inventory_slots: 6,
  /** How close (world units) a player must be to pick an item up. */
  pickup_radius: 60,
  /** Items spawned on the map when a game starts. */
  spawn_count: 20,
  /** Quantity range of each spawned item, inclusive. */
  spawn_min_quantity: 1,
  spawn_max_quantity: 3,
} as const;
