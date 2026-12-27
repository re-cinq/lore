import { describe, it, expect } from "vitest";
import type { TraceStatement } from "../../../domain/spec-trace/assemble-trace-document.js";
import type { ReadEdge } from "../../utopia/utopia-edge-reads.js";
import {
  edgeCoveringFilesAt,
  edgeTestsCovering,
} from "./trace-utopia-edge-coverage.js";
import { itemFirstStatement, type CodeReads } from "./trace-utopia-code.js";
import type { EdgeTraceReads } from "./trace-utopia-edge-reads.js";
import { edgeStatementsAt } from "./trace-utopia-edges.js";

const REPO = "re-cinq/lore";
const at = (path: string) => `${REPO}:${path}`;
const testRef = (file: string, title: string) => `${at(file)}::${title}`;

interface Ends {
  set?: string;
  subject?: [number, number];
  object?: [number, number];
  subjectRef?: string;
  objectRef?: string;
}

const edge = (
  subject: string,
  predicate: string,
  object: string,
  ends: Ends,
): ReadEdge => ({
  set: ends.set ?? "",
  subject: { name: at(subject), kind: "SourceFile" },
  predicate,
  object: { name: at(object), kind: "SourceFile" },
  subject_lines: ends.subject ?? null,
  object_lines: ends.object ?? null,
  ...(ends.subjectRef ? { subject_ref: ends.subjectRef } : {}),
  ...(ends.objectRef ? { object_ref: ends.objectRef } : {}),
});

const covers = (file: string, title: string | null, lines: [number, number]) =>
  edge(file, "covers", "src/run.ts", {
    object: lines,
    ...(title === null ? {} : { subjectRef: testRef(file, title) }),
  });

const outcome = (
  line: number,
  file: string,
  title: string | null,
  ends: Ends = {},
) =>
  edge("specs/a.md", "validated_by", file, {
    set: `test:${file}#outcome`,
    subject: [line, line],
    ...(title === null ? {} : { objectRef: testRef(file, title) }),
    ...ends,
  });

const A = "src/a.test.ts";
const OLD = "src/old.test.ts";

const EDGES: ReadEdge[] = [
  covers(A, "counts", [10, 20]),
  covers(A, "Stops", [40, 44]),
  covers(A, "idles", [70, 72]),
  covers(OLD, null, [10, 12]),
  outcome(1, A, "counts", { set: "doc:specs/a.md", object: [2, 2] }),
  outcome(2, A, "stops", { object: [30, 38] }),
  outcome(3, A, "counts", { object: [5, 9] }),
  outcome(4, A, "skips", { object: [1, 3] }),
  outcome(5, OLD, null),
  outcome(6, OLD, null),
];

const reads: EdgeTraceReads = {
  repo: REPO,
  edgesOf: async (name) =>
    EDGES.filter(
      (one) => one.subject.name === name || one.object.name === name,
    ),
  statementsAt: async (_path, [start]) => [
    { text: `S${start}` } as TraceStatement,
  ],
  statementNamed: async () => null,
  linesCarrying: async () => [],
};

const coveredAt = async (line: number) =>
  (
    await edgeStatementsAt(reads, {
      file: "src/run.ts",
      startLine: line,
      endLine: line,
    })
  ).map(({ text, via }) => `${text} ${via}`);

describe("coverage read from edges whose test end names its test", () => {
  it("reaches through a covered span only the statements of the tests whose own edges covered it, a document's link to such a test included, and every statement of a file whose edges name no test", async () => {
    expect([
      await coveredAt(15),
      await coveredAt(42),
      await coveredAt(11),
    ]).toEqual([
      ["S1 covered", "S3 covered"],
      ["S2 covered"],
      ["S1 covered", "S3 covered", "S5 covered", "S6 covered"],
    ]);
  });

  it("reads the tests covering a span without resolving what a code link into the file cites, so a failing read of the file's definitions does not fail it", async () => {
    const linked = edge("specs/a.md", "implemented_by", "src/run.ts", {
      object: [15, 15],
      objectRef: "1a2b3c4d",
    });
    const failing: EdgeTraceReads = {
      ...reads,
      edgesOf: async (name) => [linked, ...(await reads.edgesOf(name))],
      linesCarrying: async () => {
        throw new Error("the file's code items are not readable");
      },
    };

    expect(
      await edgeCoveringFilesAt(failing, {
        file: "src/run.ts",
        startLine: 15,
        endLine: 15,
      }),
    ).toEqual([
      { testFile: A, tests: new Set([testRef(A, "counts").toLowerCase()]) },
    ]);
  });

  it("takes a test named with other whitespace and letters on a covers edge and on an outcome edge as one test", async () => {
    const spaced: EdgeTraceReads = {
      ...reads,
      edgesOf: async (name) =>
        [
          covers("src/b.test.ts", "Keeps  both\tvalues", [90, 92]),
          outcome(7, "src/b.test.ts", "keeps both Values "),
          outcome(8, "src/b.test.ts", "keeps neither"),
        ].filter((one) => [one.subject.name, one.object.name].includes(name)),
    };

    expect(
      await edgeStatementsAt(spaced, {
        file: "src/run.ts",
        startLine: 91,
        endLine: 91,
      }),
    ).toEqual([{ text: "S7", via: "covered" }]);
  });

  it("takes an outcome edge or a document's link whose test end carries no reference as its whole file's, so it is reached though the file's covers edges name their tests", async () => {
    const unnamed: EdgeTraceReads = {
      ...reads,
      edgesOf: async (name) => [
        ...(await reads.edgesOf(name)),
        ...(name === at(A)
          ? [
              outcome(8, A, null),
              outcome(9, A, null, { set: "doc:specs/a.md" }),
            ]
          : []),
      ],
    };

    expect(
      (
        await edgeStatementsAt(unnamed, {
          file: "src/run.ts",
          startLine: 42,
          endLine: 42,
        })
      ).map(({ text }) => text),
    ).toEqual(["S2", "S8", "S9"]);
  });

  it("names for a covering test file the first statement, by where its tests stand, that the test report links to a test of it that ran the target's file, not one a document links or one of a test that ran another file", async () => {
    expect(
      await edgeTestsCovering(reads, {
        file: "src/run.ts",
        ranges: [[70, 71]],
      }),
    ).toEqual([
      {
        testFile: A,
        statement: "S3",
        ranges: [
          [10, 20],
          [40, 44],
          [70, 72],
        ],
      },
    ]);
  });

  it("names for one covering file the statement of the test that stands first in the file when read from edges, and of the test whose item comes first when read from the items, where the two orders differ", async () => {
    const itemReads = {
      graph: {
        testStatements: async () => [
          [testRef(A, "stops"), "S2"],
          [testRef(A, "counts"), "S3"],
        ],
      },
      statement: async (name: string) => ({ text: name }),
    } as unknown as CodeReads;
    const target = {
      file: "src/run.ts",
      ranges: [[70, 71]] as [number, number][],
    };
    const fromEdges = await edgeTestsCovering(reads, target);
    const fromItems = await edgeTestsCovering(reads, target, (file, tests) =>
      itemFirstStatement(itemReads, file, tests),
    );

    expect({
      edges: fromEdges.map((one) => one.statement),
      items: fromItems.map((one) => one.statement),
    }).toEqual({ edges: ["S3"], items: ["S2"] });
  });

  it("keeps the file's grain for covers edges written without a reference: every range of the file and its first linked statement", async () => {
    expect(
      await edgeTestsCovering(reads, {
        file: "src/run.ts",
        ranges: [[12, 12]],
      }),
    ).toEqual([
      {
        testFile: A,
        statement: "S3",
        ranges: [
          [10, 20],
          [40, 44],
          [70, 72],
        ],
      },
      { testFile: OLD, statement: "S5", ranges: [[10, 12]] },
    ]);
  });
});
