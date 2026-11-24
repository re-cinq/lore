import { enforceTrue } from "../lib/enforce.js";
/** Memory store abstraction, the seam Lore's memory layer talks to; Postgres is its only backend. */

// Ports + shapes (PgPool/MemoryTxClient/hasConnect/DgraphTxn/DgraphClientPort/WriteResult/MemoryRecord/MemoryStore) live in memory-store-types.ts, re-exported for import-path back-compat.
export {
  type PgPool,
  type MemoryTxClient,
  hasConnect,
  type DgraphTxn,
  type DgraphClientPort,
  type WriteResult,
  type MemoryRecord,
  type MemoryStore,
} from "../domain/memory-store-types.js";
import type { PgPool, MemoryStore } from "../domain/memory-store-types.js";

// ── Selection ────────────────────────────────────────────────────────

import { PostgresMemoryStore } from "./postgres-memory-store.js";

export function selectMemoryStore(clients: { pgPool?: unknown }): MemoryStore {
  enforceTrue(clients.pgPool, Error, "selectMemoryStore needs a pgPool client");

  return new PostgresMemoryStore(clients.pgPool as PgPool);
}

// ── Singleton ────────────────────────────────────────────────────────

let registeredStore: MemoryStore | null = null;

export function setMemoryStore(store: MemoryStore): void {
  registeredStore = store;
}

export function memoryStore(): MemoryStore {
  enforceTrue(
    registeredStore,
    Error,
    "No memory store configured — call setMemoryStore() at startup",
  );

  return registeredStore;
}
