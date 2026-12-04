"""FastAPI app: the /ws endpoint plus /health, /metrics and (with --admin) /admin/reset."""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect

from . import config
from .protocol import dumps, loads
from .server import Connection, InvalidToken, Server

log = logging.getLogger("poptag_sql")


def create_app(db_path: str = ":memory:", *, sync: str = "normal", clock=None, rng=None,
               bench_timings: bool = False, admin: bool = False) -> FastAPI:
    server_box: dict[str, Server] = {}

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        server = Server(db_path, sync=sync, clock=clock, rng=rng, bench_timings=bench_timings)
        await server.start()
        server_box["s"] = server
        _app.state.server = server
        try:
            yield
        finally:
            await server.stop()

    app = FastAPI(title="poptag-sql", lifespan=lifespan)

    @app.get("/health")
    async def health():
        return {"ok": True}

    @app.get("/metrics")
    async def metrics():
        s = server_box["s"]
        return s.metrics.json({"connections": len(s.conns), "identitiesOnline": len(s.by_identity)})

    @app.post("/admin/reset")
    async def reset():
        if not admin:
            raise HTTPException(404)
        await server_box["s"].reset()
        return {"ok": True}

    @app.websocket("/ws")
    async def ws_endpoint(ws: WebSocket):
        await ws.accept()
        server = server_box["s"]

        async def close(code: int, reason: str):
            try:
                await ws.close(code, reason)
            except Exception:
                pass

        conn = Connection(send=ws.send_text, close=close)
        try:
            hello = loads(await asyncio.wait_for(ws.receive_text(), config.HELLO_TIMEOUT_S))
        except asyncio.TimeoutError:
            await close(4001, "hello timeout")
            return
        except (WebSocketDisconnect, ValueError):
            await close(4000, "bad hello")
            return
        if not isinstance(hello, dict) or hello.get("type") != "hello":
            await close(4000, "first message must be hello")
            return
        if hello.get("protocol") != config.PROTOCOL_VERSION:
            await close(4002, "unsupported protocol version")
            return

        conn.sender_task = asyncio.create_task(conn.run_sender())
        try:
            await server.connect(conn, hello.get("token"))
        except InvalidToken:
            await close(4003, "invalid token")
            conn.sender_task.cancel()
            return

        try:
            while True:
                msg = loads(await ws.receive_text())
                kind = msg.get("type") if isinstance(msg, dict) else None
                if kind == "call":
                    server.call(conn, msg.get("id"), msg.get("reducer"), msg.get("args", {}))
                elif kind == "ping":
                    conn.enqueue(dumps({"type": "pong", "id": msg.get("id"),
                                        "serverTime": str(server.clock.now_us())}))
                else:
                    conn.enqueue(dumps({"type": "error", "code": "bad_message", "message": f"unknown type {kind!r}"}))
        except WebSocketDisconnect:
            pass
        except Exception:
            log.exception("connection error")
        finally:
            conn.open = False
            server.disconnect(conn)
            conn.queue.put_nowait(None)

    return app
