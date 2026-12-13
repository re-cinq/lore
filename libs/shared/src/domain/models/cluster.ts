import { z } from "zod";
import type { ColumnMap } from "../../lib/row.js";

/** `lore.clusters` — one row per cluster Lore knows, keyed by the floor it joined (specs/running-stations-in-any-k8s-cluster FR9). */

export const ClusterSchema = z.object({
  /** Public URL of the floor the cluster joined. */
  floorUrl: z.string(),
  id: z.string(),
  createdBy: z.string(),
  createdAt: z.date(),
});

export type Cluster = z.infer<typeof ClusterSchema>;

export const CLUSTER_COLUMNS = {
  floorUrl: "floor_url",
  id: "id",
  createdBy: "created_by",
  createdAt: "created_at",
} as const satisfies ColumnMap<Cluster>;

export const CLUSTER_TABLE = "lore.clusters";
