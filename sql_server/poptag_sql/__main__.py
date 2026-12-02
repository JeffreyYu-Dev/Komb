"""python -m poptag_sql [--db poptag.sqlite] [--port 8000] [--sync normal|full|off] [--bench-timings] [--admin]"""

from __future__ import annotations

import argparse
import logging

import uvicorn

from .app import create_app


def main() -> None:
    p = argparse.ArgumentParser(prog="poptag_sql", description="FastAPI + SQLite twin of the Poptag SpacetimeDB module")
    p.add_argument("--db", default="poptag.sqlite", help="SQLite file, or :memory:")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--sync", choices=("normal", "full", "off"), default="normal",
                   help="SQLite synchronous mode (durability vs speed)")
    p.add_argument("--bench-timings", action="store_true", help="attach server timings to call results")
    p.add_argument("--admin", action="store_true", help="enable POST /admin/reset")
    a = p.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    app = create_app(a.db, sync=a.sync, bench_timings=a.bench_timings, admin=a.admin)
    # All state lives in this one process: never run more than one worker.
    uvicorn.run(app, host=a.host, port=a.port, workers=1, log_level="info", ws_max_size=1 << 20)


if __name__ == "__main__":
    main()
