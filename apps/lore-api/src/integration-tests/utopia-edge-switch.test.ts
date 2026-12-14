import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import pg from "pg";
import {
  changeEdgeStates,
  storedEdgeStates,
} from "../outbound/utopia/edge-states.js";
import {
  markSwitchQuiet,
  NO_PROGRESS,
  openSetCount,
  saveSwitchProgress,
  setOwners,
  stampSwitchProgress,
  storedBaseOf,
  switchProgress,
} from "../outbound/utopia/edge-switch-ledger.js";
import {
  bareListedTestFiles,
  listHeldTestFiles,
  testFilesBehind,
  unlistTestFiles,
} from "../outbound/utopia/edge-switch-files.js";
import { recordIndexedCoverage } from "../outbound/utopia/coverage-by-file.js";
import { savePushedItems } from "../outbound/utopia/pushed-items.js";
import { coverageWriteLedger } from "../work/utopia/test-coverage/coverage-write-ledger.js";

const OWNER = "it-switch";
const REPO = `${OWNER}/Repo`;
const OWED = {
  quietAt: null,
  owed: { coverage: true, docs: false },
  unbound: {},
};

describe("a repository's switch-over in the push ledger", () => {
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

  const clear = async () => {
    await pool.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
    await pool.query(
      "DELETE FROM lore.utopia_pushed_items WHERE lower(repo) = lower($1)",
      [REPO],
    );
    await pool.query(
      "DELETE FROM lore.utopia_coverage_by_file WHERE repo = lower($1)",
      [REPO],
    );
    await pool.query(
      "DELETE FROM lore.utopia_kind_sources WHERE lower(repo) LIKE $1",
      [`${OWNER}/%`],
    );
  };

  beforeEach(async () => {
    await clear();
    await pool.query(
      "INSERT INTO lore.repos (owner, name, full_name, settings) VALUES ($1, $2, $3, $4)",
      [OWNER, "Repo", REPO, { utopia: { kb_id: "kb-1" } }],
    );
  });

  afterAll(async () => {
    await clear();
    await pool.end();
  });

  const change = (states: Parameters<typeof changeEdgeStates>[2]) =>
    changeEdgeStates(pool, "IT-SWITCH/repo", states, (db, name) =>
      stampSwitchProgress(db, name, OWED),
    );

  it("reads kb-1 as it-switch/Repo's base once its test-coverage source is of kb-1, whatever case it is asked in, and none for it-switch/Other, whose settings name kb-1 while its source is of kb-9", async () => {
    const source = (repo: string, kb: string) =>
      pool.query(
        "INSERT INTO lore.utopia_kind_sources (repo, kind, kb_id, source_id, source_key) VALUES ($1, 'test-coverage', $2, 'src-1', 'key')",
        [repo, kb],
      );

    for (const [name, settings] of [
      ["Bare", {}],
      ["Other", { utopia: { kb_id: "kb-1" } }],
    ] as const) {
      await pool.query(
        "INSERT INTO lore.repos (owner, name, full_name, settings) VALUES ($1, $2, $3, $4)",
        [OWNER, name, `${OWNER}/${name}`, settings],
      );
    }
    const unregistered = await storedBaseOf(pool, REPO);

    await source(REPO, "kb-1");
    await source(`${OWNER}/Other`, "kb-9");

    expect([
      unregistered,
      await storedBaseOf(pool, "IT-SWITCH/repo"),
      await storedBaseOf(pool, `${OWNER}/Other`),
      await storedBaseOf(pool, `${OWNER}/Bare`),
      await storedBaseOf(pool, `${OWNER}/unknown`),
    ]).toEqual([null, "kb-1", null, null, null]);
  });

  it("reads no base for it-switch/Repo once it-switch/Other has a docs source in kb-1 too, as its facts would go along", async () => {
    const source = (repo: string, kind: string) =>
      pool.query(
        "INSERT INTO lore.utopia_kind_sources (repo, kind, kb_id, source_id, source_key) VALUES ($1, $2, 'kb-1', $3, 'key')",
        [repo, kind, `src-${repo}-${kind}`],
      );

    await source(REPO, "test-coverage");
    await source(REPO, "docs");
    const alone = await storedBaseOf(pool, REPO);

    await source(`${OWNER}/Other`, "docs");

    expect([alone, await storedBaseOf(pool, REPO)]).toEqual(["kb-1", null]);
  });

  it("reads it-switch/Repo's progress as none before its first change", async () => {
    expect(await switchProgress(pool, REPO)).toEqual(NO_PROGRESS);
  });

  it("stamps the progress with the database's time of the change, under the repository's name as Lore holds it, and writes covers at draining with it", async () => {
    const { rows: before } = await pool.query("SELECT clock_timestamp() AS at");

    await change({ covers: "draining" });
    const progress = await switchProgress(pool, "it-switch/repo");
    const { rows: named } = await pool.query(
      "SELECT repo FROM lore.utopia_pushed_items WHERE path = '/edge-switch' AND lower(repo) = lower($1)",
      [REPO],
    );

    expect({
      ...progress,
      changedAt: new Date(progress.changedAt ?? 0) >= before[0].at,
      stamp: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(
        progress.changedAt ?? "",
      ),
      states: await storedEdgeStates(pool, REPO),
      named,
    }).toEqual({
      ...OWED,
      changedAt: true,
      stamp: true,
      states: { covers: "draining" },
      named: [{ repo: REPO }],
    });
  });

  it("writes neither covers at draining nor the progress when the progress cannot be recorded", async () => {
    const failed = await changeEdgeStates(
      pool,
      REPO,
      { covers: "draining" },
      () => Promise.reject(new Error("ledger down")),
    ).catch((error: Error) => error.message);

    expect({
      failed,
      states: await storedEdgeStates(pool, REPO),
      progress: await switchProgress(pool, REPO),
    }).toEqual({ failed: "ledger down", states: {}, progress: NO_PROGRESS });
  });

  it("keeps the time of the change when the progress is saved again without a change", async () => {
    await change({ covers: "draining" });
    const stamped = await switchProgress(pool, REPO);

    await saveSwitchProgress(pool, REPO, {
      ...stamped,
      unbound: {
        covers: [
          { id: "b-1", phrase: "covers", direction: "forward", marks: null },
        ],
      },
    });

    expect(await switchProgress(pool, REPO)).toEqual({
      ...stamped,
      unbound: {
        covers: [
          { id: "b-1", phrase: "covers", direction: "forward", marks: null },
        ],
      },
    });
  });

  it("counts a.test.ts, written under its lock before the change, as behind, and b.test.ts, written after it, as reported", async () => {
    const write = (path: string) =>
      coverageWriteLedger(REPO, pool).withTestFileWrite?.(
        `test:${path}`,
        (ledger) => ledger.record(`test:${path}`, [`test:${path}#1`]),
      );

    await write("a.test.ts");
    await change({ covers: "draining" });
    await write("b.test.ts");
    const { changedAt } = await switchProgress(pool, REPO);

    expect(await testFilesBehind(pool, REPO, changedAt ?? "")).toEqual({
      count: 1,
      sample: ["a.test.ts"],
    });
  });

  it("stamps the time no report part was owed after the time of the change, and keeps what the progress held", async () => {
    await change({ covers: "draining" });
    const changed = await switchProgress(pool, REPO);

    await markSwitchQuiet(pool, "IT-SWITCH/repo");
    const quiet = await switchProgress(pool, REPO);

    expect({
      ...quiet,
      quietAt: (quiet.quietAt ?? "") > (changed.changedAt ?? "z"),
    }).toEqual({
      ...changed,
      quietAt: true,
    });
  });

  it("counts a.test.ts as behind while the write that touched its row after the change has not recorded its coverage, and no longer once it has", async () => {
    const since = "2026-12-02T00:00:00.000000Z";
    const touched = "2026-12-03T00:00:00Z";

    await pool.query(
      "INSERT INTO lore.utopia_pushed_items (repo, path, external_ids, updated_at) VALUES ($1, 'test:a.test.ts', ARRAY['test:a.test.ts#1'], $2)",
      [REPO, touched],
    );
    await pool.query(
      "INSERT INTO lore.utopia_coverage_by_file (repo, test_key, source_path, ranges, recorded_at) VALUES (lower($1), 'test:a.test.ts', '', '[]', '2026-12-01T00:00:00Z')",
      [REPO],
    );
    const invalidated = await testFilesBehind(pool, REPO, since);

    await pool.query(
      "UPDATE lore.utopia_coverage_by_file SET recorded_at = $2 WHERE repo = lower($1)",
      [REPO, touched],
    );
    const recorded = await testFilesBehind(pool, REPO, since);

    expect([invalidated, recorded]).toEqual([
      { count: 1, sample: ["a.test.ts"] },
      { count: 0, sample: [] },
    ]);
  });

  it("counts a test file by the write of its own row, though its set rows were written later, leaves out a deleted one and the documents test:notes.md and test:guide.md, and samples 3 of 5 behind", async () => {
    const old = "2026-12-01T00:00:00Z";
    const rows: [string, string[], string, string | null][] = [
      ["test:d.test.ts", ["test:d.test.ts#1"], old, null],
      ["test:c.test.ts", ["test:c.test.ts#1"], old, null],
      ["test:b.test.ts", ["test:b.test.ts#1"], old, null],
      ["test:a.test.ts", [], old, null],
      ["/edge-sets:test:a.test.ts", ["test:a.test.ts>src/a.ts"], old, null],
      ["test:sets-new.test.ts", [], old, null],
      [
        "/edge-sets-open:test:sets-new.test.ts",
        ["x"],
        "2026-12-03T00:00:00Z",
        null,
      ],
      ["test:deleted.test.ts", [], old, null],
      ["test:notes.md", ["test:notes.md#1"], old, "doc"],
      ["test:guide.md", ["stmt:1"], old, null],
    ];

    for (const [path, ids, at, kind] of rows) {
      await pool.query(
        "INSERT INTO lore.utopia_pushed_items (repo, path, external_ids, updated_at, kind) VALUES ($1, $2, $3, $4, $5)",
        [REPO, path, ids, at, kind],
      );
    }

    expect(
      await testFilesBehind(
        pool,
        "IT-SWITCH/REPO",
        "2026-12-02T00:00:00.000000Z",
      ),
    ).toEqual({
      count: 5,
      sample: ["a.test.ts", "b.test.ts", "c.test.ts"],
    });
  });

  const fileRow = (path: string, ids: string[], at: string) =>
    pool.query(
      `INSERT INTO lore.utopia_pushed_items (repo, path, external_ids, updated_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT ((lower(repo)), path) DO UPDATE SET external_ids = EXCLUDED.external_ids, updated_at = EXCLUDED.updated_at`,
      [REPO, `test:${path}`, ids, at],
    );
  const OLD = "2026-12-01T00:00:00Z";
  const SINCE = "2026-12-02T00:00:00.000000Z";
  const LATER = "2026-12-03T00:00:00Z";

  it("still counts a.test.ts as behind once a drain left the ledger nothing of it, as the change listed it, and no longer once a report wrote its empty row after the change", async () => {
    await fileRow("a.test.ts", ["test:a.test.ts#1"], OLD);
    await listHeldTestFiles(pool, "IT-SWITCH/repo");
    await fileRow("a.test.ts", [], OLD);
    const emptied = await testFilesBehind(pool, REPO, SINCE);

    await fileRow("a.test.ts", [], LATER);

    expect([emptied, await testFilesBehind(pool, REPO, SINCE)]).toEqual([
      { count: 1, sample: ["a.test.ts"] },
      { count: 0, sample: [] },
    ]);
  });

  it("keeps a.test.ts on the list over a second change that finds only b.test.ts held, and counts each file once", async () => {
    await fileRow("a.test.ts", ["test:a.test.ts#1"], OLD);
    await listHeldTestFiles(pool, REPO);
    await fileRow("a.test.ts", [], OLD);
    await fileRow("b.test.ts", ["test:b.test.ts#1"], OLD);
    await listHeldTestFiles(pool, REPO);
    await listHeldTestFiles(pool, REPO);

    expect(await testFilesBehind(pool, REPO, SINCE)).toEqual({
      count: 2,
      sample: ["a.test.ts", "b.test.ts"],
    });
  });

  it("lists the test files a change of the states finds held, in the change's transaction", async () => {
    await fileRow("a.test.ts", ["test:a.test.ts#1"], OLD);
    await changeEdgeStates(pool, REPO, { covers: "draining" }, (db, name) =>
      listHeldTestFiles(db, name),
    );
    const { rows } = await pool.query(
      "SELECT repo, external_ids FROM lore.utopia_pushed_items WHERE path = '/edge-switch-files' AND lower(repo) = lower($1)",
      [REPO],
    );

    expect(rows).toEqual([{ repo: REPO, external_ids: ["test:a.test.ts"] }]);
  });

  it("names gone.test.ts and bare.test.ts, listed and with nothing in the ledger now, as bare, not sets.test.ts, which holds a set, and counts gone.test.ts no more once it is taken off the list", async () => {
    for (const path of ["gone.test.ts", "bare.test.ts", "sets.test.ts"]) {
      await fileRow(path, [`test:${path}#1`], OLD);
    }
    await listHeldTestFiles(pool, REPO);

    for (const path of ["gone.test.ts", "bare.test.ts", "sets.test.ts"]) {
      await fileRow(path, [], OLD);
    }
    await savePushedItems(pool, REPO, "/edge-sets:test:sets.test.ts", ["k1"]);
    const bare = await bareListedTestFiles(pool, "it-switch/repo");

    await unlistTestFiles(pool, "it-switch/repo", ["gone.test.ts"]);

    expect([bare, await testFilesBehind(pool, REPO, SINCE)]).toEqual([
      ["bare.test.ts", "gone.test.ts"],
      { count: 2, sample: ["bare.test.ts", "sets.test.ts"] },
    ]);
  });

  it("counts a.test.ts as reported when it is written without the coverage index after a write that had published its coverage", async () => {
    await fileRow("a.test.ts", ["test:a.test.ts#1"], OLD);
    await pool.query(
      "INSERT INTO lore.utopia_coverage_by_file (repo, test_key, source_path, ranges, recorded_at) VALUES (lower($1), 'test:a.test.ts', '', '[]', $2), (lower($1), 'test:a.test.ts', 'src/a.ts', '[[1,2]]', $2)",
      [REPO, OLD],
    );
    const since = (await pool.query("SELECT clock_timestamp() AS at")).rows[0]
      .at;

    delete process.env.LORE_UTOPIA_COVERAGE_INDEX;
    await recordIndexedCoverage(pool, REPO, "test:a.test.ts", []);
    const { rows: indexed } = await pool.query(
      "SELECT 1 FROM lore.utopia_coverage_by_file WHERE repo = lower($1)",
      [REPO],
    );

    expect([
      await testFilesBehind(pool, REPO, since.toISOString()),
      indexed,
    ]).toEqual([{ count: 0, sample: [] }, []]);
  });

  it("writes neither covers at draining nor what goes with it, and frees the lock, when what goes with the states refuses the change", async () => {
    const refused = await changeEdgeStates(
      pool,
      REPO,
      { covers: "draining" },
      async (db, name) => {
        await stampSwitchProgress(db, name, OWED);

        return "report" as const;
      },
    );
    const left = [
      await storedEdgeStates(pool, REPO),
      await switchProgress(pool, REPO),
    ];
    const after = await change({ covers: "draining" });

    expect([refused, left, after, await storedEdgeStates(pool, REPO)]).toEqual([
      "report",
      [{}, NO_PROGRESS],
      null,
      { covers: "draining" },
    ]);
  });

  it("counts 3 open sets over two files and names the 3 owners of landed or open sets, without the file whose rows are empty", async () => {
    await savePushedItems(pool, REPO, "/edge-sets:test:a.test.ts", ["k1"]);
    await savePushedItems(pool, REPO, "/edge-sets-open:test:a.test.ts", [
      "k2",
      "-k3",
    ]);
    await savePushedItems(pool, REPO, "/edge-sets-open:doc:specs/a:b/spec.md", [
      "doc:specs/a:b/spec.md",
    ]);
    await savePushedItems(pool, REPO, "/edge-sets:test:c.test.ts", ["k4"]);
    await savePushedItems(pool, REPO, "/edge-sets:test:empty.test.ts", []);
    await savePushedItems(pool, "it-switch/other", "/edge-sets-open:test:z", [
      "k9",
    ]);

    expect({
      open: await openSetCount(pool, "it-switch/repo"),
      owners: await setOwners(pool, "it-switch/repo"),
    }).toEqual({
      open: 3,
      owners: ["doc:specs/a:b/spec.md", "test:a.test.ts", "test:c.test.ts"],
    });
    await pool.query(
      "DELETE FROM lore.utopia_pushed_items WHERE repo = 'it-switch/other'",
    );
  });
});
