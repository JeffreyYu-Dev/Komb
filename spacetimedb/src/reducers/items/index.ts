import { t, SenderError } from "spacetimedb/server";
import spacetimedb from "@/db/tables";
import { itemConfig } from "@/config";
import { addToInventory, applyItemEffect, findSlot } from "./helpers";

// Use one item from a slot to boost your stats.
export const useItem = spacetimedb.reducer(
  { slot: t.u8() },
  (ctx, { slot }) => {
    const row = findSlot(ctx, ctx.sender, slot);
    if (!row) {
      throw new SenderError("That slot is empty");
    }

    // Throws (and rolls back) if you aren't in a game or the stat is maxed.
    applyItemEffect(ctx, ctx.sender, row.itemType);

    if (row.quantity <= 1) {
      ctx.db.playerItem.id.delete(row.id);
    } else {
      ctx.db.playerItem.id.update({ ...row, quantity: row.quantity - 1 });
    }
  },
);

// Pick up an item from the map. Fills existing stacks first, then empty
// slots. If only part of it fits, the rest stays on the map.
export const pickUpItem = spacetimedb.reducer(
  { itemId: t.u64() },
  (ctx, { itemId }) => {
    const gp = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!gp) {
      throw new SenderError("You are not in a game");
    }

    const item = ctx.db.mapItem.id.find(itemId);
    if (!item || item.gameId !== gp.gameId) {
      throw new SenderError("That item is not there anymore");
    }

    const dx = item.x - gp.x;
    const dy = item.y - gp.y;
    const r = itemConfig.pickup_radius;
    if (dx * dx + dy * dy > r * r) {
      throw new SenderError("Too far away to pick that up");
    }

    const added = addToInventory(ctx, ctx.sender, item.itemType, item.quantity);
    if (added === 0) {
      throw new SenderError("Your inventory is full");
    }

    if (added === item.quantity) {
      ctx.db.mapItem.id.delete(item.id);
    } else {
      ctx.db.mapItem.id.update({ ...item, quantity: item.quantity - added });
    }
  },
);

// Drop some (or all) of a slot onto the map where you're standing.
export const dropItem = spacetimedb.reducer(
  { slot: t.u8(), quantity: t.u32() },
  (ctx, { slot, quantity }) => {
    const gp = ctx.db.gamePlayer.id.find(ctx.sender);
    if (!gp) {
      throw new SenderError("You are not in a game");
    }

    const row = findSlot(ctx, ctx.sender, slot);
    if (!row) {
      throw new SenderError("That slot is empty");
    }
    if (quantity < 1 || quantity > row.quantity) {
      throw new SenderError(`You can drop 1-${row.quantity} of that item`);
    }

    if (quantity === row.quantity) {
      ctx.db.playerItem.id.delete(row.id);
    } else {
      ctx.db.playerItem.id.update({ ...row, quantity: row.quantity - quantity });
    }

    ctx.db.mapItem.insert({
      id: 0n,
      gameId: gp.gameId,
      itemType: row.itemType,
      quantity,
      x: gp.x,
      y: gp.y,
    });
  },
);
