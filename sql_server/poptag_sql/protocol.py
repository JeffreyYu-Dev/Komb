"""JSON encoding for the WebSocket protocol (see docs/sql-backend/server-plan.md section 3)."""

from __future__ import annotations

import json

import orjson


def dumps(obj) -> str:
    return orjson.dumps(obj).decode()


def loads(text: str | bytes):
    try:
        return orjson.loads(text)
    except orjson.JSONDecodeError:
        # orjson rejects lone surrogate escapes; the stdlib accepts them and
        # the string decoder replaces them later.
        return json.loads(text)
