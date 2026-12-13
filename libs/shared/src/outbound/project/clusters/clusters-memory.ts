import type { Cluster } from "../../../domain/models/cluster.js";
import type { ClustersPort } from "./clusters-port.js";

/** In-memory ClustersPort; the behavioural spec the Postgres adapter must match. */
export class InMemoryClusters implements ClustersPort {
  private readonly rows = new Map<string, Cluster>();

  private static key(floorUrl: string, id: string): string {
    return JSON.stringify([floorUrl, id]);
  }

  async list(): Promise<Cluster[]> {
    return [...this.rows.values()].map((row) => ({ ...row }));
  }

  async find(id: string): Promise<Cluster | null> {
    const row = [...this.rows.values()].find((r) => r.id === id);

    return row ? { ...row } : null;
  }

  async insert(row: Cluster): Promise<void> {
    const key = InMemoryClusters.key(row.floorUrl, row.id);

    if (!this.rows.has(key)) {
      this.rows.set(key, { ...row });
    }
  }

  async remove(floorUrl: string, id: string): Promise<void> {
    this.rows.delete(InMemoryClusters.key(floorUrl, id));
  }
}
