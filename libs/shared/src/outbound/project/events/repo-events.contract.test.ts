import { describe, it, expect, afterAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { enforceTrue } from "../../../lib/enforce.js";
import { probeTestDatabase, testDatabase } from "../../../lib/test-database.js";
import { InMemoryRepoEvents, type SeededEvent } from "./repo-events-memory.js";
import { PgRepoEvents } from "./repo-events-pg.js";
import type { RepoEventsPort } from "./repo-events-port.js";

const TEST_DB = testDatabase();

async function pgAvailable(): Promise<{ ok: boolean; why: string }> {
  const probe = new Pool({ ...TEST_DB.config, connectionTimeoutMillis: 1000 });

  try {
    const { rows } = await probe.query<{ present: boolean }>(
      `SELECT to_regclass('pipeline.event_deliveries') IS NOT NULL AS present`,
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
    await probe.end();
  }
}

const pg = await probeTestDatabase(TEST_DB, pgAvailable);
const pools: Pool[] = [];

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
});

describe("the Postgres implementation of RepoEventsPort", () => {
  it("runs the Postgres contract, or explains why it is skipped", () => {
    enforceTrue(
      pg.ok || process.env.LORE_REQUIRE_PG_CONTRACT !== "1",
      Error,
      `Postgres contract required but ${pg.why}`,
    );

    expect(pg.ok || pg.why.length > 0).toBe(true);
  });
});

interface Seeded {
  port: RepoEventsPort;
  ids: string[];
}

type Seeder = (events: SeededEvent[]) => Promise<Seeded>;

function contract(name: string, seed: Seeder): void {
  describe(`RepoEventsPort contract (${name})`, () => {
    let repoA = "";
    let repoC = "";

    beforeEach(() => {
      repoA = `a-${randomUUID().slice(0, 8)}/b`;
      repoC = `c-${randomUUID().slice(0, 8)}/d`;
    });
    const at = (minute: number) =>
      new Date(`2026-12-01T10:${String(minute).padStart(2, "0")}:00Z`);

    it("lists a/b's two events newest first and none of c/d's", async () => {
      const { port } = await seed([
        { repo: repoA, eventName: "github.push", capturedAt: at(1) },
        { repo: repoC, eventName: "github.issue", capturedAt: at(2) },
        { repo: repoA, eventName: "github.pull_request", capturedAt: at(3) },
      ]);

      const events = await port.page(repoA, { limit: 10, offset: 0 });

      expect(events.map((event) => event.eventName)).toEqual([
        "github.pull_request",
        "github.push",
      ]);
    });

    it("answers the second newest event alone, its report in params, for offset 1 and limit 1", async () => {
      const { port } = await seed([
        { repo: repoA, eventName: "first", capturedAt: at(1) },
        {
          repo: repoA,
          eventName: "second",
          capturedAt: at(2),
          payload: { tests: [] },
        },
        { repo: repoA, eventName: "third", capturedAt: at(3) },
      ]);

      const events = await port.page(repoA, { limit: 1, offset: 1 });

      expect(events).toMatchObject([
        {
          eventName: "second",
          params: { payload: { tests: [] } },
          status: "undelivered",
          capturedAt: at(2),
        },
      ]);
    });

    it("lists a/b's event the stations drain finished as done", async () => {
      const { port } = await seed([
        {
          repo: repoA,
          eventName: "github.push",
          capturedAt: at(1),
          status: "done",
        },
      ]);

      expect(await port.page(repoA, { limit: 10, offset: 0 })).toMatchObject([
        { eventName: "github.push", status: "done" },
      ]);
    });

    it("lists two events captured in the same instant, the one recorded later first", async () => {
      const { port } = await seed([
        { repo: repoA, eventName: "recorded first", capturedAt: at(1) },
        { repo: repoA, eventName: "recorded second", capturedAt: at(1) },
      ]);

      const pages = await Promise.all([
        port.page(repoA, { limit: 1, offset: 0 }),
        port.page(repoA, { limit: 1, offset: 1 }),
      ]);

      expect(pages.flat().map((event) => event.eventName)).toEqual([
        "recorded second",
        "recorded first",
      ]);
    });

    it("answers a/b's event payload with the stored report", async () => {
      const { port, ids } = await seed([
        {
          repo: repoA,
          eventName: "ci.tests",
          capturedAt: at(1),
          payload: { tests: [{ id: "t1" }] },
        },
      ]);

      expect(await port.payload(repoA, ids[0])).toEqual({
        tests: [{ id: "t1" }],
      });
    });

    it("answers null for c/d's event asked for through a/b", async () => {
      const { port, ids } = await seed([
        {
          repo: repoC,
          eventName: "ci.tests",
          capturedAt: at(1),
          payload: { tests: [] },
        },
      ]);

      expect(await port.payload(repoA, ids[0])).toBeNull();
    });

    it("answers null for an event of a/b that carries no payload", async () => {
      const { port, ids } = await seed([
        { repo: repoA, eventName: "github.push", capturedAt: at(1) },
      ]);

      expect(await port.payload(repoA, ids[0])).toBeNull();
    });

    it("answers false, the payload stored with a/b's event", async () => {
      const { port, ids } = await seed([
        {
          repo: repoA,
          eventName: "ci.tests",
          capturedAt: at(1),
          payload: false,
        },
      ]);

      expect(await port.payload(repoA, ids[0])).toBe(false);
    });

    it("answers null for event abc, which is no event id", async () => {
      const { port } = await seed([]);

      expect(await port.payload(repoA, "abc")).toBeNull();
    });

    it("answers null for event 0, which was never captured", async () => {
      const { port } = await seed([]);

      expect(await port.payload(repoA, "0")).toBeNull();
    });
  });
}

contract("memory", async (events) => {
  const port = new InMemoryRepoEvents();

  return { port, ids: events.map((event) => port.record(event)) };
});

if (pg.ok) {
  const pool = new Pool(TEST_DB.config);

  pools.push(pool);
  contract("postgres", async (events) => {
    const ids: string[] = [];

    for (const event of events) {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO pipeline.events (event_name, source, repo, params, captured_at)
         VALUES ($1, 'internal', $2, $3::jsonb, $4) RETURNING id::text`,
        [
          event.eventName,
          event.repo,
          JSON.stringify(
            event.payload === undefined ? {} : { payload: event.payload },
          ),
          event.capturedAt,
        ],
      );

      ids.push(rows[0].id);

      if (event.status) {
        await pool.query(
          `INSERT INTO pipeline.event_deliveries (event_id, subscriber, event_name, status)
           VALUES ($1, 'stations', $2, $3)`,
          [rows[0].id, event.eventName, event.status],
        );
      }
    }

    return { port: new PgRepoEvents(pool), ids };
  });
}
