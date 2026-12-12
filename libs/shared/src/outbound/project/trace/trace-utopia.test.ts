import { describe, it, expect } from "vitest";
import { UtopiaTrace, type SpecAtCommit } from "./trace-utopia.js";
import { inOneTraceCall } from "./trace-call.js";
import type { ReportedRun } from "../../../domain/utopia/docs/mirrored-links.js";
import type { MirroredDocRecords } from "./mirrored-docs-pg.js";
import { docDocument } from "../../../domain/utopia/docs/doc-text.js";
import { parseEntityDetail } from "../../../domain/utopia/read-shapes.js";

const SHIPPED = { status: "shipped" as const, label: "Shipped" };

const records: MirroredDocRecords = {
  listed: async (kind) =>
    kind === "spec"
      ? [
          { repo: "o/r", path: "specs/a/spec.md", status: SHIPPED },
          { repo: "o/s", path: "specs/b/plan.md", status: SHIPPED },
        ]
      : [],
  docsSource: async () => null,
  latestRun: async () => undefined,
  coverageSource: async () => null,
  itemIds: async () => [],
  edgeStates: async () => ({}),
  coverageBaseline: async (repo) => ({
    commit: repo === "o/r" ? "c".repeat(40) : null,
    at: repo === "o/r" ? "2026-11-24T10:00:00.000Z" : null,
    source: repo === "o/r" ? "utopia-mirror" : "none",
  }),
};

const noReads = (asked: string[]) => ({
  documentByExternalId: async (_kb: string, _source: string, id: string) => {
    asked.push(id);

    return null;
  },
});

const noGraph = (asked: string[]) => ({
  entitiesByName: async (_kb: string, name: string) => {
    asked.push(name);

    return [];
  },
  entitiesContaining: async (_kb: string, text: string) => {
    asked.push(text);

    return [];
  },
  entityDetail: async (_kb: string, id: string) => {
    asked.push(id);

    return null;
  },
});

const noSpecs = async () => null;

const coverFact = {
  id: "fact-1",
  direction: "in",
  predicate_key: "covers",
  other_id: "t1",
  other_name: "o/r:src/a.test.ts::test 0",
  other_type: "test",
  object_value: null,
  recorded_at: "2026-12-08T09:00:00Z",
  document_ids: [],
};

describe("UtopiaTrace", () => {
  it("answers no covering test, asks for the coverage source once a call and starts no read of the latest run for a repo with no test-coverage source, even when that read would fail", async () => {
    const asked: string[] = [];
    const trace = new UtopiaTrace(
      {
        ...records,
        latestRun: async () => {
          asked.push("latestRun");
          throw new Error("the ledger is unreachable");
        },
        coverageSource: async () => {
          asked.push("coverageSource");

          return null;
        },
      },
      noReads([]),
      noGraph([]),
      noSpecs,
    );

    expect({
      covering: await trace.testsCovering("o/r", { file: "src/a.ts" }),
      at: await trace.statementsAt("o/r", {
        file: "src/a.ts",
        startLine: 1,
        endLine: 1,
      }),
      asked,
    }).toEqual({
      covering: [],
      at: [],
      asked: ["coverageSource", "coverageSource"],
    });
  });

  it("lists every repo's specs with the status Lore recorded, none for a spec file other than spec.md", async () => {
    const trace = new UtopiaTrace(records, noReads([]), noGraph([]), noSpecs);

    expect(await trace.allSpecs()).toEqual([
      { repo: "o/r", filePath: "specs/a/spec.md", status: SHIPPED },
      { repo: "o/s", filePath: "specs/b/plan.md", status: null },
    ]);
  });

  it("reads a null source and an empty document for a repo with no docs source, asking Utopia nothing", async () => {
    const asked: string[] = [];
    const trace = new UtopiaTrace(
      records,
      noReads(asked),
      noGraph(asked),
      noSpecs,
    );

    expect({
      source: await trace.source("o/r", "specs/a/spec.md"),
      statements: (await trace.document("o/r", "specs/a/spec.md")).statements,
      asked,
    }).toEqual({ source: null, statements: [], asked: [] });
  });

  it("answers no statements, covering tests or callers for a repo with no test-coverage source, asking Utopia nothing", async () => {
    const asked: string[] = [];
    const trace = new UtopiaTrace(
      records,
      noReads(asked),
      noGraph(asked),
      noSpecs,
    );

    expect({
      statements: await trace.statementsAt("o/r", {
        file: "src/a.ts",
        startLine: 1,
        endLine: 9,
      }),
      covering: await trace.testsCovering("o/r", { file: "src/a.ts" }),
      callers: await trace.callers("o/r", "count", "callers"),
      asked,
    }).toEqual({ statements: [], covering: [], callers: [], asked: [] });
  });

  it("reads the ring of specs/count/spec.md, whose FR1 cites count.ts@1a2b3c4d, without reading the mirror's code, which fails", async () => {
    const spec = [
      "# Counting",
      "",
      "## Requirements",
      "",
      "- FR1 — Counts. ([validated by counts](../../src/a.test.ts#L4), [`count.ts@1a2b3c4d`](../../src/count.ts#L11))",
      "",
    ].join("\n");
    const failingCode: MirroredDocRecords = {
      ...records,
      docsSource: async () => ({ kbId: "kb-1", sourceId: "src-docs" }),
      coverageSource: async () => {
        throw new Error("the code read failed");
      },
    };
    const reads = {
      documentByExternalId: async () => ({
        id: "d1",
        externalId: "doc:specs/count/spec.md",
        filename: "specs/count/spec.md",
        status: "ready",
        docTime: null,
        version: 1,
        content:
          docDocument({
            repo: "o/r",
            path: "specs/count/spec.md",
            content: spec,
            kind: "spec",
          }).content ?? "",
      }),
    };
    const ring = await new UtopiaTrace(
      failingCode,
      reads,
      noGraph([]),
      noSpecs,
    ).ring("o/r", "specs/count/spec.md");

    expect(ring.statements.map((s) => [s.text.slice(0, 3), s.tested])).toEqual([
      ["FR1", true],
    ]);
  });

  it("has at most 8 Utopia reads in flight while it reads the graph context of a repo with 20 specs, and reads each spec once", async () => {
    const paths = Array.from({ length: 20 }, (_, n) => `specs/s${n}/spec.md`);
    const manySpecs: MirroredDocRecords = {
      ...records,
      listed: async (kind) =>
        kind === "spec"
          ? paths.map((path) => ({ repo: "o/r", path, status: null }))
          : [],
      docsSource: async () => ({ kbId: "kb-1", sourceId: "src-docs" }),
    };
    const flight = { now: 0, most: 0, asked: 0 };
    const reads = {
      documentByExternalId: async () => {
        flight.now += 1;
        flight.asked += 1;
        flight.most = Math.max(flight.most, flight.now);
        await new Promise((resolve) => setImmediate(resolve));
        flight.now -= 1;

        return null;
      },
    };

    await new UtopiaTrace(manySpecs, reads, noGraph([]), noSpecs).graphContext(
      "o/r",
    );
    expect({ most: flight.most, asked: flight.asked }).toEqual({
      most: 8,
      asked: 20,
    });
  });

  it("has at most 8 Utopia reads in flight across 20 testsCovering calls started at once as one trace call", async () => {
    const flight = { now: 0, most: 0 };
    const withCoverage: MirroredDocRecords = {
      ...records,
      coverageSource: async () => ({ kbId: "kb-1", sourceId: "src-cov" }),
    };
    const graph = {
      ...noGraph([]),
      entitiesByName: async () => {
        flight.now += 1;
        flight.most = Math.max(flight.most, flight.now);
        await new Promise((resolve) => setTimeout(resolve, 5));
        flight.now -= 1;

        return [];
      },
    };
    const trace = new UtopiaTrace(withCoverage, noReads([]), graph, noSpecs);

    await inOneTraceCall(() =>
      Promise.all(
        Array.from({ length: 20 }, (_, n) =>
          trace.testsCovering("o/r", { file: `src/f${n}.ts` }),
        ),
      ),
    );
    expect(flight.most).toBe(8);
  });

  it("reads the .lines item of src/a.test.ts once for each of two testsCovering calls of one trace call, as they share only the gate", async () => {
    const asked: string[] = [];
    const covered: MirroredDocRecords = {
      ...records,
      coverageSource: async () => ({ kbId: "kb-1", sourceId: "src-cov" }),
      itemIds: async (_repo, key) =>
        key === "test:src/a.test.ts" ? ["test:src/a.test.ts#0.lines"] : [],
    };
    const graph = {
      ...noGraph([]),
      entitiesByName: async (_kb: string, name: string) => [
        { id: name, name, typeKey: "source_file", typeLabel: null, degree: 1 },
      ],
      entityDetail: async (_kb: string, id: string) =>
        parseEntityDetail({
          entity: {
            id,
            name: id,
            type_key: "source_file",
            type_label: null,
            degree: 1,
          },
          facts: [coverFact],
        }),
    };
    const trace = new UtopiaTrace(covered, noReads(asked), graph, noSpecs);

    await inOneTraceCall(() =>
      Promise.all([
        trace.testsCovering("o/r", { file: "src/x.ts" }),
        trace.testsCovering("o/r", { file: "src/y.ts" }),
      ]),
    );
    expect(asked.filter((id) => id.endsWith(".lines"))).toEqual([
      "test:src/a.test.ts#0.lines",
      "test:src/a.test.ts#0.lines",
    ]);
  });

  it("answers the commit the coverage mirror recorded for o/r as its coverage baseline, asking Utopia nothing", async () => {
    const asked: string[] = [];
    const trace = new UtopiaTrace(
      records,
      noReads(asked),
      noGraph(asked),
      noSpecs,
    );

    expect({
      baseline: await trace.coverageBaseline("o/r"),
      asked,
    }).toEqual({
      baseline: {
        commit: "c".repeat(40),
        at: "2026-11-24T10:00:00.000Z",
        source: "utopia-mirror",
      },
      asked: [],
    });
  });
});

describe("UtopiaTrace on a report counted at an older version of the spec", () => {
  const BEFORE = [
    "# Counting",
    "",
    "## Requirements",
    "",
    "- FR1 — Counts.",
    "- FR2 — Stops at ten.",
    "",
  ].join("\n");
  const NOW = BEFORE.replace("- FR1", "- FR0 — Starts at zero.\n- FR1");
  const AT = "b".repeat(40);

  const runAt = (commit: string): ReportedRun => ({
    tests: [
      {
        id: "t1",
        name: "stops",
        file: "src/c.test.ts",
        spec: "specs/count/spec.md#1",
      },
      {
        id: "t2",
        name: "halts",
        file: "src/d.test.ts",
        spec: "specs/count/spec.md#1",
      },
    ],
    outcomes: { t1: false, t2: true },
    anchoredAt: { "src/c.test.ts": commit, "src/d.test.ts": commit },
  });

  const traceOver = (commit: string, specs: SpecAtCommit) =>
    new UtopiaTrace(
      {
        ...records,
        docsSource: async () => ({ kbId: "kb-1", sourceId: "src-docs" }),
        latestRun: async () => runAt(commit),
      },
      {
        documentByExternalId: async () => ({
          id: "d1",
          externalId: "doc:specs/count/spec.md",
          filename: "specs/count/spec.md",
          status: "ready",
          docTime: null,
          version: 1,
          content:
            docDocument({
              repo: "o/r",
              path: "specs/count/spec.md",
              content: NOW,
              kind: "spec",
            }).content ?? "",
        }),
      },
      noGraph([]),
      specs,
    );

  it("reads specs/count/spec.md once at the commit both tests' anchors were counted at, and marks FR2, now at ordinal 2, violated", async () => {
    const asked: string[] = [];
    const document = await traceOver(AT, async (_repo, path, commit) => {
      asked.push(`${path}@${commit}`);

      return BEFORE;
    }).document("o/r", "specs/count/spec.md");

    expect({
      asked,
      violated: document.statements.map((s) => [
        s.text.slice(0, 3),
        s.violated,
      ]),
    }).toEqual({
      asked: [`specs/count/spec.md@${AT}`],
      violated: [
        ["FR0", undefined],
        ["FR1", undefined],
        ["FR2", true],
      ],
    });
  });

  it("fails the document read when specs/count/spec.md cannot be read at the report's commit, rather than drop its tests' links", async () => {
    const trace = traceOver(AT, async () => {
      throw new Error("GitHub answered 503");
    });

    await expect(trace.document("o/r", "specs/count/spec.md")).rejects.toThrow(
      "GitHub answered 503",
    );
  });

  it("reads nothing at main, which is no commit SHA, and links no test to the spec", async () => {
    const asked: string[] = [];
    const document = await traceOver("main", async (_repo, path) => {
      asked.push(path);

      return BEFORE;
    }).document("o/r", "specs/count/spec.md");

    expect({
      asked,
      violated: document.statements.filter((s) => s.violated !== undefined),
    }).toEqual({ asked: [], violated: [] });
  });
});

describe("UtopiaTrace reading specs at the report's commits", () => {
  it("has at most 4 GitHub reads in flight while it derives the graph of 10 specs, each anchored at a commit of its own", async () => {
    const paths = Array.from({ length: 10 }, (_, n) => `specs/s${n}/spec.md`);
    const spec = "# S\n\n## Requirements\n\n- FR1 — Counts.\n";
    const flight = { now: 0, most: 0, asked: 0 };
    const trace = new UtopiaTrace(
      {
        ...records,
        listed: async (kind) =>
          kind === "spec"
            ? paths.map((path) => ({ repo: "o/r", path, status: null }))
            : [],
        docsSource: async () => ({ kbId: "kb-1", sourceId: "src-docs" }),
        latestRun: async () => ({
          tests: paths.map((path, n) => ({
            id: `t${n}`,
            name: "counts",
            file: `src/s${n}.test.ts`,
            spec: `${path}#0`,
          })),
          outcomes: {},
          anchoredAt: Object.fromEntries(
            paths.map((_, n) => [`src/s${n}.test.ts`, String(n).repeat(40)]),
          ),
        }),
      },
      {
        documentByExternalId: async (_kb, _source, id) => ({
          id,
          externalId: id,
          filename: id.slice(4),
          status: "ready",
          docTime: null,
          version: 1,
          content:
            docDocument({
              repo: "o/r",
              path: id.slice(4),
              content: spec,
              kind: "spec",
            }).content ?? "",
        }),
      },
      noGraph([]),
      async () => {
        flight.now += 1;
        flight.asked += 1;
        flight.most = Math.max(flight.most, flight.now);
        await new Promise((resolve) => setImmediate(resolve));
        flight.now -= 1;

        return spec;
      },
    );

    await trace.graph("o/r");
    expect({ most: flight.most, asked: flight.asked }).toEqual({
      most: 4,
      asked: 10,
    });
  });
});
