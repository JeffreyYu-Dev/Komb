import { t, SenderError } from "spacetimedb/server";
import spacetimedb from "@/db/tables";
import { config } from "@/config";
import { nameOf, postChat } from "./helpers";

export const sendChat = spacetimedb.reducer(
  { text: t.string() },
  (ctx, { text }) => {
    const me = ctx.db.lobbyPlayer.id.find(ctx.sender);
    if (!me) {
      throw new SenderError("You are not in a lobby");
    }

    // Collapse whitespace (including newlines) and drop control characters.
    text = text
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (text.length === 0) {
      throw new SenderError("Message is empty");
    }
    if (text.length > config.chat_max_length) {
      throw new SenderError(
        `Message is too long (max ${config.chat_max_length} characters)`,
      );
    }

    // Light flood protection: one message per cooldown.
    const now = ctx.timestamp.microsSinceUnixEpoch;
    for (const line of ctx.db.lobbyChat.lobbyId.filter(me.lobbyId)) {
      if (
        line.sender?.equals(ctx.sender) &&
        now - line.sentAt.microsSinceUnixEpoch < config.chat_cooldown
      ) {
        throw new SenderError("Slow down a little");
      }
    }

    postChat(ctx, me.lobbyId, ctx.sender, nameOf(ctx, ctx.sender), text);
  },
);
