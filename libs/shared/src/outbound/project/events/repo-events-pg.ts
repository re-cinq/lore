import { fromRow, selectList, type DbRow } from "../../../lib/row.js";
import type { PgPool } from "../../memory-store.js";
import {
  REPO_EVENT_COLUMNS,
  type RepoEvent,
  type RepoEventsPage,
  type RepoEventsPort,
} from "./repo-events-port.js";

const UNDEFINED_TABLE = "42P01";

/** `pipeline.events.id` is a bigint: anything else names no event, and Postgres would refuse it rather than find nothing. */
const EVENT_ID = /^\d{1,19}$/;

/** The status is the stations drain's delivery of the event, not a column of it: `pipeline.events` records only what was captured, and the drain is its one consumer since the floor's subscription went (migration 0095). */
const PAGE_SQL = `SELECT ${selectList(REPO_EVENT_COLUMNS, "event")}, COALESCE(delivery.status, 'undelivered') AS status
       FROM pipeline.events event
       LEFT JOIN pipeline.event_deliveries delivery
         ON delivery.event_id = event.id AND delivery.subscriber = 'stations'
      WHERE event.repo = $1
      ORDER BY event.captured_at DESC, event.id DESC
      LIMIT $2 OFFSET $3`;

/** Postgres-backed RepoEventsPort over `pipeline.events`; a database without the table lists no event. */
export class PgRepoEvents implements RepoEventsPort {
  constructor(private readonly pool: PgPool) {}

  async page(repo: string, { limit, offset }: RepoEventsPage) {
    const { rows } = await this.pool
      .query<DbRow>(PAGE_SQL, [repo, limit, offset])
      .catch(noRowsWhenTableMissing);

    return rows.map((row): RepoEvent => ({
      ...fromRow<Omit<RepoEvent, "status">>(REPO_EVENT_COLUMNS, row),
      status: row.status as string,
    }));
  }

  async payload(repo: string, id: string): Promise<unknown> {
    if (!EVENT_ID.test(id)) {
      return null;
    }
    const { rows } = await this.pool.query<{
      payload: unknown;
      repo: string | null;
    }>(
      `SELECT params->'payload' AS payload, repo
         FROM pipeline.events
        WHERE id = $1`,
      [id],
    );
    const row = rows.at(0);

    return row?.repo === repo ? row.payload : null;
  }
}

function noRowsWhenTableMissing(err: unknown): { rows: DbRow[] } {
  if ((err as { code?: string }).code === UNDEFINED_TABLE) {
    return { rows: [] };
  }

  throw err;
}
