import type { Cluster } from "../../../domain/models/cluster.js";

/** The `lore.clusters` store: one row per (floorUrl, id). */
export interface ClustersPort {
  list(): Promise<Cluster[]>;
  find(id: string): Promise<Cluster | null>;
  /** Idempotent on (floorUrl, id): a second insert of the key changes nothing. */
  insert(row: Cluster): Promise<void>;
  remove(floorUrl: string, id: string): Promise<void>;
}
