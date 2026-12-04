// Wire format of sql_server/ (docs/sql-backend/server-plan.md section 3).
// JSON text frames; identities are hex, u64 ids and timestamps are decimal
// strings, None is null. These decoders turn rows into the same objects the
// SpacetimeDB SDK produces.
import { Identity, Timestamp } from "spacetimedb";
import type { ViewName } from "../types";

export const PROTOCOL_VERSION = 1;

export type WireRow = Record<string, unknown>;

export interface WireDelta {
  inserts?: WireRow[];
  deletes?: string[];
  updates?: WireRow[];
}

export type ServerMessage =
  | { type: "welcome"; protocol: number; identity: string; token: string; connectionId: string; serverTime: string }
  | { type: "snapshot"; views: Record<ViewName, WireRow[]> }
  | { type: "applied" }
  | { type: "tx"; txId: string; ts: string; reducer: string; views: Partial<Record<ViewName, WireDelta>> }
  | { type: "result"; id: number; ok: boolean; txId: string | null; error?: string }
  | { type: "pong"; id: number; serverTime: string }
  | { type: "error"; code: string; message: string };

/** Close codes the server uses. */
export const Close = {
  ProtocolError: 4000,
  HelloTimeout: 4001,
  BadVersion: 4002,
  InvalidToken: 4003,
  SlowConsumer: 4008,
} as const;

type Kind = "identity" | "u64" | "timestamp" | "optIdentity" | "optTimestamp" | "optString";

// Fields that need decoding; everything else (numbers, strings, bools) is used as-is.
const FIELDS: Record<ViewName, Record<string, Kind>> = {
  myLobby: { host: "identity" },
  myLobbyMembers: { id: "identity", joinedAt: "timestamp" },
  myLobbyChat: { id: "u64", seq: "u64", sender: "optIdentity", sentAt: "timestamp" },
  myGame: { id: "u64", startedAt: "timestamp", winnerName: "optString" },
  myGamePlayers: { id: "identity", hitAt: "optTimestamp" },
  gamePlayerPos: { id: "identity", gameId: "u64" },
  myGameBoxes: { id: "u64" },
  myGameBombs: { id: "u64", owner: "identity", placedAt: "timestamp", explodeAt: "timestamp", kickedAt: "timestamp" },
  myGamePowerups: { id: "u64" },
  activeGames: { id: "u64", startedAt: "timestamp" },
};

/** Primary key field of each view, as it appears in `deletes`. */
export const PK: Record<ViewName, string> = {
  myLobby: "code",
  myLobbyMembers: "id",
  myLobbyChat: "id",
  myGame: "id",
  myGamePlayers: "id",
  gamePlayerPos: "id",
  myGameBoxes: "id",
  myGameBombs: "id",
  myGamePowerups: "id",
  activeGames: "id",
};

function decodeValue(kind: Kind, v: unknown): unknown {
  switch (kind) {
    case "identity":
      return new Identity(v as string);
    case "u64":
      return BigInt(v as string);
    case "timestamp":
      return new Timestamp(BigInt(v as string));
    case "optIdentity":
      return v == null ? undefined : new Identity(v as string);
    case "optTimestamp":
      return v == null ? undefined : new Timestamp(BigInt(v as string));
    case "optString":
      return v == null ? undefined : v;
  }
}

export function decodeRow(view: ViewName, wire: WireRow): unknown {
  const out: Record<string, unknown> = { ...wire };
  for (const [field, kind] of Object.entries(FIELDS[view])) {
    out[field] = decodeValue(kind, wire[field]);
  }
  return out;
}

/** Reducer args to JSON: bigint and Identity to strings, NaN/Infinity spelled out. */
export function encodeArgs(args: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "bigint") out[k] = v.toString();
    else if (v instanceof Identity) out[k] = v.toHexString();
    else if (typeof v === "number" && !Number.isFinite(v)) out[k] = String(v); // "NaN", "Infinity"
    else out[k] = v;
  }
  return out;
}
