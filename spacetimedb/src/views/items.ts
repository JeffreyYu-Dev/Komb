import { t } from "spacetimedb/server";
import spacetimedb from "@/db/tables";
import { ITEM_TYPES, STATS } from "@/config";

const InventorySlot = t.row("InventorySlot", {
  id: t.u64().primaryKey(),
  slot: t.u8(),
  itemType: t.string(),
  quantity: t.u32(),
});

const MapItemState = t.row("MapItemState", {
  id: t.u64().primaryKey(),
  itemType: t.string(),
  quantity: t.u32(),
  x: t.f32(),
  y: t.f32(),
});

// Current value and max of each ability, so the UI can draw bars.
const MyStatsRow = t.row("MyStatsRow", {
  id: t.identity().primaryKey(),
  balloonCount: t.u8(),
  balloonCountMax: t.u8(),
  blastRange: t.u8(),
  blastRangeMax: t.u8(),
  speed: t.u8(),
  speedMax: t.u8(),
});

// Static info about every item type, for names/tooltips in the UI.
const ItemInfo = t.row("ItemInfo", {
  itemType: t.string().primaryKey(),
  name: t.string(),
  maxStack: t.u32(),
  // "balloon_count" | "blast_range" | "speed"
  stat: t.string(),
  // "add" | "max"
  effect: t.string(),
  // how much "add" raises the stat by; 0 for "max"
  amount: t.u32(),
});

// Your filled inventory slots (empty slots have no row).
export const myInventory = spacetimedb.view(
  { name: "my_inventory", public: true },
  t.array(InventorySlot),
  (ctx) =>
    [...ctx.db.playerItem.by_player_slot.filter(ctx.sender)].map((r) => ({
      id: r.id,
      slot: r.slot,
      itemType: r.itemType,
      quantity: r.quantity,
    })),
);

// Your abilities in the current game (0 or 1 rows).
export const myStats = spacetimedb.view(
  { name: "my_stats", public: true },
  t.array(MyStatsRow),
  (ctx) => {
    const s = ctx.db.playerStats.id.find(ctx.sender);
    if (!s) return [];
    return [
      {
        id: s.id,
        balloonCount: s.balloonCount,
        balloonCountMax: STATS.balloon_count.max,
        blastRange: s.blastRange,
        blastRangeMax: STATS.blast_range.max,
        speed: s.speed,
        speedMax: STATS.speed.max,
      },
    ];
  },
);

// Items lying on the map in your game.
export const myGameItems = spacetimedb.view(
  { name: "my_game_items", public: true },
  t.array(MapItemState),
  (ctx) => {
    const gp = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!gp) return [];
    return [...ctx.db.mapItem.gameId.filter(gp.gameId)].map((i) => ({
      id: i.id,
      itemType: i.itemType,
      quantity: i.quantity,
      x: i.x,
      y: i.y,
    }));
  },
);

// Every item type in the game. Same for every client.
export const itemCatalog = spacetimedb.anonymousView(
  { name: "item_catalog", public: true },
  t.array(ItemInfo),
  (_ctx) =>
    Object.entries(ITEM_TYPES).map(([itemType, def]) => ({
      itemType,
      name: def.name,
      maxStack: def.maxStack,
      stat: def.stat,
      effect: def.effect.kind,
      amount: def.effect.kind === "add" ? def.effect.amount : 0,
    })),
);
