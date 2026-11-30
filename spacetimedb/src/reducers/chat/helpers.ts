import { type InferSchema, type ReducerCtx } from "spacetimedb/server";
import type { Identity } from "spacetimedb";
import spacetimedb from "@/db/tables";
import { config } from "@/config";

// Not exported from the module entry: these are plain helpers, not reducers.

type Ctx = ReducerCtx<InferSchema<typeof spacetimedb>>;

/** Add a line to a lobby's chat, dropping the oldest past the history cap. */
export function postChat(
  ctx: Ctx,
  lobbyId: string,
  sender: Identity | undefined,
  username: string,
  text: string,
) {
  const lines = [...ctx.db.lobbyChat.lobbyId.filter(lobbyId)].sort((a, b) =>
    a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0,
  );
  const seq = lines.length ? lines[lines.length - 1].seq + 1n : 0n;

  ctx.db.lobbyChat.insert({
    id: 0n,
    lobbyId,
    seq,
    sender,
    username,
    text,
    sentAt: ctx.timestamp,
  });

  // lines doesn't include the new one, so keep chat_history - 1 of them.
  const extra = lines.length - (config.chat_history - 1);
  for (let i = 0; i < extra; i++) {
    ctx.db.lobbyChat.id.delete(lines[i].id);
  }
}

/** A line from the game itself, like "Ana joined". */
export function postSystem(ctx: Ctx, lobbyId: string, text: string) {
  postChat(ctx, lobbyId, undefined, "", text);
}

/** Delete a lobby's whole chat (when the lobby closes). */
export function clearChat(ctx: Ctx, lobbyId: string) {
  for (const line of [...ctx.db.lobbyChat.lobbyId.filter(lobbyId)]) {
    ctx.db.lobbyChat.id.delete(line.id);
  }
}

/** Username for a player, for system lines. */
export function nameOf(ctx: Ctx, id: Identity): string {
  return ctx.db.player.id.find(id)?.username || "Someone";
}
