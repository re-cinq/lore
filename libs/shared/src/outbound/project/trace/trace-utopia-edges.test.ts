import { describe, it, expect } from "vitest";
import type { TraceStatement } from "../../../domain/spec-trace/assemble-trace-document.js";
import type { ReadEdge } from "../../utopia/utopia-edge-reads.js";
import { edgeTestsCovering } from "./trace-utopia-edge-coverage.js";
import { edgeStatementsAt, type EdgeTraceReads } from "./trace-utopia-edges.js";

const REPO = "re-cinq/lore";
const at = (path: string) => `${REPO}:${path}`;

const edge = (
  subject: string,
  predicate: string,
  object: string,
  lines: { subject?: [number, number]; object?: [number, number] },
): ReadEdge => ({
  set: "",
  subject: { name: at(subject), kind: "SourceFile" },
  predicate,
  object: { name: at(object), kind: "SourceFile" },
  subject_lines: lines.subject ?? null,
  object_lines: lines.object ?? null,
});

const EDGES: ReadEdge[] = [
  edge("specs/a.md", "validated_by", "src/run.test.ts", {
    subject: [3, 3],
    object: [5, 9],
  }),
  edge("specs/a.md", "implemented_by", "src/run.ts", {
    subject: [4, 4],
    object: [12, 12],
  }),
  edge("src/run.test.ts", "covers", "src/run.ts", { object: [10, 20] }),
  edge("src/run.test.ts", "covers", "src/run.ts", { object: [40, 44] }),
  edge("src/other.test.ts", "covers", "src/run.ts", { object: [50, 52] }),
];

const STATEMENTS: Record<number, string> = { 3: "Runs.", 4: "Counts." };

const reads: EdgeTraceReads = {
  repo: REPO,
  edgesOf: async (name) =>
    EDGES.filter(
      (one) => one.subject.name === name || one.object.name === name,
    ),
  statementsAt: async (_path, [start]) =>
    STATEMENTS[start] ? [{ text: STATEMENTS[start] } as TraceStatement] : [],
  statementNamed: async () => null,
  linesCarrying: async () => [],
};

describe("the code reads answered from edges", () => {
  it("reaches a span's statements through the test declared in it, the code link citing it, and the test files whose runs covered it", async () => {
    expect([
      await edgeStatementsAt(reads, {
        file: "src/run.test.ts",
        startLine: 6,
        endLine: 6,
      }),
      await edgeStatementsAt(reads, {
        file: "src/run.ts",
        startLine: 12,
        endLine: 12,
      }),
    ]).toEqual([
      [{ text: "Runs.", via: "validated" }],
      [
        { text: "Counts.", via: "implemented" },
        { text: "Runs.", via: "covered" },
      ],
    ]);
  });

  it("answers the test files whose runs met the target with every range of the file they ran and their first linked statement", async () => {
    expect(
      await edgeTestsCovering(reads, {
        file: "src/run.ts",
        ranges: [[42, 60]],
      }),
    ).toEqual([
      {
        testFile: "src/run.test.ts",
        statement: "Runs.",
        ranges: [
          [10, 20],
          [40, 44],
        ],
      },
      { testFile: "src/other.test.ts", ranges: [[50, 52]] },
    ]);
  });
});
