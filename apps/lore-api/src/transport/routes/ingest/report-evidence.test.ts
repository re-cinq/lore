import { describe, it, expect } from "vitest";
import { assertReportIdentity, saveReportEvidence } from "./report-evidence.js";

const COMMIT = "a".repeat(40);

function envelopeCountingReads() {
  const reads = { tests: 0 };
  const tests = [
    {
      id: "widget-case",
      name: "renders widget",
      file: "src/widget.test.ts",
      startLine: 1,
      runnerId: "widget-case",
      execution: {
        status: "passed",
        location: { line: 1, column: 1 },
        expectedFailure: false,
        fileCaseCount: 1,
      },
    },
  ];
  const report = {
    commit: COMMIT,
    branch: "main",
    results: [{ id: "widget-case", passed: true }],
    get tests() {
      reads.tests += 1;

      return tests;
    },
  };

  return { reads, body: { kind: "test-report", commit: COMMIT, report } };
}

describe("report evidence", () => {
  it("rejects a test report whose tests field is null as a 400", () => {
    expect(() =>
      assertReportIdentity({
        kind: "test-report",
        commit: COMMIT,
        report: { commit: COMMIT, branch: "main", tests: null, results: [] },
      }),
    ).toThrow(
      expect.objectContaining({
        output: expect.objectContaining({ statusCode: 400 }),
      }),
    );
  });

  it("reads the reported tests once for the identity check and the save", async () => {
    const { reads, body } = envelopeCountingReads();
    const pool = { query: async () => ({ rows: [] }) } as never;

    assertReportIdentity(body);
    await saveReportEvidence(pool, "org/repo", body);

    expect(reads.tests).toEqual(1);
  });

  it("saves each test file of a part under the full commit the part ran at, and src/b.test.ts of a part naming the branch main under none", async () => {
    const saved: unknown[][] = [];
    const pool = {
      query: async (_sql: string, params: unknown[]) => {
        saved.push(params);

        return { rows: [] };
      },
    } as never;
    const part = (commit: string, file: string) => ({
      kind: "test-report",
      commit: COMMIT,
      report: {
        commit,
        branch: "main",
        tests: [{ id: `${file}::t`, name: "runs", file }],
        results: [],
      },
    });

    await saveReportEvidence(
      pool,
      "org/repo",
      part("b".repeat(40), "src/a.test.ts"),
    );
    await saveReportEvidence(pool, "org/repo", part("main", "src/b.test.ts"));

    expect(saved.map((params) => params[5])).toEqual([
      JSON.stringify({ "src/a.test.ts": "b".repeat(40) }),
      JSON.stringify({ "src/b.test.ts": null }),
    ]);
  });
});
