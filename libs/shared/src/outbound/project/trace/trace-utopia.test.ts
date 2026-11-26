import { describe, it, expect } from "vitest";
import { UtopiaTrace } from "./trace-utopia.js";
import type { MirroredDocRecords } from "./mirrored-docs-pg.js";
import { docDocument } from "../../../domain/utopia/docs/doc-text.js";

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
  entityDetail: async (_kb: string, id: string) => {
    asked.push(id);

    return null;
  },
});

describe("UtopiaTrace", () => {
  it("lists every repo's specs with the status Lore recorded, none for a spec file other than spec.md", async () => {
    const trace = new UtopiaTrace(records, noReads([]), noGraph([]));

    expect(await trace.allSpecs()).toEqual([
      { repo: "o/r", filePath: "specs/a/spec.md", status: SHIPPED },
      { repo: "o/s", filePath: "specs/b/plan.md", status: null },
    ]);
  });

  it("reads a null source and an empty document for a repo with no docs source, asking Utopia nothing", async () => {
    const asked: string[] = [];
    const trace = new UtopiaTrace(records, noReads(asked), noGraph(asked));

    expect({
      source: await trace.source("o/r", "specs/a/spec.md"),
      statements: (await trace.document("o/r", "specs/a/spec.md")).statements,
      asked,
    }).toEqual({ source: null, statements: [], asked: [] });
  });

  it("answers no statements, covering tests or callers for a repo with no test-coverage source, asking Utopia nothing", async () => {
    const asked: string[] = [];
    const trace = new UtopiaTrace(records, noReads(asked), noGraph(asked));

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
    const ring = await new UtopiaTrace(failingCode, reads, noGraph([])).ring(
      "o/r",
      "specs/count/spec.md",
    );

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

    await new UtopiaTrace(manySpecs, reads, noGraph([])).graphContext("o/r");
    expect({ most: flight.most, asked: flight.asked }).toEqual({
      most: 8,
      asked: 20,
    });
  });

  it("answers the commit the coverage mirror recorded for o/r as its coverage baseline, asking Utopia nothing", async () => {
    const asked: string[] = [];
    const trace = new UtopiaTrace(records, noReads(asked), noGraph(asked));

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
