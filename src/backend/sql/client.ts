// SQL backend: one WebSocket to sql_server/, a row cache per view, and
// reducer calls matched to their results. No DOM use, so the benchmark load
// generator can run it in Node too.
import { Identity } from "spacetimedb";
import {
  VIEW_NAMES,
  type Backend,
  type BackendHooks,
  type BackendOptions,
  type Reducers,
  type RowEvent,
  type ViewName,
  type ViewRows,
} from "../types";
import {
  Close,
  PK,
  PROTOCOL_VERSION,
  decodeRow,
  encodeArgs,
  type ServerMessage,
  type WireDelta,
  type WireRow,
} from "./protocol";

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

type Pending = { resolve: () => void; reject: (e: Error) => void };

export class SqlClient implements Backend {
  readonly reducers: Reducers;

  private ws: WebSocket | null = null;
  private token: string | undefined;
  private readonly url: string;
  private readonly hooks: BackendHooks;
  private cache = new Map<ViewName, Map<string, unknown>>(VIEW_NAMES.map((v) => [v, new Map()]));
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private live = false; // welcome received on the current socket
  private attempt = 0;
  private stopped = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor({ host, token, hooks }: BackendOptions) {
    this.url = host;
    this.token = token;
    this.hooks = hooks;
    const call = (reducer: string) => (args: object) => this.call(reducer, args);
    this.reducers = {
      createLobby: call("createLobby"),
      joinLobby: call("joinLobby"),
      leaveLobby: call("leaveLobby"),
      toggleReady: call("toggleReady"),
      startGame: call("startGame"),
      kickPlayer: call("kickPlayer"),
      sendChat: call("sendChat"),
      leaveGame: call("leaveGame"),
      endGameEarly: call("endGameEarly"),
      movePlayer: call("movePlayer"),
      placeBomb: call("placeBomb"),
      kickBomb: call("kickBomb"),
    };
    this.open();
  }

  rows<V extends ViewName>(view: V): Iterable<ViewRows[V]> {
    return this.cache.get(view)!.values() as Iterable<ViewRows[V]>;
  }

  /** Close for good (no reconnect). */
  disconnect() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.ws?.close(1000, "client closed");
  }

  // ---------- connection ----------

  private open() {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    this.live = false;
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", protocol: PROTOCOL_VERSION, token: this.token ?? null }));
    ws.onmessage = (e) => this.onMessage(JSON.parse(typeof e.data === "string" ? e.data : String(e.data)));
    ws.onclose = (e) => this.onClose(ws, e.code);
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private onClose(ws: WebSocket, code: number) {
    if (ws !== this.ws) return;
    this.ws = null;
    this.live = false;
    for (const p of this.pending.values()) p.reject(new Error("Connection lost before the server answered"));
    this.pending.clear();

    if (code === Close.InvalidToken) {
      // Not a token this server issued: start over as a new player.
      console.warn("SQL server rejected the saved token; connecting as a new player");
      this.token = undefined;
    } else if (code === Close.BadVersion) {
      console.error("SQL server speaks a different protocol version");
      this.stopped = true;
    }
    const retrying = !this.stopped;
    this.hooks.disconnected(retrying);
    if (!retrying) return;

    // Exponential backoff with jitter, like the SpacetimeDB SDK.
    const base = Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** this.attempt++);
    const delay = code === Close.InvalidToken ? 0 : base / 2 + Math.random() * (base / 2);
    this.retryTimer = setTimeout(() => this.open(), delay);
  }

  private onMessage(m: ServerMessage) {
    switch (m.type) {
      case "welcome":
        this.live = true;
        this.attempt = 0;
        this.token = m.token;
        this.hooks.connected(new Identity(m.identity), m.token);
        break;
      case "snapshot":
        this.applySnapshot(m.views);
        break;
      case "applied":
        this.hooks.applied();
        break;
      case "tx":
        this.applyTx(m.views);
        break;
      case "result": {
        const p = this.pending.get(m.id);
        if (!p) break;
        this.pending.delete(m.id);
        if (m.ok) p.resolve();
        else p.reject(new Error(m.error ?? "Unknown error"));
        break;
      }
      case "error":
        console.error("SQL server:", m.code, m.message);
        break;
    }
  }

  // ---------- rows ----------

  private emit(view: ViewName, event: RowEvent, row: unknown, old?: unknown) {
    this.hooks.row(view, event, row as never, old as never);
  }

  /** Replace a view's rows, reporting the difference (also used after a reconnect). */
  private applySnapshot(views: Record<ViewName, WireRow[]>) {
    for (const view of VIEW_NAMES) {
      const cache = this.cache.get(view)!;
      const pk = PK[view];
      const fresh = new Map<string, WireRow>((views[view] ?? []).map((r) => [String(r[pk]), r]));
      for (const [key, old] of [...cache]) {
        if (!fresh.has(key)) {
          cache.delete(key);
          this.emit(view, "delete", old);
        }
      }
      for (const [key, wire] of fresh) {
        const row = decodeRow(view, wire);
        const old = cache.get(key);
        cache.set(key, row);
        if (old === undefined) this.emit(view, "insert", row);
        else if (JSON.stringify(wire) !== JSON.stringify(rawOf.get(old as object))) this.emit(view, "update", row, old);
        rawOf.set(row as object, wire);
      }
    }
  }

  /** One transaction: every view's changes applied in one synchronous pass. */
  private applyTx(views: Partial<Record<ViewName, WireDelta>>) {
    for (const view of VIEW_NAMES) {
      const d = views[view];
      if (!d) continue;
      const cache = this.cache.get(view)!;
      const pk = PK[view];
      for (const key of d.deletes ?? []) {
        const old = cache.get(key);
        if (old === undefined) continue;
        cache.delete(key);
        this.emit(view, "delete", old);
      }
      for (const wire of d.inserts ?? []) {
        const row = decodeRow(view, wire);
        rawOf.set(row as object, wire);
        cache.set(String(wire[pk]), row);
        this.emit(view, "insert", row);
      }
      for (const wire of d.updates ?? []) {
        const key = String(wire[pk]);
        const row = decodeRow(view, wire);
        rawOf.set(row as object, wire);
        const old = cache.get(key);
        cache.set(key, row);
        if (old === undefined) this.emit(view, "insert", row);
        else this.emit(view, "update", row, old);
      }
    }
  }

  // ---------- calls ----------

  private call(reducer: string, args: object): Promise<void> {
    const ws = this.ws;
    if (!ws || !this.live || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Not connected to the server"));
    }
    const id = this.nextId++;
    return new Promise<void>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ type: "call", id, reducer, args: encodeArgs(args) }));
    });
  }
}

// The wire form each cached row was decoded from, to tell whether a snapshot
// row after a reconnect actually changed.
const rawOf = new WeakMap<object, WireRow>();

export function connectSql(opts: BackendOptions): Backend {
  return new SqlClient(opts);
}
