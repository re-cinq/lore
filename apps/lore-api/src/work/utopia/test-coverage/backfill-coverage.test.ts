import { describe, it, expect } from "vitest";
import type { MirrorOutcome } from "@re-cinq/lore-shared/utopia/push-items.js";
import {
  anchoringCommitOf,
  backfillCoverage,
  ownFilesAnchoredAt,
  restoreTestFile,
  type CoverageBackfillDeps,
  type ReportedRun,
} from "./backfill-coverage.js";

const TREE = [
  "src/a.ts",
  "src/b.ts",
  "src/held.ts",
  "src/a.test.ts",
  "src/held.test.ts",
];

const RUN: ReportedRun = {
  commit: "report-sha",
  tests: [
    { id: "a1", name: "adds", file: "src/a.test.ts" },
    { id: "a2", name: "subtracts", file: "src/a.test.ts" },
    { id: "h1", name: "holds", file: "src/held.test.ts" },
    { id: "g1", name: "went", file: "src/gone.test.ts" },
  ],
  outcomes: { a1: true, a2: false, h1: true, g1: true },
  anchoredAt: {
    "src/a.test.ts": "report-sha",
    "src/held.test.ts": "report-sha",
    "src/gone.test.ts": "report-sha",
  },
};

const created = (count: number): MirrorOutcome => ({
  items: count,
  created: count,
  updated: 0,
  unchanged: 0,
  failed: [],
});

function fakeDeps(
  overrides: Partial<CoverageBackfillDeps> = {},
  files: Record<string, string> = { "src/a.ts": "a", "src/b.ts": "b" },
) {
  const calls: { code: string[]; tests: unknown[] } = { code: [], tests: [] };
  const deps: CoverageBackfillDeps = {
    files: {
      defaultBranch: async () => "main",
      headSha: async (branch) => `${branch}-head`,
      tree: async () => TREE,
      read: async (path) => files[path] ?? null,
    },
    mirrored: async (key) => key.includes("held"),
    mirrorCode: async (file) => {
      calls.code.push(file.path);

      return created(2);
    },
    mirrorTests: async (run) => {
      calls.tests.push(run);

      return created(run.tests.length);
    },
    latestRun: async () => RUN,
    ...overrides,
  };

  return { deps, calls };
}

describe("backfillCoverage", () => {
  it("mirrors src/a.ts and src/b.ts at main-head and the tests of src/a.test.ts, leaving src/held.ts and src/held.test.ts the ledger holds and src/gone.test.ts the head no longer has", async () => {
    const { deps, calls } = fakeDeps();

    expect({ summary: await backfillCoverage(deps), code: calls.code }).toEqual(
      {
        summary: {
          commit: "main-head",
          report_commit: "report-sha",
          code: { files: 2, skipped: 1, created: 4, updated: 0, unchanged: 0 },
          tests: { files: 1, skipped: 1, created: 2, updated: 0, unchanged: 0 },
          failed: [],
        },
        code: ["src/a.ts", "src/b.ts"],
      },
    );
  });

  it("pushes each test of src/a.test.ts with its outcome and no covered lines", async () => {
    const { deps, calls } = fakeDeps();

    await backfillCoverage(deps);

    expect(calls.tests).toEqual([
      {
        anchoredAt: "report-sha",
        tests: RUN.tests.slice(0, 2),
        results: [
          { id: "a1", passed: true, covered: null },
          { id: "a2", passed: false, covered: null },
        ],
      },
    ]);
  });

  it("keeps the anchor of a test the report ran and drops the anchor of one carried from an earlier report", async () => {
    const { deps, calls } = fakeDeps({
      latestRun: async () => ({
        ...RUN,
        tests: [
          { ...RUN.tests[0], spec: "specs/a.md#1" },
          { ...RUN.tests[1], file: "src/b.test.ts", spec: "specs/a.md#2" },
        ],
        anchoredAt: { "src/a.test.ts": "report-sha" },
      }),
    });

    await backfillCoverage({
      ...deps,
      files: { ...deps.files, tree: async () => [...TREE, "src/b.test.ts"] },
    });

    expect(calls.tests).toEqual([
      expect.objectContaining({
        tests: [{ ...RUN.tests[0], spec: "specs/a.md#1" }],
      }),
      expect.objectContaining({
        tests: [{ ...RUN.tests[1], file: "src/b.test.ts" }],
      }),
    ]);
  });

  it("drops the anchor of a test the report ran when the report names no commit it ran at", async () => {
    const { deps, calls } = fakeDeps({
      latestRun: async () => ({
        ...RUN,
        tests: [{ ...RUN.tests[0], spec: "specs/a.md#1" }],
        anchoredAt: {},
      }),
    });

    await backfillCoverage(deps);

    expect(calls.tests).toEqual([
      {
        anchoredAt: null,
        tests: [RUN.tests[0]],
        results: [{ id: "a1", passed: true, covered: null }],
      },
    ]);
  });

  it("pushes src/a.test.ts with its anchors at a…a and src/b.test.ts with its anchors at b…b, the commits their parts of the report ran at", async () => {
    const [a, b] = ["a".repeat(40), "b".repeat(40)];
    const { deps, calls } = fakeDeps({
      latestRun: async () => ({
        ...RUN,
        tests: [
          { ...RUN.tests[0], spec: "specs/a.md#1" },
          { ...RUN.tests[1], file: "src/b.test.ts", spec: "specs/a.md#2" },
        ],
        anchoredAt: { "src/a.test.ts": a, "src/b.test.ts": b },
      }),
    });

    await backfillCoverage({
      ...deps,
      files: { ...deps.files, tree: async () => [...TREE, "src/b.test.ts"] },
    });

    expect(calls.tests).toEqual([
      expect.objectContaining({ anchoredAt: a, tests: [expect.anything()] }),
      expect.objectContaining({ anchoredAt: b, tests: [expect.anything()] }),
    ]);
  });

  it("names src/b.ts, which the head does not hold, under failed while src/a.ts still lands", async () => {
    const { deps, calls } = fakeDeps({}, { "src/a.ts": "a" });
    const summary = await backfillCoverage(deps);

    expect({ failed: summary.failed, code: calls.code }).toEqual({
      failed: ["src/b.ts: not found at main-head"],
      code: ["src/a.ts"],
    });
  });

  it("answers no tests and a null report commit when CI has sent main no report", async () => {
    const { deps } = fakeDeps({ latestRun: async () => null });
    const summary = await backfillCoverage(deps);

    expect({ report: summary.report_commit, tests: summary.tests }).toEqual({
      report: null,
      tests: { files: 0, skipped: 0, created: 0, updated: 0, unchanged: 0 },
    });
  });
});

describe("anchoringCommitOf", () => {
  it("names report-sha for a report whose tests carry execution evidence, and nothing for one without", () => {
    const executed = {
      ...RUN.tests[0],
      execution: { status: "passed" as const, expectedFailure: false },
    };

    expect([
      anchoringCommitOf("report-sha", [RUN.tests[1], executed]),
      anchoringCommitOf("report-sha", RUN.tests),
    ]).toEqual(["report-sha", null]);
  });
});

describe("ownFilesAnchoredAt", () => {
  it("names src/b.test.ts under b…b, the commit its part ran at, and src/a.test.ts, which the row names no run commit for, under report-sha by its execution evidence", () => {
    const executed = {
      ...RUN.tests[0],
      execution: { status: "passed" as const, expectedFailure: false },
    };
    const partB = { ...RUN.tests[1], file: "src/b.test.ts" };

    expect(
      ownFilesAnchoredAt(
        { commit: "report-sha", ranAt: { "src/b.test.ts": "b".repeat(40) } },
        [executed, partB],
      ),
    ).toEqual({
      "src/a.test.ts": "report-sha",
      "src/b.test.ts": "b".repeat(40),
    });
  });

  it("leaves out src/a.test.ts, whose part named no commit it ran at, though the stored commit has execution evidence", () => {
    const executed = {
      ...RUN.tests[0],
      execution: { status: "passed" as const, expectedFailure: false },
    };

    expect(
      ownFilesAnchoredAt(
        { commit: "report-sha", ranAt: { "src/a.test.ts": null } },
        [executed],
      ),
    ).toEqual({});
  });
});

describe("restoreTestFile", () => {
  it("pushes only the tests of src/a.test.ts from main's latest report, with their outcomes and no covered lines", async () => {
    const { deps, calls } = fakeDeps();
    const branches: string[] = [];

    await restoreTestFile(
      {
        ...deps,
        latestRun: async (branch) => {
          branches.push(branch);

          return RUN;
        },
      },
      "main",
      "src/a.test.ts",
    );

    expect({ branches, tests: calls.tests }).toEqual({
      branches: ["main"],
      tests: [
        {
          anchoredAt: "report-sha",
          tests: RUN.tests.slice(0, 2),
          results: [
            { id: "a1", passed: true, covered: null },
            { id: "a2", passed: false, covered: null },
          ],
        },
      ],
    });
  });

  it("throws when a test of src/a.test.ts fails to land, and pushes nothing when no report of main ran the file", async () => {
    const { deps, calls } = fakeDeps({
      mirrorTests: async () => ({
        ...created(1),
        failed: ["test:src/a.test.ts#adds: Utopia answered 503"],
      }),
    });

    await expect(
      restoreTestFile(deps, "main", "src/a.test.ts"),
    ).rejects.toThrow("Utopia answered 503");
    await restoreTestFile(deps, "main", "src/never.test.ts");
    expect(calls.tests).toEqual([]);
  });
});
