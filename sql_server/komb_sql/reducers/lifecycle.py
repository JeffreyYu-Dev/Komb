"""Port of the clientConnected / clientDisconnected hooks in spacetimedb/src/index.ts."""

from __future__ import annotations

from .. import config
from ..db import Tx
from .lobby import is_online


def on_connect(tx: Tx) -> None:
    for timer in tx.tables.disconnect_timer.filter("identity", tx.sender):
        tx.tables.disconnect_timer.delete(timer)
    if tx.connection_id is None:
        return
    tx.tables.active_connection.insert({"connection_id": tx.connection_id, "identity": tx.sender})


def on_disconnect(tx: Tx) -> None:
    if tx.connection_id is not None:
        row = tx.tables.active_connection.find(tx.connection_id)
        if row:
            tx.tables.active_connection.delete(row)

    if is_online(tx, tx.sender):
        return  # still connected from another tab or device

    pending = tx.tables.disconnect_timer.filter("identity", tx.sender)
    if tx.tables.lobby_player.find(tx.sender) and not pending:
        tx.tables.disconnect_timer.insert({
            "scheduled_id": None,
            "scheduled_at": tx.now + config.DISCONNECT_GRACE_US,
            "identity": tx.sender,
        })


def recover_stale_connections(tx: Tx) -> None:
    """At startup: everyone connected when the server stopped is now gone.

    Run the disconnect hook for each, so players get the usual grace period
    and are then removed from their lobby (decided: match a real disconnect).
    """
    for row in tx.tables.active_connection.iter():
        tx.sender = row["identity"]
        tx.connection_id = row["connection_id"]
        on_disconnect(tx)
