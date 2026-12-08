import { describe, it, expect } from "vitest";
import { codeFileItems } from "./code-statements.js";
import { testReportItems } from "./test-report-statements.js";
import {
  parseStoredTuple,
  storedDefinitions,
  rangesNaming,
  storedTestLines,
  storedTestRanges,
  storedTestStatements,
} from "./stored-items.js";

const stored = (pushed: { e: unknown; s: unknown }) =>
  JSON.stringify({ external_id: "x", e: pushed.e, s: pushed.s });

const [runFile] = codeFileItems({
  repo: "o/r",
  path: "src/run.ts",
  symbols: [
    {
      name: "run",
      kind: "function",
      exported: true,
      anchorHash: "1a2b3c4d",
      extends: [],
      implements: [],
      startLine: 3,
      endLine: 8,
      calls: ["count"],
    },
  ],
  imports: [{ local: "count", imported: "count", fromPath: "./count.js" }],
});

const reportItems = testReportItems({
  repo: "o/r",
  tests: [
    {
      id: "t1",
      name: "counts rounds",
      file: "src/a.test.ts",
      startLine: 2,
      endLine: 6,
      spec: "specs/count/spec.md#1",
    },
  ],
  results: [
    {
      id: "t1",
      passed: false,
      covered: [{ file: "src/run.ts", startLine: 4, endLine: 5 }],
    },
  ],
  definitions: new Map([["src/run.ts", [{ symbol: "run", start: 3, end: 8 }]]]),
  specs: new Map([
    ["specs/count/spec.md", "- FR1 — Counts start.\n- FR2 — Counts end.\n"],
  ]),
});

const itemOf = (suffix: RegExp) =>
  parseStoredTuple(
    stored(reportItems.find((pushed) => suffix.test(pushed.externalId))!),
  )!;

describe("stored items read back", () => {
  it("reads run at lines 3-8 with hash 1a2b3c4d from code:src/run.ts, and not count, which it only names as a callee", () => {
    expect(storedDefinitions(parseStoredTuple(stored(runFile))!)).toEqual([
      { symbol: "run", start: 3, end: 8, anchorHash: "1a2b3c4d" },
    ]);
  });

  it("reads the src/run.ts ranges of counts rounds when it is wanted, and nothing of it when it is not", () => {
    const lines = itemOf(/\.lines$/);

    expect([
      storedTestRanges(lines, () => true, "src/run.ts"),
      storedTestRanges(lines, () => false, "src/run.ts"),
      storedTestRanges(lines, () => true, "src/other.ts"),
    ]).toEqual([
      [
        {
          test: "o/r:src/a.test.ts::counts rounds",
          ranges: ["src/run.ts#run:1-2"],
        },
      ],
      [],
      [{ test: "o/r:src/a.test.ts::counts rounds", ranges: [] }],
    ]);
  });

  it("keeps the values naming src/run.ts, not those of src/run.tsx, src/run or text that is no range", () => {
    expect(
      rangesNaming(
        [
          "src/run.ts:1-2",
          "src/run.ts#run:3-4",
          "src/run.tsx:1-2",
          "src/run:1-2",
          "src/run.ts:",
        ],
        "src/run.ts",
      ),
    ).toEqual(["src/run.ts:1-2", "src/run.ts#run:3-4"]);
  });

  it("reads counts rounds at lines 2-6 with its ranges src/run.ts#run:1-2 from its .lines item", () => {
    expect(storedTestLines(itemOf(/\.lines$/))).toEqual([
      {
        test: "o/r:src/a.test.ts::counts rounds",
        start: 2,
        end: 6,
        ranges: ["src/run.ts#run:1-2"],
      },
    ]);
  });

  it("reads the statement the failed counts rounds is violated_by from its test item", () => {
    expect(storedTestStatements(itemOf(/#[0-9a-f]{8}$/))).toEqual([
      ["o/r:src/a.test.ts::counts rounds", "o/r:specs/count/spec.md#s:fr2"],
    ]);
  });

  it("reads no item from text that is no JSON body of entities and statements", () => {
    expect([
      parseStoredTuple("tail of a split item"),
      parseStoredTuple('{"e":[]}'),
    ]).toEqual([null, null]);
  });
});
