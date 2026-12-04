"""Reducer registry and argument decoding.

Wire names are camelCase (createLobby), matching the generated TS bindings;
snake_case names are accepted too.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any, Callable

from ..db import Tx
from ..shared.jsnum import fround


class ArgError(Exception):
    pass


def _string(v):
    if not isinstance(v, str):
        raise ArgError("expected a string")
    # Lone surrogates can't be stored as UTF-8; SpacetimeDB strings are UTF-8.
    return v.encode("utf-16", "surrogatepass").decode("utf-16", "replace")


def _float(v) -> float:
    # JSON has no NaN/Infinity, so clients send them as strings.
    if isinstance(v, bool):
        raise ArgError("expected a number")
    if isinstance(v, (int, float)):
        return float(v)
    if v == "NaN":
        return math.nan
    if v == "Infinity":
        return math.inf
    if v == "-Infinity":
        return -math.inf
    raise ArgError("expected a number")


def _f32(v):
    return fround(_float(v))


def _u64(v):
    if isinstance(v, bool):
        raise ArgError("expected a u64")
    if isinstance(v, str) and re.fullmatch(r"\d{1,20}", v):
        n = int(v)
    elif isinstance(v, int):
        n = v
    else:
        raise ArgError("expected a u64 (decimal string)")
    if not 0 <= n < 2**64:
        raise ArgError("u64 out of range")
    return n


def _identity(v):
    if not isinstance(v, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", v):
        raise ArgError("expected an identity (64 hex characters)")
    return bytes.fromhex(v)


DECODERS: dict[str, Callable[[Any], Any]] = {
    "string": _string,
    "f32": _f32,
    "f64": _float,
    "u64": _u64,
    "identity": _identity,
}


@dataclass(frozen=True)
class ReducerDef:
    name: str  # snake_case
    wire_name: str  # camelCase
    args: tuple[tuple[str, str], ...]  # (snake name, type)
    fn: Callable[..., None]


REDUCERS: dict[str, ReducerDef] = {}


def _camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(p[:1].upper() + p[1:] for p in rest)


def reducer(name: str, *args: tuple[str, str]):
    def wrap(fn):
        d = ReducerDef(name, _camel(name), tuple(args), fn)
        REDUCERS[d.wire_name] = d
        REDUCERS[d.name] = d
        return fn

    return wrap


def decode_args(d: ReducerDef, raw: Any) -> dict:
    if not isinstance(raw, dict):
        raise ArgError("args must be an object")
    out = {}
    for name, typ in d.args:
        wire = _camel(name)
        if wire in raw:
            v = raw[wire]
        elif name in raw:
            v = raw[name]
        else:
            raise ArgError(f"missing {wire}")
        try:
            out[name] = DECODERS[typ](v)
        except ArgError as e:
            raise ArgError(f"{wire}: {e}") from None
    return out


def call(tx: Tx, d: ReducerDef, args: dict) -> None:
    d.fn(tx, **args)
