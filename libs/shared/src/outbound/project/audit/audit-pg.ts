import type { PgPool } from "../../memory-store.js";
import type { AuditPort, AuditLogEntry } from "./audit-port.js";

/** Postgres-backed {@link AuditPort}: a single INSERT into `pipeline.audit_log`. Relocated from the agent's `repositories/audit-log` so the runner reaches the audit trail through the Project facade. */
export class PgAudit implements AuditPort {
  constructor(private readonly pool: PgPool) {}

  async write(entry: AuditLogEntry): Promise<void> {
    await this.pool.query(
      `INSERT INTO pipeline.audit_log
         (event_type, task_id, repo, actor, payload)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING`,
      [
        entry.event_type,
        entry.task_id ?? null,
        entry.repo ?? null,
        entry.actor ?? null,
        JSON.stringify(entry.payload),
      ],
    );
  }

  async hasEntry(
    eventType: string,
    repo: string,
    fields: Record<string, unknown>,
  ): Promise<boolean> {
    const { rows } = await this.pool.query(HAS_ENTRY_SQL, [
      eventType,
      repo,
      JSON.stringify(fields),
    ]);

    return rows.length > 0;
  }
}

const HAS_ENTRY_SQL = `SELECT 1 FROM pipeline.audit_log
  WHERE event_type = $1 AND repo = $2 AND payload @> $3::jsonb
  LIMIT 1`;
