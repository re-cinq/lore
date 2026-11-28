// Postgres store of `lore.spec_tickets_skips`: merged pull requests that started no spec-tickets run, read by the Loops tab and the plan page.
import {
  SPEC_TICKETS_SKIP_TABLE,
  type SpecTicketsSkipRow,
} from "../../../domain/models/spec-tickets-skip.js";
import type { PgPool } from "../../memory-store.js";

export type NewSpecTicketsSkip = Omit<SpecTicketsSkipRow, "createdAt">;

interface RawSkipRow {
  repo: string;
  pr_number: number;
  pr_url: string | null;
  title: string;
  reason: string;
  detail: string;
  created_at: Date | string;
}

const UPSERT_SQL = `INSERT INTO ${SPEC_TICKETS_SKIP_TABLE} (repo, pr_number, pr_url, title, reason, detail, created_at)
  VALUES ($1, $2, $3, $4, $5, $6, now())
  ON CONFLICT (repo, pr_number) DO UPDATE SET
    pr_url = EXCLUDED.pr_url,
    title = EXCLUDED.title,
    reason = EXCLUDED.reason,
    detail = EXCLUDED.detail,
    created_at = now()`;

const LIST_SINCE_SQL = `SELECT repo, pr_number, pr_url, title, reason, detail, created_at
  FROM ${SPEC_TICKETS_SKIP_TABLE}
  WHERE repo = $1 AND created_at >= $2::timestamptz
  ORDER BY created_at DESC`;

const DETAIL_SQL = `SELECT detail
  FROM ${SPEC_TICKETS_SKIP_TABLE}
  WHERE repo = $1 AND pr_number = $2`;

export class PgSpecTicketsSkips {
  constructor(private readonly pool: PgPool) {}

  async record(skip: NewSpecTicketsSkip): Promise<void> {
    await this.pool.query(UPSERT_SQL, [
      skip.repo,
      skip.prNumber,
      skip.prUrl,
      skip.title,
      skip.reason,
      skip.detail,
    ]);
  }

  async listSince(repo: string, since: string): Promise<SpecTicketsSkipRow[]> {
    const { rows } = await this.pool.query<RawSkipRow>(LIST_SINCE_SQL, [
      repo,
      since,
    ]);

    return rows.map(toSkipRow);
  }

  async detailFor(repo: string, prNumber: number): Promise<string | null> {
    const { rows } = await this.pool.query<{ detail: string }>(DETAIL_SQL, [
      repo,
      prNumber,
    ]);

    return rows[0]?.detail ?? null;
  }
}

function toSkipRow(row: RawSkipRow): SpecTicketsSkipRow {
  return {
    repo: row.repo,
    prNumber: row.pr_number,
    prUrl: row.pr_url,
    title: row.title,
    reason: row.reason,
    detail: row.detail,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}
