import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { withShortLockTimeout } from "./short-lock-timeout.js";
import { join } from "node:path";

const migration = (file: string) =>
  readFileSync(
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
      file,
    ),
    "utf-8",
  );
const ADD_COLUMN = migration("0158_api_tokens_handed_to_person.sql");
const ADD_INDEX = migration("0159_api_tokens_repo_ci_active_idx.sql");
const INDEX = "api_tokens_repo_ci_active_idx";
const BUILD_INDEX = `CREATE INDEX IF NOT EXISTS ${INDEX} ON pipeline.api_tokens (github_repo_id)
  WHERE kind = 'ci' AND revoked_at IS NULL`;
const DROP_INDEX = `DROP INDEX IF EXISTS pipeline.${INDEX}`;
const DROP_COLUMN =
  "ALTER TABLE pipeline.api_tokens DROP COLUMN IF EXISTS handed_to_person";
const STAMP_USE =
  "UPDATE pipeline.api_tokens SET last_used = now() WHERE github_repo_id = $1";
const READ =
  "SELECT count(*) FROM pipeline.api_tokens WHERE github_repo_id = $1";
const LOCK_TIMEOUT = "canceling statement due to lock timeout";

interface Seed {
  name: string;
  kind: "ci" | "service";
  revoked?: boolean;
}

async function seed(
  client: pg.PoolClient,
  repoId: string,
  rows: Seed[],
): Promise<void> {
  for (const row of rows) {
    await client.query(
      `INSERT INTO pipeline.api_tokens (name, token_hash, scopes, created_by, kind, github_repo_id, revoked_at)
       VALUES ($1, $2, '{write}', 'ci-token-migrations-test', $3, $4, CASE WHEN $5 THEN now() END)`,
      [
        row.name,
        `ci-token-migrations-${repoId}-${row.name}`,
        row.kind,
        repoId,
        row.revoked === true,
      ],
    );
  }
}

async function handed(
  client: pg.PoolClient,
  repoId: string,
): Promise<Record<string, boolean>> {
  const { rows } = await client.query<{ name: string; handed: boolean }>(
    `SELECT name, handed_to_person AS handed FROM pipeline.api_tokens
      WHERE github_repo_id = $1 ORDER BY name`,
    [repoId],
  );

  return Object.fromEntries(rows.map((row) => [row.name, row.handed]));
}

async function tableFile(client: pg.PoolClient): Promise<string> {
  const { rows } = await client.query<{ file: string }>(
    "SELECT pg_relation_filenode('pipeline.api_tokens')::text AS file",
  );

  return rows[0].file;
}

const outcomeOf = (applied: Promise<unknown>) =>
  applied.then(
    () => ({ message: "applied", hint: "" }),
    (err: pg.DatabaseError) => ({ message: err.message, hint: err.hint ?? "" }),
  );

const answerOf = (asked: Promise<unknown>) =>
  asked.then(
    () => "answered",
    (err: Error) => err.message,
  );

describe("migrations 0158 and 0159: the mark and the index of a repository's CI tokens", () => {
  let pool: pg.Pool;
  const repoId = `${randomInt(3e9, 4e9)}`;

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
    await pool.query(
      "DELETE FROM pipeline.api_tokens WHERE created_by = 'ci-token-migrations-test'",
    );
    await pool.query(ADD_COLUMN);
    await pool.query(BUILD_INDEX);
    await pool.end();
  });

  describe("0158, the column", () => {
    it("adds handed_to_person without rewriting the table, and every token that existed reads false: an active CI token, a revoked one and a token of another kind", async () => {
      const client = await pool.connect();

      try {
        await client.query("BEGIN");
        await client.query(DROP_COLUMN);
        await seed(client, repoId, [
          { name: "active-ci", kind: "ci" },
          { name: "revoked-ci", kind: "ci", revoked: true },
          { name: "service", kind: "service" },
        ]);
        const before = await tableFile(client);

        await client.query(ADD_COLUMN);

        expect({
          handed: await handed(client, repoId),
          rewritten: (await tableFile(client)) !== before,
        }).toEqual({
          handed: { "active-ci": false, "revoked-ci": false, service: false },
          rewritten: false,
        });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });

    it("stores false for a token written with the column left out, as a lore-api of the release before writes it", async () => {
      const client = await pool.connect();

      try {
        await client.query("BEGIN");
        await client.query(ADD_COLUMN);
        await seed(client, repoId, [{ name: "written-by-old", kind: "ci" }]);

        expect(await handed(client, repoId)).toEqual({
          "written-by-old": false,
        });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });

    it("gives up after its 10 second lock timeout instead of queueing requests when the column is missing and another transaction is stamping a token's use", async () => {
      const writer = await pool.connect();
      const migrator = await pool.connect();

      try {
        await migrator.query(DROP_COLUMN);
        await seed(writer, repoId, [{ name: "in-use-0158", kind: "ci" }]);
        await writer.query("BEGIN");
        await writer.query(STAMP_USE, [repoId]);
        await migrator.query("BEGIN");

        expect(
          (await outcomeOf(migrator.query(withShortLockTimeout(ADD_COLUMN))))
            .message,
        ).toBe(LOCK_TIMEOUT);
      } finally {
        await migrator.query("ROLLBACK");
        await writer.query("ROLLBACK");
        await migrator.query(ADD_COLUMN);
        migrator.release();
        writer.release();
      }
    });

    it("holds reads and writes of the table only while its own transaction is open: both wait after it added the column, and both are answered once it ends", async () => {
      const other = await pool.connect();
      const migrator = await pool.connect();

      try {
        await migrator.query(DROP_COLUMN);
        await other.query("SET lock_timeout = '300ms'");
        await migrator.query("BEGIN");
        await migrator.query(ADD_COLUMN);
        const whileOpen = [
          await answerOf(other.query(READ, [repoId])),
          await answerOf(other.query(STAMP_USE, [repoId])),
        ];

        await migrator.query("COMMIT");

        expect({
          whileOpen,
          onceEnded: [
            await answerOf(other.query(READ, [repoId])),
            await answerOf(other.query(STAMP_USE, [repoId])),
          ],
        }).toEqual({
          whileOpen: [LOCK_TIMEOUT, LOCK_TIMEOUT],
          onceEnded: ["answered", "answered"],
        });
      } finally {
        await migrator.query("ROLLBACK");
        await other.query("RESET lock_timeout");
        await migrator.query(ADD_COLUMN);
        migrator.release();
        other.release();
      }
    });
  });

  describe("0159, the index", () => {
    it("answers reads while it builds the index and holds a token's use stamp, which goes through as soon as its transaction ends", async () => {
      const other = await pool.connect();
      const waiting = await pool.connect();
      const migrator = await pool.connect();

      try {
        await migrator.query(DROP_INDEX);
        await other.query("SET lock_timeout = '300ms'");
        await migrator.query("BEGIN");
        await migrator.query(ADD_INDEX);
        const whileOpen = [
          await answerOf(other.query(READ, [repoId])),
          await answerOf(other.query(STAMP_USE, [repoId])),
        ];
        const stamp = answerOf(waiting.query(STAMP_USE, [repoId]));

        await migrator.query("COMMIT");

        expect({ whileOpen, onceEnded: await stamp }).toEqual({
          whileOpen: ["answered", LOCK_TIMEOUT],
          onceEnded: "answered",
        });
      } finally {
        await migrator.query("ROLLBACK");
        await other.query("RESET lock_timeout");
        await migrator.query(BUILD_INDEX);
        migrator.release();
        waiting.release();
        other.release();
      }
    });

    it("gives up after its 10 second lock timeout instead of queueing requests when the index is missing and another transaction is stamping a token's use", async () => {
      const writer = await pool.connect();
      const migrator = await pool.connect();

      try {
        await migrator.query(DROP_INDEX);
        await seed(writer, repoId, [{ name: "in-use-0159", kind: "ci" }]);
        await writer.query("BEGIN");
        await writer.query(STAMP_USE, [repoId]);
        await migrator.query("BEGIN");

        expect(
          (await outcomeOf(migrator.query(withShortLockTimeout(ADD_INDEX))))
            .message,
        ).toBe(LOCK_TIMEOUT);
      } finally {
        await migrator.query("ROLLBACK");
        await writer.query("ROLLBACK");
        await migrator.query(BUILD_INDEX);
        migrator.release();
        writer.release();
      }
    });

    it("stops over an invalid index left by a cancelled concurrent build and names the DROP INDEX CONCURRENTLY that removes it", async () => {
      const client = await pool.connect();

      try {
        await client.query(DROP_INDEX);
        await seed(client, repoId, [
          { name: "one-active-ci", kind: "ci" },
          { name: "second-active-ci", kind: "ci" },
        ]);
        await client
          .query(
            `CREATE UNIQUE INDEX CONCURRENTLY ${INDEX} ON pipeline.api_tokens (github_repo_id)
              WHERE kind = 'ci' AND revoked_at IS NULL`,
          )
          .catch(() => undefined);
        await client.query("BEGIN");

        expect(await outcomeOf(client.query(ADD_INDEX))).toEqual({
          message: `pipeline.${INDEX} exists but is invalid (a CONCURRENTLY build that is still running or was cancelled)`,
          hint: `If a CREATE INDEX CONCURRENTLY is still running, wait for it to finish; otherwise run DROP INDEX CONCURRENTLY pipeline.${INDEX}; then deploy again.`,
        });
      } finally {
        await client.query("ROLLBACK");
        await client.query(DROP_INDEX);
        await client.query(BUILD_INDEX);
        client.release();
      }
    });
  });

  it("both apply at once over the column and a valid index while another transaction is stamping a token's use, since neither takes a lock on the table", async () => {
    const writer = await pool.connect();
    const migrator = await pool.connect();

    try {
      await seed(writer, repoId, [{ name: "in-use", kind: "ci" }]);
      await writer.query("BEGIN");
      await writer.query(STAMP_USE, [repoId]);
      await migrator.query("SET statement_timeout = '3s'");
      await migrator.query("BEGIN");

      expect([
        await outcomeOf(migrator.query(ADD_COLUMN)),
        await outcomeOf(migrator.query(ADD_INDEX)),
      ]).toEqual([
        { message: "applied", hint: "" },
        { message: "applied", hint: "" },
      ]);
    } finally {
      await migrator.query("ROLLBACK");
      await migrator.query("RESET statement_timeout");
      await writer.query("ROLLBACK");
      migrator.release();
      writer.release();
    }
  });
});
