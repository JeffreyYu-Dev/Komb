"""Port of spacetimedb/src/reducers/chat/*."""

from __future__ import annotations

import re

from .. import config
from ..db import SenderError, Tx
from ..shared.jsnum import js_collapse_ws, js_len, js_trim
from .registry import reducer

_CONTROL = re.compile(r"[\u0000-\u001f\u007f]")


def post_chat(tx: Tx, lobby_id: str, sender: bytes | None, username: str, text: str) -> None:
    t = tx.tables.lobby_chat
    lines = t.filter("lobby_id", lobby_id, order_by="seq")
    seq = lines[-1]["seq"] + 1 if lines else 0
    t.insert({"id": None, "lobby_id": lobby_id, "seq": seq, "sender": sender,
              "username": username, "text": text, "sent_at": tx.now})
    # lines doesn't include the new one, so keep chat_history - 1 of them.
    extra = len(lines) - (config.CHAT_HISTORY - 1)
    for i in range(extra):
        t.delete(lines[i])


def post_system(tx: Tx, lobby_id: str, text: str) -> None:
    post_chat(tx, lobby_id, None, "", text)


def clear_chat(tx: Tx, lobby_id: str) -> None:
    for line in tx.tables.lobby_chat.filter("lobby_id", lobby_id):
        tx.tables.lobby_chat.delete(line)


def name_of(tx: Tx, ident: bytes) -> str:
    p = tx.tables.player.find(ident)
    return (p and p["username"]) or "Someone"


@reducer("send_chat", ("text", "string"))
def send_chat(tx: Tx, text: str) -> None:
    me = tx.tables.lobby_player.find(tx.sender)
    if not me:
        raise SenderError("You are not in a lobby")

    text = js_trim(js_collapse_ws(_CONTROL.sub(" ", text)))
    if js_len(text) == 0:
        raise SenderError("Message is empty")
    if js_len(text) > config.CHAT_MAX_LENGTH:
        raise SenderError(f"Message is too long (max {config.CHAT_MAX_LENGTH} characters)")

    for line in tx.tables.lobby_chat.filter("lobby_id", me["lobby_id"]):
        if line["sender"] == tx.sender and tx.now - line["sent_at"] < config.CHAT_COOLDOWN_US:
            raise SenderError("Slow down a little")

    post_chat(tx, me["lobby_id"], tx.sender, name_of(tx, tx.sender), text)
