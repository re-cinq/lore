import type { PgPool } from "../../memory-store.js";
import type { WebhookActivityPort } from "./webhook-activity-port.js";

const LAST_FOR_REPO = `SELECT max(captured_at) AS at FROM pipeline.events WHERE source = 'github' AND repo = $1`;
const LAST_ANYWHERE = `SELECT max(captured_at) AS at FROM pipeline.events WHERE source = 'github'`;

/** Postgres-backed WebhookActivityPort; the per-repo read rides `events_repo_idx`. */
export class PgWebhookActivity implements WebhookActivityPort {
  constructor(private readonly pool: PgPool) {}

  lastGithubEventAt(repo: string): Promise<Date | null> {
    return this.newest(LAST_FOR_REPO, [repo]);
  }

  lastGithubEventAnywhere(): Promise<Date | null> {
    return this.newest(LAST_ANYWHERE, []);
  }

  private async newest(sql: string, params: string[]): Promise<Date | null> {
    const { rows } = await this.pool.query<{ at: Date | null }>(sql, params);

    return rows[0]?.at ?? null;
  }
}
