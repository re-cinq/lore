import { describe, it, expect } from "vitest";
import type { TaggedRunResult, TestDescriptor } from "../../test-report.js";
import { edgeNodes } from "../edges/edge-assumptions.js";
import { parseEdgePhases } from "../edges/edge-phases.js";
import { edgeSetRequest } from "../edges/edge-sets.js";
import { statementKeyOf } from "../names.js";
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

const TEST_REF = "re-cinq/lore:src/a.test.ts::counts rounds";

const STATEMENT_KEY = statementKeyOf("It stops at ten\nrounds.");

const coversEdge = (object: string, lines: [number, number]) => ({
  subject: sourceFile(TEST_FILE),
  predicate: "covers",
  object: sourceFile(object),
  object_lines: lines,
});

const second = (n: number, title = `stops at ${n}`): TestDescriptor => ({
  id: `src/a.test.ts::${title}`,
  name: title,
  file: "src/a.test.ts",
  startLine: 10 * n,
  endLine: 10 * n + 8,
});

const rangesOf = (
  id: string,
  count: number,
  shift: number,
): TaggedRunResult => ({
  id,
  passed: true,
  covered: Array.from({ length: count }, (_, n) => ({
    file: "src/runner.ts",
    startLine: 10 * n + shift,
    endLine: 10 * n + shift + 3,
  })),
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

  it("writes one group of covers edges per test of the file, each with the test's own lines and its name as the reference on the test file's end, and only the name for a test whose runner gave no lines", () => {
    const { startLine: _start, endLine: _end, ...unplaced } = second(2);
    const [file] = testReportFiles(
      {
        repo: REPO,
        tests: [DESCRIPTOR, second(1), unplaced],
        results: [
          result("passed"),
          rangesOf(second(1).id, 1, 12),
          rangesOf(unplaced.id, 1, 12),
        ],
      },
      { phases: parseEdgePhases("covers:edges") },
    );
    const runner = file
      .edgeSets()
      .sets.find(({ key }) => key.endsWith(">src/runner.ts"));

    expect(
      runner?.edges.map((edge) => [
        edge.subject_ref?.split("::")[1],
        edge.subject_lines,
        edge.object_lines,
      ]),
    ).toEqual([
      ["stops at 1", [10, 18], [12, 15]],
      ["counts rounds", [4, 9], [12, 16]],
      ["counts rounds", [4, 9], [40, 44]],
      ["stops at 2", undefined, [12, 15]],
    ]);
  });

  it("writes a covered file's ranges once, naming no test, when every test of the file that ran has the same ranges of it, as a report that measures coverage per test file gives them, and per test for a covered file where they differ", () => {
    const tests = [second(1), second(2), second(3)];
    const clock = { file: "src/clock.ts", startLine: 3, endLine: 5 };
    const [file] = testReportFiles(
      {
        repo: REPO,
        tests,
        results: [
          rangesOf(tests[0].id, 2, 12),
          {
            ...rangesOf(tests[1].id, 2, 12),
            covered: [...(rangesOf("", 2, 12).covered ?? []), clock],
          },
        ],
      },
      { phases: parseEdgePhases("covers:edges") },
    );

    expect(
      file
        .edgeSets()
        .sets.map(({ key, edges }) => [
          key.replace(/^.*>/, ""),
          edges.map((edge) => [
            edge.subject_ref?.split("::")[1],
            edge.subject_lines,
            edge.object_lines,
          ]),
        ]),
    ).toEqual([
      ["src/clock.ts", [["stops at 2", [20, 28], [3, 5]]]],
      [
        "src/runner.ts",
        [
          [undefined, undefined, [12, 15]],
          [undefined, undefined, [22, 25]],
        ],
      ],
    ]);
  });

  it("writes fifty-nine edges in one set for a hundred tests of one file that share its fifty-nine covered ranges, not one per test and range", () => {
    const tests = Array.from({ length: 100 }, (_, n) => second(n + 1));
    const [file] = testReportFiles(
      {
        repo: REPO,
        tests,
        results: tests.map(({ id }) => rangesOf(id, 59, 0)),
      },
      { phases: parseEdgePhases("covers:edges") },
    );
    const { sets } = file.edgeSets();

    expect({
      keys: sets.map(({ key }) => key),
      edges: sets.flatMap(({ edges }) => edges).length,
      named: sets
        .flatMap(({ edges }) => edges)
        .filter((edge) => edge.subject_ref).length,
      fit: sets.every((part) => edgeSetRequest(part).ok),
    }).toEqual({
      keys: ["test:src/a.test.ts>src/runner.ts"],
      edges: 59,
      named: 0,
      fit: true,
    });
  });

  it("gives each of three hundred tests of one file that ran different lines of three files its own edge in each file's set, in one order", () => {
    const tests = Array.from({ length: 300 }, (_, n) => second(n + 1));
    const [file] = testReportFiles(
      {
        repo: REPO,
        tests,
        results: tests.map(({ id }, n) => ({
          id,
          passed: true,
          covered: ["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => ({
            file: path,
            startLine: n + 1,
            endLine: n + 1,
          })),
        })),
      },
      { phases: parseEdgePhases("covers:edges") },
    );

    expect(
      file
        .edgeSets()
        .sets.map(({ key, edges }) => [
          key,
          edges.length,
          new Set(edges.map((edge) => edge.subject_ref)).size,
          edges.find((edge) => edge.object_lines?.[0] === 300)?.subject_ref,
        ]),
    ).toEqual(
      ["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => [
        `test:src/a.test.ts>${path}`,
        300,
        300,
        "re-cinq/lore:src/a.test.ts::stops at 300",
      ]),
    );
  });

  it("takes tests that share one declaration line, as the rows of an it.each do, as one test with every range any of them ran", () => {
    const row = (n: number): TestDescriptor => ({
      ...second(3, `adds row ${n}`),
      anchorHash: "0a1b2c3d",
    });
    const [file] = testReportFiles(
      {
        repo: REPO,
        tests: [row(1), row(2), second(5)],
        results: [
          rangesOf(row(1).id, 1, 12),
          rangesOf(row(2).id, 1, 40),
          rangesOf(second(5).id, 1, 70),
        ],
      },
      { phases: parseEdgePhases("covers:edges") },
    );

    expect(
      file
        .edgeSets()
        .sets.flatMap(({ edges }) => edges)
        .map((edge) => [
          edge.subject_ref?.split("::")[1],
          edge.subject_lines,
          edge.object_lines,
        ]),
    ).toEqual([
      ["adds row 1", [30, 38], [12, 15]],
      ["adds row 1", [30, 38], [40, 43]],
      ["stops at 5", [50, 58], [70, 73]],
    ]);
  });

  it("writes no outcome edge for a test whose anchor names no statement of its spec", () => {
    expect(
      report("validated_by:edges,violated_by:edges", {
        descriptor: { ...DESCRIPTOR, spec: `${SPEC}#99` },
      }).edgeSets().sets,
    ).toEqual([]);
  });

  it("splits the covers edges of sixty tests that each ran fifty-nine ranges of one file, 3,540 edges, into parts that each fit one request and together hold every edge once", () => {
    const tests = Array.from({ length: 60 }, (_, n) =>
      second(
        n + 1,
        `keeps the round counter of runner ${n + 1} within its bounds`,
      ),
    );
    const [file] = testReportFiles(
      {
        repo: REPO,
        tests,
        results: tests.map(({ id }, n) => rangesOf(id, 59, n % 5)),
      },
      { phases: parseEdgePhases("covers:edges") },
    );
    const { sets } = file.edgeSets();
    const wires = sets.flatMap(({ edges }) =>
      edges.map((edge) => JSON.stringify(edge)),
    );

    expect({
      parts: sets.map(({ key }) => key.replace(/^.*#/, "#")),
      fit: sets.every((part) => edgeSetRequest(part).ok),
      edges: wires.length,
      once: new Set(wires).size,
      most: Math.max(...sets.map(({ edges }) => edges.length)) <= 2_000,
    }).toEqual({
      parts: ["#1/8", "#2/8", "#3/8", "#4/8", "#5/8", "#6/8", "#7/8", "#8/8"],
      fit: true,
      edges: 3_540,
      once: 3_540,
      most: true,
    });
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
            subject_ref: `re-cinq/lore:${SPEC}#s:${STATEMENT_KEY}`,
            object_ref: TEST_REF,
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
