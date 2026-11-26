import { describe, it, expect } from "vitest";
import {
  parseRanges,
  computeImpact,
  buildImpactAnnotations,
  buildImpactComment,
  IMPACT_COMMENT_MARKER,
  type ChangedDoc,
  type ChangedRange,
  type ImpactReport,
  type ImpactStatement,
} from "./trace-impact.js";
import {
  fakeTracePort,
  type FakeTraceStore,
} from "../../outbound/project/trace/test-helpers/fake-trace-port.js";
import { statementProse } from "./impact-render.js";

describe("parseRanges", () => {
  it("parses comma-separated start-end intervals into number pairs", () => {
    expect(parseRanges("5-10,20-25")).toEqual([
      [5, 10],
      [20, 25],
    ]);
  });

  it("returns empty array for an empty facet (round-trips serializeRanges([]))", () => {
    expect(parseRanges("")).toEqual([]);
  });

  it("drops malformed parts that are not two finite numbers", () => {
    expect(parseRanges("5-10,garbage,30-")).toEqual([[5, 10]]);
  });
});

describe("computeImpact", () => {
  it("returns status unavailable when no trace port is given", async () => {
    expect(await computeImpact(null, "any/repo", [])).toMatchObject({
      status: "unavailable",
      statements: [],
      orphaned: [],
    });
  });
});

describe("buildImpactAnnotations", () => {
  it("emits a warning annotation on the changed range for a coupled statement", () => {
    const annotations = buildImpactAnnotations(
      {
        status: "ok",
        testSelectors: [],
        orphaned: [],
        statements: [
          {
            specPath: "specs/widget/spec.md",
            specTitle: "Widget Spec",
            section: "FR-1: Rendering",
            statementText: "The widget MUST render on mount.",
            statementAnchor: "specs/widget/spec.md",
            tests: [{ file: "test/widget.test.ts", name: "renders", line: 12 }],
            changedFile: "src/widget.ts",
            evidence: "coverage",
          },
        ],
      },
      [{ path: "src/widget.ts", ranges: [[5, 8]] }],
    );

    expect(annotations).toEqual([
      {
        path: "src/widget.ts",
        start_line: 5,
        end_line: 8,
        annotation_level: "warning",
        title: "Lore: coupled spec statement",
        message:
          'specs/widget/spec.md › FR-1: Rendering\n"The widget MUST render on mount."',
      },
    ]);
  });

  it("names only the spec path and the statement without its validated-by links when the statement has no section", () => {
    const annotations = buildImpactAnnotations(
      {
        status: "ok",
        testSelectors: [],
        orphaned: [],
        statements: [
          {
            specPath: "specs/widget/spec.md",
            specTitle: "Widget Spec",
            statementText:
              "Accepts a|b on mount. ([validated by `renders`](test/widget.test.ts#L12), [`mounts`](test/widget.test.ts#L30))",
            statementAnchor: "specs/widget/spec.md",
            tests: [{ file: "test/widget.test.ts", name: "renders", line: 12 }],
            changedFile: "src/widget.ts",
            evidence: "coverage",
          },
        ],
      },
      [{ path: "src/widget.ts", ranges: [[5, 8]] }],
    );

    expect(annotations[0].message).toEqual(
      'specs/widget/spec.md\n"Accepts a|b on mount."',
    );
  });

  it("emits a notice annotation on the deleted range for an orphaned statement", () => {
    const annotations = buildImpactAnnotations(
      {
        status: "ok",
        testSelectors: [],
        statements: [],
        orphaned: [
          {
            specPath: "specs/legacy/spec.md",
            specTitle: "Legacy Spec",
            statementText: "Coverage reports MUST attribute ranges per test.",
            statementAnchor: "specs/legacy/spec.md",
            wasCoveredBy: "src/legacy.ts:10-20",
          },
        ],
      },
      [{ path: "src/legacy.ts", ranges: [], deleted: [[10, 20]] }],
    );

    expect(annotations).toEqual([
      {
        path: "src/legacy.ts",
        start_line: 10,
        end_line: 20,
        annotation_level: "notice",
        title: "Lore: only coverage removed",
        message:
          'Removes the only coverage for:\nspecs/legacy/spec.md\n"Coverage reports MUST attribute ranges per test."',
      },
    ]);
  });

  it("drops a statement and an orphan whose spec and text did not resolve (orphan graph node, #1077-style blank annotation)", () => {
    const annotations = buildImpactAnnotations(
      {
        status: "ok",
        testSelectors: [],
        statements: [
          {
            specPath: "",
            specTitle: "",
            statementText: "",
            statementAnchor: "",
            tests: [],
            changedFile: "src/widget.ts",
            evidence: "coverage",
          },
        ],
        orphaned: [
          {
            specPath: "",
            specTitle: "",
            statementText: "",
            statementAnchor: "",
            wasCoveredBy: "src/legacy.ts:10-20",
          },
        ],
      },
      [{ path: "src/widget.ts", ranges: [[5, 8]] }],
    );

    expect(annotations).toEqual([]);
  });

  it("renders indirect statements as notice-level rather than warning so they appear in a quieter PR section", () => {
    const annotations = buildImpactAnnotations(
      {
        status: "ok",
        testSelectors: [],
        orphaned: [],
        statements: [
          {
            specPath: "specs/x/spec.md",
            specTitle: "X",
            statementText: "callee is called by this caller",
            statementAnchor: "specs/x/spec.md",
            tests: [],
            changedFile: "src/callee.ts",
            evidence: "coverage",
            indirect: true,
          } as unknown as ImpactStatement,
        ],
      },
      [{ path: "src/callee.ts", ranges: [[1, 5]] }],
    );

    expect(annotations).toHaveLength(1);
    expect(annotations[0].annotation_level).toBe("notice");
  });
});

describe("buildImpactComment", () => {
  const marker = IMPACT_COMMENT_MARKER;

  it("renders the neutral skip comment when the graph is unavailable", () => {
    const comment = buildImpactComment({
      status: "unavailable",
      statements: [],
      orphaned: [],
      testSelectors: [],
    });

    expect(comment).toContain("Graph not available");
    expect(comment).toContain(marker);
  });

  it("renders coupled statements and orphan warnings with the sticky marker", () => {
    const comment = buildImpactComment({
      status: "ok",
      testSelectors: ["test/widget.test.ts"],
      statements: [
        {
          specPath: "specs/widget/spec.md",
          specTitle: "Widget Spec",
          statementText: "The widget MUST render on mount.",
          statementAnchor: "specs/widget/spec.md",
          tests: [{ file: "test/widget.test.ts", name: "renders", line: 12 }],
          changedFile: "src/widget.ts",
          evidence: "coverage",
        },
      ],
      orphaned: [
        {
          specPath: "specs/legacy/spec.md",
          specTitle: "Legacy Spec",
          statementText: "Coverage reports MUST attribute ranges per test.",
          statementAnchor: "specs/legacy/spec.md",
          wasCoveredBy: "src/legacy.ts:10-20",
        },
      ],
    });

    expect(comment).toContain("Widget Spec");
    expect(comment).toContain("The widget MUST render on mount.");
    expect(comment).toContain("Legacy Spec");
    expect(comment).toContain("lost its only coverage");
    expect(comment).toContain(marker);
  });

  it("states no impact when ok with no statements or orphans", () => {
    const comment = buildImpactComment({
      status: "ok",
      statements: [],
      orphaned: [],
      testSelectors: [],
    });

    expect(comment).toContain("No spec impact");
    expect(comment).toContain(marker);
  });
});

const REPO = "acme/widget";
const BASELINE = { commit: "base1", at: "2026-01-01T00:00:00.000Z" };
const WIDGET_SPEC = "specs/widget/spec.md";
const LOGIN_SPEC = "specs/login/spec.md";
const RENDERS =
  "The widget MUST render on mount. (implemented by [`widget.ts`](src/widget.ts#L1))";
const RENDERS_UNANCHORED =
  "The widget MUST render on mount. (implemented by [`widget.ts`](src/widget.ts))";
const REAUTH =
  "Users MUST re-auth after password change. ([validated by re-auth flow](test/login.test.ts#L42))";
const FAST =
  "The widget MUST render within 100ms. ([validated by renders fast](test/widget.test.ts#L12))";

const STORE: FakeTraceStore = {
  statements: [
    { specPath: WIDGET_SPEC, specTitle: "Widget Spec", text: RENDERS },
    {
      specPath: LOGIN_SPEC,
      specTitle: "Login Spec",
      text: REAUTH,
      testFiles: ["test/login.test.ts"],
    },
  ],
  coverage: [
    { file: "src/auth.ts", testFile: "test/login.test.ts", ranges: [[20, 40]] },
  ],
  sources: {
    [WIDGET_SPEC]: `# Widget Spec\n\n## FR\n\n${FAST}\n`,
  },
};

const EDITED_SPEC: ChangedDoc = {
  path: WIDGET_SPEC,
  content: "# Widget Spec\n\n## FR\n\nThe widget MUST render within 50ms.\n",
};

interface GraphWalkCase {
  name: string;
  store: FakeTraceStore;
  files: ChangedRange[];
  docs?: ChangedDoc[];
  named: string[];
}

const GRAPH_WALK_CASES: GraphWalkCase[] = [
  {
    name: "a statement whose implementation link names the changed file",
    store: STORE,
    files: [{ path: "src/widget.ts", ranges: [[5, 8]], aligned: true }],
    named: ["The widget MUST render on mount."],
  },
  {
    name: "a statement whose implementation link names no line of the changed file",
    store: {
      statements: [
        {
          specPath: WIDGET_SPEC,
          specTitle: "Widget Spec",
          text: RENDERS_UNANCHORED,
        },
      ],
    },
    files: [{ path: "src/widget.ts", ranges: [[900, 910]], aligned: true }],
    named: ["The widget MUST render on mount."],
  },
  {
    name: "a statement validated by a test whose run covered a changed line",
    store: STORE,
    files: [{ path: "src/auth.ts", ranges: [[30, 35]], aligned: true }],
    named: ["Users MUST re-auth after password change."],
  },
  {
    name: "a statement validated by a changed test file",
    store: STORE,
    files: [{ path: "test/login.test.ts", ranges: [[42, 44]], aligned: true }],
    named: ["Users MUST re-auth after password change."],
  },
  {
    name: "a statement whose text the diff edited",
    store: STORE,
    files: [{ path: WIDGET_SPEC, ranges: [[5, 5]], aligned: true }],
    docs: [EDITED_SPEC],
    named: ["The widget MUST render within 100ms."],
  },
  {
    name: "no statement for a file nothing links",
    store: STORE,
    files: [{ path: "src/other.ts", ranges: [[1, 5]], aligned: true }],
    named: [],
  },
];

const impactOf = (
  store: FakeTraceStore,
  files: ChangedRange[],
  docs?: ChangedDoc[],
): Promise<ImpactReport> =>
  computeImpact(fakeTracePort(store), REPO, files, {
    protocol: 2,
    baseline: BASELINE,
    docs,
  });

describe("computeImpact through the trace port names what the graph walk named", () => {
  it.each(GRAPH_WALK_CASES)(
    "names $name in its comment",
    async ({ store, files, docs, named }) => {
      const report = await impactOf(store, files, docs);
      const comment = buildImpactComment(report);

      expect(
        report.statements.map((s) => statementProse(s.statementText)),
      ).toEqual(named);
      expect(named.filter((text) => !comment.includes(text))).toEqual([]);
    },
  );

  it("couples a statement through its implementation link at the weakest evidence tier", async () => {
    const report = await impactOf(STORE, [
      { path: "src/widget.ts", ranges: [[900, 910]], aligned: true },
    ]);

    expect(report.statements).toMatchObject([
      {
        specPath: WIDGET_SPEC,
        specTitle: "Widget Spec",
        changedFile: "src/widget.ts",
        evidence: "file-link",
      },
    ]);
  });

  it("surfaces a statement whose covering test ran a changed line, with the test selector", async () => {
    const report = await impactOf(STORE, [
      { path: "src/auth.ts", ranges: [[30, 35]], aligned: true },
    ]);

    expect(report.statements).toMatchObject([
      {
        specPath: LOGIN_SPEC,
        evidence: "coverage",
        tests: [{ file: "test/login.test.ts", line: 42 }],
      },
    ]);
    expect(report.testSelectors).toEqual(["test/login.test.ts"]);
  });

  it("reads no coverage for a file whose lines do not line up with the baseline, and says it skipped it", async () => {
    const port = fakeTracePort(STORE);
    const report = await computeImpact(
      port,
      REPO,
      [{ path: "src/auth.ts", ranges: [[30, 35]], aligned: false }],
      { protocol: 2, baseline: BASELINE },
    );

    expect(report.statements).toEqual([]);
    expect(report.skipped).toEqual([
      { path: "src/auth.ts", reason: "unaligned" },
    ]);
    expect(port.asked).toEqual(["graphContext"]);
  });

  it("skips the line-precise reads when no test report was ever ingested", async () => {
    const report = await computeImpact(
      fakeTracePort(STORE),
      REPO,
      [{ path: "src/auth.ts", ranges: [[30, 35]], aligned: true }],
      { protocol: 2 },
    );

    expect(report).toMatchObject({
      statements: [],
      skipped: [{ path: "src/auth.ts", reason: "no-baseline" }],
    });
  });

  it("reads no coverage when the client aligned its files against another baseline, keeps the link findings and says the baseline moved", async () => {
    const port = fakeTracePort(STORE);
    const report = await computeImpact(
      port,
      REPO,
      [
        { path: "src/auth.ts", ranges: [[30, 35]], aligned: true },
        { path: "src/widget.ts", ranges: [[1, 2]], aligned: true },
      ],
      { protocol: 2, baseline: BASELINE, clientBaseline: "base0" },
    );

    expect({
      evidence: report.statements.map((s) => s.evidence),
      skipped: report.skipped?.map((s) => s.reason),
      asked: port.asked,
    }).toEqual({
      evidence: ["file-link"],
      skipped: ["baseline-moved", "baseline-moved"],
      asked: ["graphContext"],
    });
  });

  it("reads coverage when the client aligned its files against the store's baseline", async () => {
    const report = await computeImpact(
      fakeTracePort(STORE),
      REPO,
      [{ path: "src/auth.ts", ranges: [[30, 35]], aligned: true }],
      { protocol: 2, baseline: BASELINE, clientBaseline: "base1" },
    );

    expect(report.statements.map((s) => s.evidence)).toEqual(["coverage"]);
  });

  it("reports both statements a covering test file validates as file-wide coverage, since the store cannot say whose test ran the changed line", async () => {
    const report = await impactOf(
      {
        statements: [
          {
            specPath: LOGIN_SPEC,
            specTitle: "Login Spec",
            text: REAUTH,
            testFiles: ["test/login.test.ts"],
          },
          {
            specPath: LOGIN_SPEC,
            specTitle: "Login Spec",
            text: "Users MUST log out everywhere after password change.",
            testFiles: ["test/login.test.ts"],
          },
        ],
        coverage: STORE.coverage,
      },
      [{ path: "src/auth.ts", ranges: [[30, 35]], aligned: true }],
    );

    expect(report.statements.map((s) => s.evidence)).toEqual([
      "file-coverage",
      "file-coverage",
    ]);
  });

  it("reads no coverage for an aligned file whose code the store mirrored after its baseline, keeps the link findings and says why", async () => {
    const port = fakeTracePort(STORE);
    const report = await computeImpact(
      port,
      REPO,
      [{ path: "src/widget.ts", ranges: [[1, 2]], aligned: true }],
      {
        protocol: 2,
        baseline: { ...BASELINE, movedFiles: ["src/widget.ts"] },
      },
    );

    expect({
      evidence: report.statements.map((s) => s.evidence),
      skipped: report.skipped,
      asked: port.asked,
    }).toEqual({
      evidence: ["file-link"],
      skipped: [{ path: "src/widget.ts", reason: "code-moved" }],
      asked: ["graphContext"],
    });
  });

  it("counts a skipped ADR the client also sent as a doc once, so an uncovered aligned source file still reads as 1 had none", async () => {
    const report = await computeImpact(
      fakeTracePort(STORE),
      REPO,
      [
        { path: "adrs/ADR-1.md", ranges: [[3, 4]], aligned: false },
        { path: "src/other.ts", ranges: [[1, 5]], aligned: true },
      ],
      {
        protocol: 2,
        baseline: BASELINE,
        docs: [{ path: "adrs/ADR-1.md", content: "# ADR-1\n\nWe decide.\n" }],
      },
    );

    expect(buildImpactComment(report)).toContain(
      "0 had graph data (no coupling found), 1 had none",
    );
  });

  it("tells the reader a file was skipped because its code was mirrored again after the graph's baseline", () => {
    const comment = buildImpactComment({
      status: "ok",
      protocol: 2,
      statements: [],
      orphaned: [],
      testSelectors: [],
      graphCommit: "b".repeat(40),
      coordinates: "unverified",
      skipped: [{ path: "src/widget.ts", reason: "code-moved" }],
    });

    expect(comment).toContain(
      "1 file(s) skipped: their code was mirrored again after the graph's baseline",
    );
  });

  it("tells the reader the line-precise coupling was skipped because the graph moved past the run's baseline", () => {
    const comment = buildImpactComment({
      status: "ok",
      protocol: 2,
      statements: [],
      orphaned: [],
      testSelectors: [],
      graphCommit: "b".repeat(40),
      coordinates: "unverified",
      skipped: [{ path: "src/a.ts", reason: "baseline-moved" }],
    });

    expect(comment).toContain(
      "aligned its files against another baseline than the graph now holds",
    );
  });

  it("couples a spec-only diff with no changed code to the statement whose text it edited, per #1076", async () => {
    const report = await impactOf(
      STORE,
      [{ path: WIDGET_SPEC, ranges: [[5, 5]], aligned: true }],
      [EDITED_SPEC],
    );

    expect(report.statements).toMatchObject([
      {
        specPath: WIDGET_SPEC,
        statementText: FAST,
        evidence: "statement-edit",
        changeKind: "changed",
        tests: [{ file: "test/widget.test.ts", line: 12 }],
      },
    ]);
    expect(report.examined).toMatchObject({ docs: 1, newStatements: 1 });
  });

  it("couples all 13 statements that link a changed file, past the 12 the coupling read answers by default", async () => {
    const many = Array.from({ length: 13 }, (_, n) => ({
      specPath: WIDGET_SPEC,
      specTitle: "Widget Spec",
      text: `The widget MUST do step ${n}. (implemented by [\`many.ts\`](src/many.ts))`,
    }));

    const report = await impactOf({ statements: many }, [
      { path: "src/many.ts", ranges: [[1, 2]], aligned: false },
    ]);

    expect(report.statements.map((s) => s.statementText)).toEqual(
      many.map((stmt) => stmt.text),
    );
  });

  it("names two identical statements under different headings as two findings", async () => {
    const twice = [
      "o/r|specs/widget/spec.md|1",
      "o/r|specs/widget/spec.md|4",
    ].map((xid, n) => ({
      xid,
      specPath: WIDGET_SPEC,
      specTitle: "Widget Spec",
      section: n === 0 ? "Mount" : "Unmount",
      text: RENDERS,
    }));

    const report = await impactOf({ statements: twice }, [
      { path: "src/widget.ts", ranges: [[1, 2]], aligned: false },
    ]);

    expect(report.statements.map((s) => s.section)).toEqual([
      "Mount",
      "Unmount",
    ]);
  });

  it("counts a test the store links from the test side among the validating tests this PR changes", async () => {
    const report = await impactOf(
      {
        statements: [
          {
            specPath: WIDGET_SPEC,
            specTitle: "Widget Spec",
            text: RENDERS,
            testFiles: ["test/widget.test.ts"],
          },
        ],
      },
      [
        { path: "src/widget.ts", ranges: [[1, 2]], aligned: false },
        { path: "test/widget.test.ts", ranges: [[3, 4]], aligned: false },
      ],
    );

    expect(report.statements).toMatchObject([
      {
        tests: [{ file: "test/widget.test.ts", name: "", line: 0 }],
        testsTouched: true,
      },
    ]);
  });

  it("shows a test the store links with no line by its file alone", async () => {
    const report = await impactOf(
      {
        statements: [
          {
            specPath: WIDGET_SPEC,
            specTitle: "Widget Spec",
            text: RENDERS,
            testFiles: ["test/widget.test.ts"],
          },
        ],
      },
      [{ path: "src/widget.ts", ranges: [[1, 2]], aligned: false }],
    );
    const comment = buildImpactComment(report);

    expect({
      file: comment.includes("`test/widget.test.ts`"),
      line: comment.includes("test/widget.test.ts:0"),
    }).toEqual({ file: true, line: false });
  });

  it("reports no removed coverage and says in its comment that it does not check for it", async () => {
    const report = await impactOf(STORE, [
      {
        path: "src/auth.ts",
        ranges: [[30, 35]],
        deleted: [[20, 40]],
        aligned: true,
      },
    ]);

    expect(report.orphaned).toEqual([]);
    expect(buildImpactComment(report)).toContain(
      "removed coverage is not checked",
    );
  });
});

describe("buildImpactComment presentation (regression #1077 — dup rows, empty spec/statement columns)", () => {
  const coupled = (over: Partial<ImpactStatement>): ImpactStatement => ({
    specPath: "specs/widget/spec.md",
    specTitle: "Widget Spec",
    statementText: "The widget MUST render on mount.",
    statementAnchor: "specs/widget/spec.md",
    tests: [{ file: "test/widget.test.ts", name: "renders", line: 12 }],
    changedFile: "src/widget.ts",
    evidence: "coverage",
    ...over,
  });

  const render = (over: Partial<ImpactReport>) =>
    buildImpactComment({
      status: "ok",
      statements: [],
      orphaned: [],
      testSelectors: [],
      ...over,
    });

  it("drops a finding whose spec and statement did not resolve", () => {
    const comment = render({
      statements: [
        coupled({}),
        coupled({ specPath: "", specTitle: "", statementText: "" }),
      ],
    });

    expect(comment).toContain("**1 statement(s)**");
  });

  it("dedups repeated statement, test and changed-file triples", () => {
    const comment = render({ statements: [coupled({}), coupled({})] });

    expect(
      comment.split("The widget MUST render on mount.").length - 1,
    ).toEqual(1);
  });

  it("folds spec-linked findings away from coverage-backed ones", () => {
    const comment = render({
      statements: [
        coupled({}),
        coupled({
          statementText: "The widget MUST unmount cleanly.",
          evidence: "file-link",
        }),
      ],
    });

    expect(comment).toContain("<details>");
    expect(comment).toContain("Weaker signals (1)");
  });

  it("folds a file-wide coverage match into the weaker signals and says its test file validates other statements too", () => {
    const comment = render({
      statements: [coupled({ evidence: "file-coverage" })],
    });

    expect({
      weak: comment.includes("Weaker signals (1)"),
      note: comment.includes("covered at test-file level only"),
    }).toEqual({ weak: true, note: true });
  });

  it("counts a file skipped as code-moved apart from the files no test run covers", () => {
    const comment = render({
      graphCommit: "b".repeat(40),
      skipped: [{ path: "src/widget.ts", reason: "code-moved" }],
      examined: {
        files: 2,
        withGraphData: 0,
        docs: 0,
        newStatements: 0,
        changedWithoutTests: 0,
        skipped: 1,
      },
    });

    expect({
      blind: comment.includes("1 had none"),
      skipped: comment.includes(
        "1 more had their line-precise coverage lookup skipped",
      ),
    }).toEqual({ blind: true, skipped: true });
  });

  it("names what it examined instead of claiming a clean bill of health", () => {
    const comment = render({
      examined: {
        files: 23,
        withGraphData: 3,
        docs: 2,
        newStatements: 4,
        changedWithoutTests: 114,
      },
    });

    expect(comment).toContain("Examined **23 changed file(s)**");
    expect(comment).toContain("3 had graph data");
    expect(comment).toContain("18 had none");
    expect(comment).toContain("**4 new statement(s)**");
    expect(comment).toContain("**114 changed statement(s)** had no validating");
  });

  it("says the baseline is unknown rather than printing graph @ unknown", () => {
    const comment = render({ statements: [coupled({})] });

    expect(comment).toContain("graph baseline unknown");
    expect(comment).not.toContain("graph @ `unknown`");
  });

  it("names the baseline commit and projection date when the repo is stamped", () => {
    const comment = render({
      statements: [coupled({})],
      graphCommit: "8f2a1c3d9e0b",
      graphCommitAt: "2026-08-07T10:30:00.000Z",
    });

    expect(comment).toContain("graph @ `8f2a1c3`");
    expect(comment).toContain("projected 2026-08-07");
  });
});

describe("protocol gating", () => {
  it("suppresses findings from a client that did not declare protocol 2", async () => {
    const report = await computeImpact({} as never, "any/repo", [
      { path: "src/a.ts", ranges: [[1, 5]] },
    ]);

    expect(report).toMatchObject({
      status: "ok",
      protocol: 1,
      statements: [],
      skipped: [{ path: "*", reason: "legacy-client" }],
    });
  });

  it("tells a legacy client why its findings were withheld", () => {
    const comment = buildImpactComment({
      status: "ok",
      protocol: 1,
      statements: [],
      orphaned: [],
      testSelectors: [],
    });

    expect(comment).toContain("is version 1");
    expect(comment).toContain("merge base");
    expect(comment).toContain("suppressed");
  });

  it("does not count a spec it read at statement level among the files it cannot speak for", () => {
    const comment = buildImpactComment({
      status: "ok",
      protocol: 2,
      statements: [],
      orphaned: [],
      testSelectors: [],
      examined: {
        files: 3,
        withGraphData: 1,
        docs: 2,
        newStatements: 0,
        changedWithoutTests: 0,
      },
    });

    expect(comment).toContain("0 had none");
  });

  it("does not claim nothing moved while also reporting statements that moved", () => {
    const comment = buildImpactComment({
      status: "ok",
      protocol: 2,
      statements: [],
      orphaned: [],
      testSelectors: [],
      examined: {
        files: 1,
        withGraphData: 0,
        docs: 1,
        newStatements: 39,
        changedWithoutTests: 114,
      },
    });

    expect(comment).not.toContain("no projected statement changed");
    expect(comment).toContain("**114 changed statement(s)**");
  });

  it("says line-precise coupling was skipped when the repo has no baseline", () => {
    const comment = buildImpactComment({
      status: "ok",
      protocol: 2,
      statements: [],
      orphaned: [],
      testSelectors: [],
      coordinates: "unverified",
      skipped: [{ path: "src/a.ts", reason: "no-baseline" }],
      examined: {
        files: 1,
        withGraphData: 0,
        docs: 0,
        newStatements: 0,
        changedWithoutTests: 0,
      },
    });

    expect(comment).toContain("line-precise coupling skipped");
  });
});
