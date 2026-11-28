import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { enforceTrue } from "../../../lib/enforce.js";
import { InMemoryWebhookActivity } from "./webhook-activity-memory.js";
import { PgWebhookActivity } from "./webhook-activity-pg.js";
import type { WebhookActivityPort } from "./webhook-activity-port.js";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";

const TEST_DB = testDatabase();
const PG_CONFIG = TEST_DB.config;
const RUN_ID = randomUUID().slice(0, 8);

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  let probe: Pool | undefined;

  try {
    probe = new Pool({ ...PG_CONFIG, connectionTimeoutMillis: 1000 });

    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('pipeline.events') IS NOT NULL AS present`,
    );

    return rows[0]?.present
      ? { ok: true, why: "" }
      : {
          ok: false,
          why: "pipeline.events is absent — migrations not applied",
        };
  } catch (err) {
    return { ok: false, why: `unreachable: ${(err as Error).message}` };
  } finally {
    await probe?.end();
  }
}

const pg = await probeTestDatabase(TEST_DB, pgAvailable);
const pools: Pool[] = [];

afterAll(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

describe("the Postgres webhook activity contract is actually exercised", () => {
  it("runs the Postgres contract, or explains why it is skipped", () => {
    enforceTrue(
      !(!pg.ok && process.env.LORE_REQUIRE_PG_CONTRACT === "1"),
      Error,
      `Postgres contract required but ${pg.why}`,
    );

    expect(pg.ok || pg.why.length > 0).toBe(true);
  });
});

interface RecordedEvent {
  eventName: string;
  source: string;
  repo: string | null;
  capturedAt: Date;
}

type Seed = (event: RecordedEvent) => Promise<void>;

function contract(
  name: string,
  make: () => { port: WebhookActivityPort; seed: Seed },
) {
  describe(`WebhookActivityPort (${name})`, () => {
    it("answers the newest github event's time for re-cinq/app and ignores its cron tick and another repo's push", async () => {
      const { port, seed } = make();
      const repo = `re-cinq/app-${RUN_ID}`;

      await seed({
        eventName: "github.push",
        source: "github",
        repo,
        capturedAt: new Date("2026-11-27T10:00:00Z"),
      });
      await seed({
        eventName: "cron.digest.tick",
        source: "cron",
        repo,
        capturedAt: new Date("2026-11-27T12:00:00Z"),
      });
      await seed({
        eventName: "github.push",
        source: "github",
        repo: `re-cinq/other-${RUN_ID}`,
        capturedAt: new Date("2026-11-27T13:00:00Z"),
      });

      expect((await port.lastGithubEventAt(repo))?.toISOString()).toEqual(
        "2026-11-27T10:00:00.000Z",
      );
    });
  });
}

contract("in-memory", () => {
  const port = new InMemoryWebhookActivity();

  return { port, seed: async (event) => port.record(event) };
});

if (pg.ok) {
  contract("postgres", () => {
    const pool = new Pool(PG_CONFIG);

    pools.push(pool);

    return {
      port: new PgWebhookActivity(pool),
      seed: async ({ eventName, source, repo, capturedAt }) => {
        await pool.query(
          "INSERT INTO pipeline.events (event_name, source, repo, captured_at) VALUES ($1, $2, $3, $4)",
          [eventName, source, repo, capturedAt],
        );
      },
    };
  });

  afterAll(async () => {
    const pool = new Pool(PG_CONFIG);

    await pool.query("DELETE FROM pipeline.events WHERE repo LIKE $1", [
      `re-cinq/%-${RUN_ID}`,
    ]);
    await pool.end();
  });
}
