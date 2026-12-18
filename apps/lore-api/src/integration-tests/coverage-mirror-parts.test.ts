import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";
import {
  claimOwedPart,
  oweReportPart,
  owedByRepo,
  owesParts,
  partDone,
  partOwedAgain,
  renewLease,
} from "../outbound/utopia/coverage-mirror-parts.js";

const migration = (name: string) =>
  readFileSync(
    new URL(
      `../../../../deploy/chart/charts/ui-helm/migrations/${name}`,
      import.meta.url,
    ),
    "utf-8",
  );

const C = "c".repeat(40);
const D = "d".repeat(40);
const part = (seq: number, total = 2, commit = C) => ({
  commit,
  seq,
  total,
  report: { tests: [], results: [] },
});

describe("pipeline.coverage_mirror_parts", () => {
  let pool: pg.Pool;

  beforeAll(async () => {
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    await pool.query(migration("0158_coverage_mirror_parts.sql"));
    await pool.query(migration("0158_coverage_mirror_parts.sql"));
    await pool.query(migration("0160_coverage_mirror_parts_upload.sql"));
    await pool.query(migration("0160_coverage_mirror_parts_upload.sql"));
    await pool.query(
      migration("0164_coverage_mirror_parts_drop_commit_idx.sql"),
    );
    await pool.query(
      migration("0164_coverage_mirror_parts_drop_commit_idx.sql"),
    );
    await pool.query(migration("0059_ingest_state.sql"));
  });

  beforeEach(async () => {
    await forgetOwed(pool);
  });

  afterAll(async () => {
    if (pool) {
      await forgetOwed(pool);
    }
    await pool?.end();
  });

  const inProgress = (upload: string, commit = C) =>
    pool.query(
      `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha)
        VALUES ('it-owed/lore', 'utopia-coverage-pending', $1)`,
      [`${commit}~${upload}`],
    );

  it("hands out run-a's part 2 of it-owed/lore before run-b's part 1 of the same commit, which CI sent first, while the ledger records run-a in progress", async () => {
    await oweReportPart(pool, "it-owed/lore", { ...part(1), upload: "run-b" });
    await oweReportPart(pool, "it-owed/lore", { ...part(2), upload: "run-a" });
    await inProgress("run-a");

    const head = await claimOwedPart(pool, "pod-a", 180);

    expect({ upload: head?.delta.upload, seq: head?.delta.seq }).toEqual({
      upload: "run-a",
      seq: 2,
    });
  });

  it("hands out run-b's part 1 of it-owed/lore first, as CI sent it first, while the ledger records no upload in progress", async () => {
    await oweReportPart(pool, "it-owed/lore", { ...part(1), upload: "run-b" });
    await oweReportPart(pool, "it-owed/lore", { ...part(2), upload: "run-a" });

    const head = await claimOwedPart(pool, "pod-a", 180);

    expect({ upload: head?.delta.upload, seq: head?.delta.seq }).toEqual({
      upload: "run-b",
      seq: 1,
    });
  });

  it("hands out run-a's part 1, sent again, before its part 3 while the ledger records run-a in progress and run-b's part 1 is owed", async () => {
    await oweReportPart(pool, "it-owed/lore", {
      ...part(1, 2),
      upload: "run-b",
    });
    await oweReportPart(pool, "it-owed/lore", {
      ...part(3, 3),
      upload: "run-a",
    });
    await oweReportPart(pool, "it-owed/lore", {
      ...part(1, 3),
      upload: "run-a",
    });
    await inProgress("run-a");

    const head = await claimOwedPart(pool, "pod-a", 180);

    expect({ upload: head?.delta.upload, seq: head?.delta.seq }).toEqual({
      upload: "run-a",
      seq: 1,
    });
  });

  it("hands out it-owed/lore's part 2 of commit ccc… before part 1 of ddd…, which CI sent first, while the ledger records ccc…'s report by its commit alone", async () => {
    await oweReportPart(pool, "it-owed/lore", {
      ...part(1, 2, D),
      upload: "run-b",
    });
    await oweReportPart(pool, "it-owed/lore", part(2));
    await pool.query(
      `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha)
        VALUES ('it-owed/lore', 'utopia-coverage-pending', $1)`,
      [C],
    );

    const head = await claimOwedPart(pool, "pod-a", 180);

    expect({ commit: head?.delta.commit, seq: head?.delta.seq }).toEqual({
      commit: C,
      seq: 2,
    });
  });

  it("hands out run-a's part 2 of commit ccc…, which CI sent first, before run-b's part 1, while ccc…'s report is in progress by its commit alone", async () => {
    await oweReportPart(pool, "it-owed/lore", { ...part(2), upload: "run-a" });
    await oweReportPart(pool, "it-owed/lore", { ...part(1), upload: "run-b" });
    await pool.query(
      `INSERT INTO pipeline.ingest_state (repo, kind, commit_sha)
        VALUES ('it-owed/lore', 'utopia-coverage-pending', $1)`,
      [C],
    );

    const head = await claimOwedPart(pool, "pod-a", 180);

    expect({ upload: head?.delta.upload, seq: head?.delta.seq }).toEqual({
      upload: "run-a",
      seq: 2,
    });
  });

  it("hands out it-owed/lore's part 1 before its part 2, and part 2 only once part 1 is done", async () => {
    await oweReportPart(pool, "it-owed/lore", part(1));
    await oweReportPart(pool, "it-owed/lore", part(2));

    const first = await claimOwedPart(pool, "pod-a", 180);
    const whileFirstLeased = await claimOwedPart(pool, "pod-b", 180);

    await partDone(pool, first!);
    const second = await claimOwedPart(pool, "pod-b", 180);

    expect({
      first: first?.delta.seq,
      whileFirstLeased,
      second: second?.delta.seq,
    }).toEqual({ first: 1, whileFirstLeased: null, second: 2 });
  });

  it("keeps part 2 of it-owed/lore once when CI sends it twice while it is owed", async () => {
    await oweReportPart(pool, "it-owed/lore", part(2));
    await oweReportPart(pool, "it-owed/Lore", part(2));

    expect(await owedByRepo(pool)).toEqual([
      { repo: "it-owed/lore", parts: 1, oldestSeconds: expect.any(Number) },
    ]);
  });

  it("keeps run-b's part 2 of it-owed/lore beside run-a's part 2 of the same commit", async () => {
    await oweReportPart(pool, "it-owed/lore", { ...part(2), upload: "run-a" });
    await oweReportPart(pool, "it-owed/lore", { ...part(2), upload: "run-b" });

    expect(await owedByRepo(pool)).toEqual([
      { repo: "it-owed/lore", parts: 2, oldestSeconds: expect.any(Number) },
    ]);
  });

  it("hands pod-b nothing of it-owed/lore while pod-a holds run-a's part 2, though run-b's part 1 of the same commit is owed and no report is recorded in progress", async () => {
    await oweReportPart(pool, "it-owed/lore", { ...part(2), upload: "run-a" });
    const held = await claimOwedPart(pool, "pod-a", 180);

    await oweReportPart(pool, "it-owed/lore", { ...part(1), upload: "run-b" });

    expect({
      held: held?.delta.upload,
      next: await claimOwedPart(pool, "pod-b", 180),
    }).toEqual({ held: "run-a", next: null });
  });

  it("hands out commit ddd…'s report, sent again as run-d2 after a 409, after ccc…'s whole report, though part 1 of its first upload run-d1 came before it", async () => {
    await oweReportPart(pool, "it-owed/lore", {
      ...part(1, 2, D),
      upload: "run-d1",
    });

    for (const seq of [1, 2]) {
      await oweReportPart(pool, "it-owed/lore", {
        ...part(seq),
        upload: "run-c",
      });
    }

    for (const seq of [1, 2]) {
      await oweReportPart(pool, "it-owed/lore", {
        ...part(seq, 2, D),
        upload: "run-d2",
      });
    }

    expect(await uploadAndPartHandedOutInOrder(pool)).toEqual([
      "run-d1 1/2",
      "run-c 1/2",
      "run-c 2/2",
      "run-d2 1/2",
      "run-d2 2/2",
    ]);
  });

  it("keeps part 2 of it-owed/lore once when upload run-a sends it twice while it is owed", async () => {
    await oweReportPart(pool, "it-owed/lore", { ...part(2), upload: "run-a" });
    await oweReportPart(pool, "it-owed/lore", { ...part(2), upload: "run-a" });

    expect(await owedByRepo(pool)).toEqual([
      { repo: "it-owed/lore", parts: 1, oldestSeconds: expect.any(Number) },
    ]);
  });

  it("keeps upload run-a with it-owed/lore's part 2, and '' for a part whose runner sent no upload", async () => {
    await oweReportPart(pool, "it-owed/lore", { ...part(2), upload: "run-a" });
    await oweReportPart(pool, "it-owed/docs", part(2));

    const { rows } = await pool.query(
      `SELECT repo, upload_id FROM pipeline.coverage_mirror_parts
        WHERE repo LIKE 'it-owed/%' ORDER BY repo`,
    );

    expect(rows).toEqual([
      { repo: "it-owed/docs", upload_id: "" },
      { repo: "it-owed/lore", upload_id: "run-a" },
    ]);
  });

  it("keeps the report, its deleted files and its arrival time of a part through the table", async () => {
    await oweReportPart(pool, "it-owed/lore", {
      ...part(1, 1),
      deleted: ["src/gone.test.ts"],
    });

    const claimed = await claimOwedPart(pool, "pod-a", 180);

    expect({
      delta: claimed?.delta,
      attempts: claimed?.attempts,
      arrived: typeof claimed?.arrivedAt,
    }).toEqual({
      delta: { ...part(1, 1), deleted: ["src/gone.test.ts"] },
      attempts: 1,
      arrived: "number",
    });
  });

  it("hands out it-owed/docs's part, and nothing of it-owed/lore, while it-owed/lore's part 1 waits to be sent again", async () => {
    await oweReportPart(pool, "it-owed/lore", part(1));
    await oweReportPart(pool, "it-owed/lore", part(2));
    await oweReportPart(pool, "it-owed/docs", part(1, 1, D));
    const first = await claimOwedPart(pool, "pod-a", 180);

    await partOwedAgain(pool, first!, { waitSeconds: 30, error: "x" });
    const next = await claimOwedPart(pool, "pod-a", 180);
    const after = await claimOwedPart(pool, "pod-a", 180);

    expect({ first: first?.repo, next: next?.repo, after }).toEqual({
      first: "it-owed/lore",
      next: "it-owed/docs",
      after: null,
    });
  });

  it("hands it-owed/lore's part 1 to pod b once pod a's lease ran out, counting a second attempt, and lets pod a delete nothing after", async () => {
    await oweReportPart(pool, "it-owed/lore", part(1, 1));
    const byA = await claimOwedPart(pool, "pod-a", 0);

    await new Promise((resolve) => setTimeout(resolve, 20));
    const byB = await claimOwedPart(pool, "pod-b", 180);

    await partDone(pool, byA!);

    expect({
      attempts: byB?.attempts,
      stillOwed: await owesParts(pool, "it-owed/lore"),
    }).toEqual({ attempts: 2, stillOwed: true });
  });

  it("renews pod a's lease of it-owed/lore's part 1 while it holds it, and renews nothing once the lease ran out, nor after pod b took the part", async () => {
    await oweReportPart(pool, "it-owed/lore", part(1, 1));
    const byA = await claimOwedPart(pool, "pod-a", 180);
    const heldByA = await renewLease(pool, byA!, 0);

    await new Promise((resolve) => setTimeout(resolve, 20));
    const ranOut = await renewLease(pool, byA!, 180);

    await claimOwedPart(pool, "pod-b", 180);

    expect({
      heldByA,
      ranOut,
      afterTakeover: await renewLease(pool, byA!, 180),
    }).toEqual({ heldByA: true, ranOut: false, afterTakeover: false });
  });

  it("hands out it-owed/lore's parts 1, 2 and 3 in order when CI sends the report again after part 1 was mirrored and parts 2 and 3 were still owed", async () => {
    for (const seq of [1, 2, 3]) {
      await oweReportPart(pool, "it-owed/lore", part(seq, 3));
    }
    await partDone(pool, (await claimOwedPart(pool, "pod-a", 180))!);

    for (const seq of [1, 2, 3]) {
      await oweReportPart(pool, "it-owed/lore", part(seq, 3));
    }
    const order: (number | undefined)[] = [];

    for (let claimed = await claimOwedPart(pool, "pod-a", 180); claimed;) {
      order.push(claimed.delta.seq);
      await partDone(pool, claimed);
      claimed = await claimOwedPart(pool, "pod-a", 180);
    }

    expect(order).toEqual([1, 2, 3]);
  });

  it("hands out it-owed/lore's part 1, waiting to be sent again, before its part 2 when CI sends part 1 again", async () => {
    await oweReportPart(pool, "it-owed/lore", part(1));
    await oweReportPart(pool, "it-owed/lore", part(2));
    const first = await claimOwedPart(pool, "pod-a", 180);

    await partOwedAgain(pool, first!, { waitSeconds: 0, error: "x" });
    await oweReportPart(pool, "it-owed/lore", part(1));
    const next = await claimOwedPart(pool, "pod-a", 180);

    expect(next?.delta.seq).toBe(1);
  });

  it("hands out nothing of it-owed/lore while pod a sends its part 2, though CI sent part 1 again", async () => {
    await oweReportPart(pool, "it-owed/lore", part(1));
    await oweReportPart(pool, "it-owed/lore", part(2));
    await partDone(pool, (await claimOwedPart(pool, "pod-a", 180))!);
    await claimOwedPart(pool, "pod-a", 180);

    await oweReportPart(pool, "it-owed/lore", part(1));

    expect(await claimOwedPart(pool, "pod-b", 180)).toBeNull();
  });

  it("lets pod a delete it-owed/lore's part 1, which CI sent again while pod a held it, and keeps it once", async () => {
    await oweReportPart(pool, "it-owed/lore", part(1));
    const held = await claimOwedPart(pool, "pod-a", 180);

    await oweReportPart(pool, "it-owed/lore", part(1));
    await partDone(pool, held!);

    expect(await owesParts(pool, "it-owed/lore")).toBe(false);
  });

  it("tells it-owed/lore's oldest owed part as 90 seconds old when CI sent it 90 seconds ago", async () => {
    await oweReportPart(pool, "it-owed/lore", part(1));
    await pool.query(
      "UPDATE pipeline.coverage_mirror_parts SET arrived_at = now() - interval '90 seconds' WHERE repo = 'it-owed/lore'",
    );

    const [owed] = await owedByRepo(pool);

    expect(Math.floor(owed.oldestSeconds)).toBe(90);
  });
});

async function uploadAndPartHandedOutInOrder(pool: pg.Pool): Promise<string[]> {
  const order: string[] = [];
  let claimed = await claimOwedPart(pool, "pod-a", 180);

  while (claimed) {
    const { upload, seq, total } = claimed.delta;

    order.push(`${upload} ${seq}/${total}`);
    await partDone(pool, claimed);
    claimed = await claimOwedPart(pool, "pod-a", 180);
  }

  return order;
}

async function forgetOwed(pool: pg.Pool): Promise<void> {
  await pool.query(
    "DELETE FROM pipeline.coverage_mirror_parts WHERE repo LIKE 'it-owed/%'",
  );
  await pool.query(
    "DELETE FROM pipeline.ingest_state WHERE repo LIKE 'it-owed/%'",
  );
}
