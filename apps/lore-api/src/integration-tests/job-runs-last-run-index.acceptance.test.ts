import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { readFileSync } from "node:fs";
import { withShortLockTimeout } from "./short-lock-timeout.js";
import { join } from "node:path";
import { PgJobRuns } from "@re-cinq/lore-shared/project/job-runs/job-runs-pg.js";

const MIGRATION = readFileSync(
  join(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "..",
    "deploy",
    "chart",
    "charts",
    "ui-helm",
    "migrations",
    "0157_job_runs_name_idx.sql",
  ),
  "utf-8",
);

const JOB_COUNT = 18;
const ROW_COUNT = 50_000;

interface PlanNode {
  "Node Type": string;
  "Index Name"?: string;
  Plans?: PlanNode[];
}

async function lastRunPlan(
  client: pg.PoolClient,
  jobName: string,
): Promise<{ scans: string[]; indexes: string[] }> {
  let plan: PlanNode | null = null;

  await new PgJobRuns({
    async query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }> {
      const { rows } = await client.query(
        `EXPLAIN (FORMAT JSON) ${text}`,
        params,
      );

      plan = rows[0]["QUERY PLAN"][0].Plan as PlanNode;

      return { rows: [] };
    },
  }).lastRun(jobName);

  const nodes = nodesOf(plan as unknown as PlanNode);

  return {
    scans: nodes
      .map((n) => n["Node Type"])
      .filter((type) => type.endsWith("Scan")),
    indexes: nodes.flatMap((n) => (n["Index Name"] ? [n["Index Name"]] : [])),
  };
}

function nodesOf(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(nodesOf)];
}

describe("migration 0157: the index behind a job's last run", () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432", 10),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it("reads merge_check's last run from idx_job_runs_name once the migration ran, where a table of 50,000 runs with only its primary key is scanned whole", async () => {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      await client.query("DROP INDEX IF EXISTS pipeline.idx_job_runs_name");
      await client.query(
        `INSERT INTO pipeline.job_runs (job_name, started_at, status)
         SELECT CASE WHEN n % $1 = 0 THEN 'merge_check' ELSE 'job_' || (n % $1) END,
                now() - make_interval(mins => n),
                'completed'
         FROM generate_series(1, $2::int) AS n`,
        [JOB_COUNT, ROW_COUNT],
      );
      await client.query("ANALYZE pipeline.job_runs");

      const before = await lastRunPlan(client, "merge_check");

      await client.query(MIGRATION);
      const after = await lastRunPlan(client, "merge_check");

      await client.query(MIGRATION);
      const again = await lastRunPlan(client, "merge_check");

      expect({ before, after, again }).toEqual({
        before: { scans: ["Seq Scan"], indexes: [] },
        after: {
          scans: ["Index Only Scan"],
          indexes: ["idx_job_runs_name"],
        },
        again: {
          scans: ["Index Only Scan"],
          indexes: ["idx_job_runs_name"],
        },
      });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("applies over a valid idx_job_runs_name at once while another transaction is writing a run, since it takes no lock on the table", async () => {
    const writer = await pool.connect();
    const migrator = await pool.connect();

    try {
      await writer.query("BEGIN");
      await writer.query(
        "INSERT INTO pipeline.job_runs (job_name, status) VALUES ('merge_check', 'running')",
      );
      await migrator.query("SET statement_timeout = '3s'");
      await migrator.query("BEGIN");

      const applied = await migrator.query(MIGRATION).then(
        () => "applied",
        (err: Error) => err.message,
      );

      expect(applied).toBe("applied");
    } finally {
      await migrator.query("ROLLBACK");
      await migrator.query("RESET statement_timeout");
      await writer.query("ROLLBACK");
      migrator.release();
      writer.release();
    }
  });

  it("gives up after its 10 second lock timeout instead of queueing writers when idx_job_runs_name is missing and another transaction is writing a run", async () => {
    const writer = await pool.connect();
    const migrator = await pool.connect();

    try {
      await migrator.query("DROP INDEX IF EXISTS pipeline.idx_job_runs_name");
      await writer.query("BEGIN");
      await writer.query(
        "INSERT INTO pipeline.job_runs (job_name, status) VALUES ('merge_check', 'running')",
      );
      await migrator.query("BEGIN");

      const outcome = await migrator
        .query(withShortLockTimeout(MIGRATION))
        .then(
          () => "applied",
          (err: Error) => err.message,
        );

      expect(outcome).toBe("canceling statement due to lock timeout");
    } finally {
      await migrator.query("ROLLBACK");
      await writer.query("ROLLBACK");
      await migrator.query(
        "CREATE INDEX IF NOT EXISTS idx_job_runs_name ON pipeline.job_runs (job_name, started_at DESC)",
      );
      migrator.release();
      writer.release();
    }
  });

  it("stops over an invalid idx_job_runs_name left by a cancelled concurrent build and names the DROP INDEX CONCURRENTLY that removes it", async () => {
    const client = await pool.connect();

    try {
      await client.query("DROP INDEX IF EXISTS pipeline.idx_job_runs_name");
      await client.query(
        `INSERT INTO pipeline.job_runs (job_name, started_at, status)
         VALUES ('invalid-index-probe', '2026-12-07T09:00:00Z', 'completed'),
                ('invalid-index-probe', '2026-12-07T09:00:00Z', 'completed')`,
      );
      await client
        .query(
          "CREATE UNIQUE INDEX CONCURRENTLY idx_job_runs_name ON pipeline.job_runs (job_name, started_at DESC)",
        )
        .catch(() => undefined);
      await client.query("BEGIN");

      const refused = await client.query(MIGRATION).then(
        () => ({ message: "applied", hint: "" }),
        (err: pg.DatabaseError) => ({
          message: err.message,
          hint: err.hint ?? "",
        }),
      );

      await client.query("ROLLBACK");

      expect(refused).toEqual({
        message:
          "pipeline.idx_job_runs_name exists but is invalid (a CONCURRENTLY build that is still running or was cancelled)",
        hint: "If a CREATE INDEX CONCURRENTLY is still running, wait for it to finish; otherwise run DROP INDEX CONCURRENTLY pipeline.idx_job_runs_name; then deploy again.",
      });
    } finally {
      await client.query("ROLLBACK");
      await client.query("DROP INDEX IF EXISTS pipeline.idx_job_runs_name");
      await client.query(
        "DELETE FROM pipeline.job_runs WHERE job_name = 'invalid-index-probe'",
      );
      await client.query(
        "CREATE INDEX IF NOT EXISTS idx_job_runs_name ON pipeline.job_runs (job_name, started_at DESC)",
      );
      client.release();
    }
  });
});
