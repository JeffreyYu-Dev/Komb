"""JavaScript number and string semantics, where Python's differ.

The SpacetimeDB module is TypeScript, and clients replay bomb paths in the
browser, so anything that must agree with them follows JS rules here.
"""

from __future__ import annotations

import math
import re
import struct


def js_max(a: float, b: float) -> float:
    """Math.max: NaN wins, and +0 beats -0 (Python's max returns the first)."""
    if a != a or b != b:
        return math.nan
    if a == b == 0:
        return 0.0 if (math.copysign(1, a) > 0 or math.copysign(1, b) > 0) else -0.0
    return a if a > b else b


def js_min(a: float, b: float) -> float:
    """Math.min: NaN wins, and -0 beats +0."""
    if a != a or b != b:
        return math.nan
    if a == b == 0:
        return -0.0 if (math.copysign(1, a) < 0 or math.copysign(1, b) < 0) else 0.0
    return a if a < b else b


def fround(v: float) -> float:
    """Math.fround: round to float32 (overflow gives +-Infinity, not an error)."""
    try:
        return struct.unpack("<f", struct.pack("<f", v))[0]
    except OverflowError:
        return math.copysign(math.inf, v)


def js_len(s: str) -> int:
    """String.length: UTF-16 code units (an emoji counts 2)."""
    return len(s.encode("utf-16-le", "surrogatepass")) // 2


# ECMAScript WhiteSpace + LineTerminator: what trim() strips and \s matches.
# Python's \s and str.strip() differ (they include \x1c-\x1f and \x85, and
# miss ﻿).
JS_WS = (
    "\t\n\v\f\r          "
    "        　﻿"
)
_JS_WS_RUN = re.compile(f"[{re.escape(JS_WS)}]+")


def js_trim(s: str) -> str:
    return s.strip(JS_WS)


def js_collapse_ws(s: str) -> str:
    """s.replace(/\\s+/g, " ")"""
    return _JS_WS_RUN.sub(" ", s)


def js_upper(s: str) -> str:
    return s.upper()
