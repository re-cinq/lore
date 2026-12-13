import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ADD_INDEX = readFileSync(
  join(
    import.meta.dirname,
    ...["..", "..", "..", "..", "deploy", "chart", "charts", "ui-helm"],
    "migrations",
    "0162_repos_lower_full_name_idx.sql",
  ),
  "utf-8",
);
const INDEX = "repos_lower_full_name_idx";
const DROP_INDEX = `DROP INDEX IF EXISTS lore.${INDEX}`;
const HELD_READ =
  "EXPLAIN (FORMAT JSON) SELECT full_name FROM lore.repos WHERE lower(full_name) = lower('it-index/Lore')";

const indexesIn = (plan: unknown): string[] =>
  JSON.stringify(plan).match(/"Index Name":"[^"]+"/g) ?? [];

describe("migration 0162: the index on lower(full_name) of lore.repos", () => {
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
    await pool.query(ADD_INDEX);
    await pool.end();
  });

  it("finds a repository by its name in any case through the index once applied, and a second run changes nothing", async () => {
    const client = await pool.connect();
    const planned = async () => {
      await client.query("SET LOCAL enable_seqscan = off");
      const { rows } = await client.query<{ "QUERY PLAN": unknown }>(HELD_READ);

      return indexesIn(rows[0]["QUERY PLAN"]).includes(
        `"Index Name":"${INDEX}"`,
      );
    };

    try {
      await client.query("BEGIN");
      await client.query(DROP_INDEX);
      const before = await planned();

      await client.query(ADD_INDEX);
      await client.query(ADD_INDEX);

      expect({ before, after: await planned() }).toEqual({
        before: false,
        after: true,
      });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("stops over an invalid index left by a cancelled concurrent build and names the DROP INDEX CONCURRENTLY that removes it", async () => {
    const client = await pool.connect();

    try {
      await client.query(DROP_INDEX);
      await client.query(
        "INSERT INTO lore.repos (owner, name, full_name) VALUES ('it-index', 'twin', 'it-index/twin'), ('it-index', 'Twin', 'it-index/Twin')",
      );
      await client
        .query(
          `CREATE UNIQUE INDEX CONCURRENTLY ${INDEX} ON lore.repos (lower(full_name))`,
        )
        .catch(() => undefined);
      await client.query("BEGIN");
      const outcome = await client.query(ADD_INDEX).then(
        () => ({ message: "applied", hint: "" }),
        (err: pg.DatabaseError) => ({
          message: err.message,
          hint: err.hint ?? "",
        }),
      );

      expect(outcome).toEqual({
        message: `lore.${INDEX} exists but is invalid (a CONCURRENTLY build that is still running or was cancelled)`,
        hint: `If a CREATE INDEX CONCURRENTLY is still running, wait for it to finish; otherwise run DROP INDEX CONCURRENTLY lore.${INDEX}; then deploy again.`,
      });
    } finally {
      await client.query("ROLLBACK");
      await client.query(DROP_INDEX);
      await client.query("DELETE FROM lore.repos WHERE owner = 'it-index'");
      client.release();
    }
  });
});
