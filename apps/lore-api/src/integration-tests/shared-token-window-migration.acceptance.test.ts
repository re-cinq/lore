import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

describe("shared token observation tables and initial window migration (FR-120, FR-407)", () => {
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

  it("creates lore.shared_token_uses and lore.shared_token_window with one initial window row recording when the migration ran", async () => {
    const usesColsRes = await pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'lore' AND table_name = 'shared_token_uses'",
    );
    const windowColsRes = await pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'lore' AND table_name = 'shared_token_window'",
    );
    const windowRowsRes = await pool.query<{
      started_at: Date | null;
      heartbeat_at: Date | null;
    }>("SELECT started_at, heartbeat_at FROM lore.shared_token_window");

    const usesColumns = usesColsRes.rows.map((r) => r.column_name);
    const windowColumns = windowColsRes.rows.map((r) => r.column_name);

    expect(usesColumns).toEqual(
      expect.arrayContaining(["id", "used_at", "caller", "github_repo_id"]),
    );
    expect(windowColumns).toEqual(
      expect.arrayContaining(["started_at", "heartbeat_at"]),
    );
    expect({
      rowCount: windowRowsRes.rows.length,
      hasStartedAt: windowRowsRes.rows[0]?.started_at instanceof Date,
      hasHeartbeatAt: windowRowsRes.rows[0]?.heartbeat_at instanceof Date,
    }).toEqual({
      rowCount: 1,
      hasStartedAt: true,
      hasHeartbeatAt: true,
    });
  });
});
