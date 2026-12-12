import { describe, it, expect } from "vitest";
import type { TaggedRunResult, TestDescriptor } from "../../test-report.js";
import { edgeNodes } from "../edges/edge-assumptions.js";
import { parseEdgePhases } from "../edges/edge-phases.js";
import { testReportFiles } from "./test-report-statements.js";

const REPO = "re-cinq/lore";
const TEST_FILE = "re-cinq/lore:src/a.test.ts";
const RUNNER = "re-cinq/lore:src/runner.ts";
const SPEC = "specs/a/spec.md";
const MARKDOWN = "# A\n\nThe runner counts rounds.\nIt stops at ten\nrounds.\n";

const DESCRIPTOR: TestDescriptor = {
  id: "src/a.test.ts::counts rounds",
  name: "counts rounds",
  file: "src/a.test.ts",
  startLine: 4,
  endLine: 9,
  spec: `${SPEC}#1`,
};

const covered = [
  { file: "src/runner.ts", startLine: 12, endLine: 14 },
  { file: "src/runner.ts", startLine: 15, endLine: 16 },
  { file: "src/runner.ts", startLine: 40, endLine: 44 },
  { file: "src/clock.ts", startLine: 3, endLine: 5 },
];

type Run = "passed" | "failed";

const result = (run: Run): TaggedRunResult => ({
  id: DESCRIPTOR.id,
  passed: run === "passed",
  covered,
});

const resultsOf = (run: Run | "not run") =>
  run === "not run" ? [] : [result(run)];

const report = (
  setting: string,
  {
    run = "passed" as Run | "not run",
    level = edgeNodes(),
    edgesPerSet = 2_000,
    descriptor = DESCRIPTOR,
  } = {},
) =>
  testReportFiles(
    {
      repo: REPO,
      tests: [descriptor],
      results: resultsOf(run),
      specs: new Map([[SPEC, MARKDOWN]]),
      definitions: new Map([
        ["src/runner.ts", [{ symbol: "run", start: 38, end: 60 }]],
      ]),
    },
    {
      phases: parseEdgePhases(setting),
      nodes: level,
      limits: { edgesPerSet, bytesPerSet: 256 * 1024 },
    },
  )[0];

const sourceFile = (name: string) => ({ name, kind: "SourceFile" });

const itemIds = (setting: string) =>
  report(setting)
    .items()
    .map((pushed) => pushed.externalId);

const phrasesOf = (setting: string) =>
  report(setting)
    .items()
    .flatMap((pushed) => pushed.s.map((row) => row[2]));

const coversEdge = (object: string, lines: [number, number]) => ({
  subject: sourceFile(TEST_FILE),
  predicate: "covers",
  object: sourceFile(object),
  object_lines: lines,
});

describe("a test file's coverage as edges at the file-lines node level", () => {
  it("writes one set per covered file in which the test file covers the file once per merged range, the range on the edge", () => {
    expect(report("covers:edges").edgeSets().sets).toEqual([
      {
        key: "test:src/a.test.ts>src/clock.ts",
        edges: [coversEdge("re-cinq/lore:src/clock.ts", [3, 5])],
      },
      {
        key: "test:src/a.test.ts>src/runner.ts",
        edges: [coversEdge(RUNNER, [12, 16]), coversEdge(RUNNER, [40, 44])],
      },
    ]);
  });

  it("writes each test's outcome as the spec's statement lines validated by or violated by the test's lines", () => {
    const outcome = (run: Run) =>
      report("validated_by:edges,violated_by:edges", { run }).edgeSets().sets;
    const edge = (predicate: string) => [
      {
        key: "test:src/a.test.ts#outcome",
        edges: [
          {
            subject: { name: `re-cinq/lore:${SPEC}`, kind: "Spec" },
            predicate,
            object: sourceFile(TEST_FILE),
            subject_lines: [4, 5],
            object_lines: [4, 9],
          },
        ],
      },
    ];

    expect([outcome("passed"), outcome("failed")]).toEqual([
      edge("validated_by"),
      edge("violated_by"),
    ]);
  });

  it("writes no outcome edge for a test the report lists and did not run", () => {
    expect(
      report("validated_by:edges,violated_by:edges", { run: "not run" })
        .edgeSets()
        .sets.filter((set) => set.key.endsWith("#outcome")),
    ).toEqual([]);
  });

  it("takes a test whose runner gave only its first line as standing on that one line", () => {
    const { endLine: _endLine, ...firstLineOnly } = DESCRIPTOR;

    expect(
      report("validated_by:edges,violated_by:edges", {
        descriptor: firstLineOnly,
      })
        .edgeSets()
        .sets.flatMap((set) => set.edges.map((edge) => edge.object_lines)),
    ).toEqual([[4, 4]]);
  });

  it("leaves a drained relation out of the items and writes no edge for it", () => {
    expect({
      covers: phrasesOf("covers:drain").includes("covers"),
      sets: report("covers:drain").edgeSets(),
    }).toEqual({ covers: false, sets: { sets: [] } });
  });

  it("pushes no test item and no lines item once covers and both outcomes are moved, and every item with no relation moved", () => {
    expect({
      moved: itemIds("covers:edges,validated_by:edges,violated_by:drain"),
      none: itemIds(""),
    }).toEqual({
      moved: [],
      none: [
        "test:src/a.test.ts#483b3bb1",
        "test:src/a.test.ts#483b3bb1.lines",
      ],
    });
  });

  it("splits a covered file's set over one request into numbered sets and keeps no covers in the test items", () => {
    const file = report("covers:edges", { edgesPerSet: 1 });
    const covers = file
      .items()
      .flatMap((pushed) => pushed.s.filter((row) => row[2] === "covers"));

    expect({
      keys: file
        .edgeSets()
        .sets.map(({ key }) => key)
        .filter((key) => key.includes("src/runner.ts"))
        .every((key) => /#\d+\/\d+$/.test(key)),
      runner: file
        .edgeSets()
        .sets.filter(({ key }) => key.includes("src/runner.ts"))
        .flatMap(({ edges }) => edges).length,
      covers,
    }).toEqual({ keys: true, runner: 2, covers: [] });
  });
});

describe("a test file's coverage as edges at the definitions node level", () => {
  it("writes the test covering each definition and the file for lines outside every definition, with the file defining the definition", () => {
    const { sets } = report("covers:edges", {
      level: edgeNodes("definitions"),
    }).edgeSets();

    expect(
      sets.map((set) =>
        set.edges.map((edge) => [edge.predicate, edge.object.name]),
      ),
    ).toEqual([
      [["covers", "re-cinq/lore:src/clock.ts"]],
      [
        ["covers", RUNNER],
        ["covers", `${RUNNER}#run`],
        ["defines", `${RUNNER}#run`],
      ],
    ]);
  });
});
