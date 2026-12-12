import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import {
  coverageWriteLedger,
  withDocEdgeWriteLock,
} from "../work/utopia/test-coverage/coverage-write-ledger.js";
import { owedSweepGeneration } from "../outbound/utopia/pushed-items.js";

describe("a document's edge set write lock", () => {
  let pool: pg.Pool;

  beforeAll(() => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("lets one write of it-lock/Repo's specs/a/spec.md run at a time, the repo's spelling aside, while specs/b/spec.md writes beside them", async () => {
    const steps: string[] = [];
    let releaseFirst: () => void = () => undefined;
    let firstStarted: () => void = () => undefined;
    const firstHolds = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstHoldsTheLock = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const write =
      (name: string, hold?: Promise<void>) =>
      async (beforePush: () => Promise<void>) => {
        await beforePush();
        steps.push(`${name} starts`);

        if (hold) {
          firstStarted();
        }
        await hold;
        steps.push(`${name} ends`);
      };
    const sameDocument = [
      withDocEdgeWriteLock(
        pool,
        "it-lock/Repo",
        "specs/a/spec.md",
        write("a1", firstHolds),
      ),
    ];

    try {
      await firstHoldsTheLock;
      sameDocument.push(
        withDocEdgeWriteLock(
          pool,
          "it-lock/repo",
          "specs/a/spec.md",
          write("a2"),
        ),
      );
      await withDocEdgeWriteLock(
        pool,
        "it-lock/repo",
        "specs/b/spec.md",
        write("b"),
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
    } finally {
      releaseFirst();
      await Promise.all(sameDocument);
    }

    expect(steps).toEqual([
      "a1 starts",
      "b starts",
      "b ends",
      "a1 ends",
      "a2 starts",
      "a2 ends",
    ]);
  });
});

describe("the coverage ledger's sweep booking", () => {
  let pool: pg.Pool;
  const repo = "it-sweep/edges";

  beforeAll(async () => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    await pool.query("DELETE FROM lore.utopia_pushed_items WHERE repo = $1", [
      repo,
    ]);
  });

  afterAll(async () => {
    await pool?.query("DELETE FROM lore.utopia_pushed_items WHERE repo = $1", [
      repo,
    ]);
    await pool?.end();
  });

  it("owes no sweep when a test file's open and landed edge-set rows lose keys, as they name no statement item", async () => {
    const ledger = coverageWriteLedger(repo, pool, async () => undefined);

    await ledger.withTestFileWrite?.("test:src/a.test.ts", async (locked) => {
      await locked.record("/edge-sets-open:test:src/a.test.ts", ["k1", "k2"]);
      await locked.record("/edge-sets:test:src/a.test.ts", ["k1"]);
    });
    await ledger.withTestFileWrite?.("test:src/a.test.ts", async (locked) => {
      await locked.pushedFor("/edge-sets-open:test:src/a.test.ts");
      await locked.pushedFor("/edge-sets:test:src/a.test.ts");
      await locked.record("/edge-sets-open:test:src/a.test.ts", []);
      await locked.record("/edge-sets:test:src/a.test.ts", []);
    });

    expect(await owedSweepGeneration(pool, repo)).toBeNull();
  });
});
