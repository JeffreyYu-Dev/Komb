import {
  SenderError,
  type InferSchema,
  type ReducerCtx,
} from "spacetimedb/server";
import type { Identity } from "spacetimedb";
import spacetimedb from "@/db/tables";
import {
  ITEM_TYPES,
  STATS,
  itemConfig,
  type ItemStat,
  type ItemType,
} from "@/config";

// Not exported from the module entry: these are plain helpers, not reducers.
// Keep this file free of imports from reducers/game so game/helpers can use it.

type Ctx = ReducerCtx<InferSchema<typeof spacetimedb>>;

export function isItemType(itemType: string): itemType is ItemType {
  return Object.prototype.hasOwnProperty.call(ITEM_TYPES, itemType);
}

export function maxStack(itemType: string): number {
  return isItemType(itemType) ? ITEM_TYPES[itemType].maxStack : 1;
}

export function inventoryOf(ctx: Ctx, playerId: Identity) {
  return [...ctx.db.playerItem.by_player_slot.filter(playerId)];
}

export function findSlot(ctx: Ctx, playerId: Identity, slot: number) {
  for (const row of ctx.db.playerItem.by_player_slot.filter([playerId, slot])) {
    return row;
  }
  return undefined;
}

// Put as much of `quantity` into the player's inventory as fits: top up
// existing stacks of the same type first, then fill empty slots.
// Returns how many were added (0 if the inventory is full).
export function addToInventory(
  ctx: Ctx,
  playerId: Identity,
  itemType: string,
  quantity: number,
): number {
  const stackLimit = maxStack(itemType);
  const slots = inventoryOf(ctx, playerId);
  let left = quantity;

  for (const row of slots) {
    if (left === 0) break;
    if (row.itemType !== itemType || row.quantity >= stackLimit) continue;
    const add = Math.min(stackLimit - row.quantity, left);
    ctx.db.playerItem.id.update({ ...row, quantity: row.quantity + add });
    left -= add;
  }

  const used = new Set(slots.map((r) => r.slot));
  for (let slot = 0; slot < itemConfig.inventory_slots && left > 0; slot++) {
    if (used.has(slot)) continue;
    const add = Math.min(stackLimit, left);
    ctx.db.playerItem.insert({
      id: 0n,
      playerId,
      slot,
      itemType,
      quantity: add,
    });
    left -= add;
  }

  return quantity - left;
}

// Scatter random items across the map for a new game.
export function spawnMapItems(
  ctx: Ctx,
  gameId: bigint,
  worldW: number,
  worldH: number,
) {
  const types = Object.keys(ITEM_TYPES) as ItemType[];
  const margin = 50;

  for (let i = 0; i < itemConfig.spawn_count; i++) {
    const itemType = types[ctx.random.integerInRange(0, types.length - 1)];
    const quantity = Math.min(
      ctx.random.integerInRange(
        itemConfig.spawn_min_quantity,
        itemConfig.spawn_max_quantity,
      ),
      ITEM_TYPES[itemType].maxStack,
    );
    ctx.db.mapItem.insert({
      id: 0n,
      gameId,
      itemType,
      quantity,
      x: margin + ctx.random() * (worldW - 2 * margin),
      y: margin + ctx.random() * (worldH - 2 * margin),
    });
  }
}

// Maps a STATS key to its player_stats column.
const STAT_COLUMN = {
  balloon_count: "balloonCount",
  blast_range: "blastRange",
  speed: "speed",
} as const satisfies Record<ItemStat, string>;

// Give a player base stats at the start of a game.
export function createStats(ctx: Ctx, playerId: Identity) {
  ctx.db.playerStats.insert({
    id: playerId,
    balloonCount: STATS.balloon_count.base,
    blastRange: STATS.blast_range.base,
    speed: STATS.speed.base,
  });
}

// Apply an item's effect to a player's stats. Throws if it would do
// nothing (stat already maxed), so the item isn't wasted.
export function applyItemEffect(ctx: Ctx, playerId: Identity, itemType: string) {
  if (!isItemType(itemType)) {
    throw new SenderError("Unknown item");
  }
  const stats = ctx.db.playerStats.id.find(playerId);
  if (!stats) {
    throw new SenderError("You are not in a game");
  }

  const def = ITEM_TYPES[itemType];
  const column = STAT_COLUMN[def.stat];
  const max = STATS[def.stat].max;
  const current = stats[column];

  if (current >= max) {
    throw new SenderError(`${def.name}: already at max`);
  }

  const next =
    def.effect.kind === "max" ? max : Math.min(current + def.effect.amount, max);
  ctx.db.playerStats.id.update({ ...stats, [column]: next });
}

// Remove a player's inventory and stats (they left or the game ended).
export function clearPlayerItemState(ctx: Ctx, playerId: Identity) {
  for (const row of inventoryOf(ctx, playerId)) {
    ctx.db.playerItem.id.delete(row.id);
  }
  ctx.db.playerStats.id.delete(playerId);
}

export function clearMapItems(ctx: Ctx, gameId: bigint) {
  for (const item of [...ctx.db.mapItem.gameId.filter(gameId)]) {
    ctx.db.mapItem.id.delete(item.id);
  }
}
