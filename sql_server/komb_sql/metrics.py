"""Counters and latency histograms, served at /metrics."""

from __future__ import annotations

import time
from collections import Counter, defaultdict

# Bucket upper bounds in microseconds.
BUCKETS = (50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000, 1_000_000, float("inf"))


class Histogram:
    def __init__(self):
        self.counts = [0] * len(BUCKETS)
        self.total = 0
        self.sum_us = 0.0
        self.max_us = 0.0

    def add(self, us: float) -> None:
        for i, b in enumerate(BUCKETS):
            if us <= b:
                self.counts[i] += 1
                break
        self.total += 1
        self.sum_us += us
        self.max_us = max(self.max_us, us)

    def quantile(self, q: float) -> float | None:
        if not self.total:
            return None
        target = q * self.total
        seen = 0
        for b, c in zip(BUCKETS, self.counts):
            seen += c
            if seen >= target:
                return b
        return None

    def json(self) -> dict:
        return {
            "count": self.total,
            "meanUs": round(self.sum_us / self.total, 1) if self.total else None,
            "p50Us": self.quantile(0.5), "p95Us": self.quantile(0.95), "p99Us": self.quantile(0.99),
            "maxUs": round(self.max_us, 1),
        }


class Metrics:
    def __init__(self):
        self.started = time.time()
        self.tx_count = 0
        self.rows_changed = 0
        self.max_queue = 0
        self.exec_us: dict[str, Histogram] = defaultdict(Histogram)
        self.views_us: dict[str, Histogram] = defaultdict(Histogram)
        self.call_us: dict[str, Histogram] = defaultdict(Histogram)
        self.errors: Counter[str] = Counter()

    def record_tx(self, name: str, rows: int, t0, t_commit, t_views, t_end, queue: int) -> None:
        self.tx_count += 1
        self.rows_changed += rows
        self.max_queue = max(self.max_queue, queue)
        self.exec_us[name].add((t_commit - t0) * 1e6)
        self.views_us[name].add((t_views - t_commit) * 1e6)

    def record_call(self, reducer: str, error: str | None, t_recv: float) -> None:
        self.call_us[reducer].add((time.perf_counter() - t_recv) * 1e6)
        if error:
            self.errors[f"{reducer}: {error}"] += 1

    def json(self, extra: dict | None = None) -> dict:
        from .reducers import game

        return {
            "uptimeS": round(time.time() - self.started, 1),
            "transactions": self.tx_count,
            "rowsChanged": self.rows_changed,
            "maxWriterQueue": self.max_queue,
            "nanMovesIgnored": game.NAN_MOVES_IGNORED,
            "execUs": {k: v.json() for k, v in self.exec_us.items()},
            "viewsUs": {k: v.json() for k, v in self.views_us.items()},
            "serverCallUs": {k: v.json() for k, v in self.call_us.items()},
            "errors": dict(self.errors.most_common(50)),
            **(extra or {}),
        }
