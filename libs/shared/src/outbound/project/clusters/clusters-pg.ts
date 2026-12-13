import {
  CLUSTER_COLUMNS,
  CLUSTER_TABLE,
  type Cluster,
} from "../../../domain/models/cluster.js";
import { fromRow, selectList, type DbRow } from "../../../lib/row.js";
import type { PgPool } from "../../memory-store.js";
import type { ClustersPort } from "./clusters-port.js";

/** Postgres-backed ClustersPort over `lore.clusters`. */
export class PgClusters implements ClustersPort {
  constructor(private readonly pool: PgPool) {}

  async list(): Promise<Cluster[]> {
    const { rows } = await this.pool.query<DbRow>(
      `SELECT ${selectList(CLUSTER_COLUMNS)} FROM ${CLUSTER_TABLE}
        ORDER BY floor_url, id`,
    );

    return rows.map((row) => fromRow<Cluster>(CLUSTER_COLUMNS, row));
  }

  async find(id: string): Promise<Cluster | null> {
    const { rows } = await this.pool.query<DbRow>(
      `SELECT ${selectList(CLUSTER_COLUMNS)} FROM ${CLUSTER_TABLE}
        WHERE id = $1 ORDER BY floor_url LIMIT 1`,
      [id],
    );

    return rows[0] ? fromRow<Cluster>(CLUSTER_COLUMNS, rows[0]) : null;
  }

  async insert(row: Cluster): Promise<void> {
    await this.pool.query(
      `INSERT INTO ${CLUSTER_TABLE} (floor_url, id, created_by, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (floor_url, id) DO NOTHING`,
      [row.floorUrl, row.id, row.createdBy, row.createdAt],
    );
  }

  async remove(floorUrl: string, id: string): Promise<void> {
    await this.pool.query(
      `DELETE FROM ${CLUSTER_TABLE} WHERE floor_url = $1 AND id = $2`,
      [floorUrl, id],
    );
  }
}
