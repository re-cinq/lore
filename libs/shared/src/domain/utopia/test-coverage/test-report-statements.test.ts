import { describe, it, expect } from "vitest";
import type { TaggedRunResult, TestDescriptor } from "../../test-report.js";
import { statementItems } from "../docs/doc-statements.js";
import {
  attribute,
  fitsOneItem,
  relation,
  type StatementItem,
} from "../statements.js";
import {
  anchoredSpecPaths,
  testReportItems,
  type TestReportInput,
} from "./test-report-statements.js";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BLOB = "https://github.com/re-cinq/lore/blob/HEAD";
const FILE = "re-cinq/lore:src/a.test.ts";
const ROUNDS = "re-cinq/lore:src/a.test.ts::counts rounds";
const STATEMENT = "re-cinq/lore:specs/a/spec.md#s:fr3";

const SPEC_A = [
  "## Rounds",
  "",
  "- FR1 — Rounds start at one.",
  "- FR2 — Rounds end at ten.",
  "- FR3 — Rounds are counted.",
  "",
].join("\n");

const SPECS: ReadonlyMap<string, string> = new Map([
  ["specs/a/spec.md", SPEC_A],
  ["specs/b/spec.md", "## B\n\n- FR7 — B starts.\n- FR8 — B ends.\n"],
]);

const ROUNDS_TEST: TestDescriptor = {
  id: "src/a.test.ts::counts rounds",
  name: "counts rounds",
  file: "src/a.test.ts",
  startLine: 4,
  endLine: 9,
  spec: "specs/a/spec.md#2",
};

const RUNNER = "re-cinq/lore:src/runner.ts";

const build = (
  tests: TestDescriptor[],
  results: TaggedRunResult[] = [],
  definitions: TestReportInput["definitions"] = new Map(),
) => buildAll(tests, results, definitions).filter((part) => !isLines(part));

const coveringRunner = (shift: number) =>
  build(
    [ROUNDS_TEST],
    passing([
      { file: "src/runner.ts", startLine: 40 + shift, endLine: 55 + shift },
    ]),
    new Map([
      [
        "src/runner.ts",
        [{ symbol: "step", start: 38 + shift, end: 60 + shift }],
      ],
    ]),
  );

const passing = (
  covered: TaggedRunResult["covered"] = [],
): TaggedRunResult[] => [{ id: ROUNDS_TEST.id, passed: true, covered }];

const failing: TaggedRunResult[] = [
  { id: ROUNDS_TEST.id, passed: false, covered: [] },
];

const coveringFiles = (count: number): TaggedRunResult["covered"] =>
  Array.from({ length: count }, (_, index) => ({
    file: `libs/shared/src/module-${index}/module-${index}.ts`,
    startLine: 1,
    endLine: 40,
  }));

const relationsOf = (pushed: StatementItem[], phrase: string) =>
  pushed.flatMap((part) => part.s.filter((row) => row[2] === phrase));

describe("testReportItems", () => {
  it("returns one item test:src/a.test.ts#1e7912b3 per test with the file head, contains, title, known_as, path, anchor_hash, a permalink with no line anchor and outcome", () => {
    const pushed = build(
      [
        { ...ROUNDS_TEST, spec: undefined, anchorHash: "1e7912b3" },
        {
          id: "t2",
          name: "stops twice",
          file: "src/a.test.ts",
          startLine: 12,
          anchorHash: "359f8b28",
        },
      ],
      [
        { id: ROUNDS_TEST.id, passed: true, covered: [] },
        { id: "t2", passed: false, covered: [] },
      ],
    );
    const stops = "re-cinq/lore:src/a.test.ts::stops twice";
    const head = [
      ["re-cinq/lore", "Repository", true],
      [FILE, "SourceFile", true],
    ];
    const fileRows = [
      relation("re-cinq/lore", "contains", FILE),
      attribute(FILE, "path", "src/a.test.ts"),
      attribute(FILE, "known_as", "a.test.ts"),
      attribute(FILE, "known_as", "src/a.test.ts"),
    ];

    expect(pushed).toEqual([
      {
        externalId: "test:src/a.test.ts#1e7912b3",
        e: [...head, [ROUNDS, "Test", true]],
        s: [
          ...fileRows,
          relation(FILE, "contains", ROUNDS),
          attribute(ROUNDS, "title", "counts rounds"),
          attribute(ROUNDS, "known_as", "counts rounds"),
          attribute(ROUNDS, "path", "src/a.test.ts"),
          attribute(ROUNDS, "anchor_hash", "1e7912b3"),
          attribute(ROUNDS, "permalink", `${BLOB}/src/a.test.ts`),
          attribute(ROUNDS, "outcome", "passed"),
        ],
      },
      {
        externalId: "test:src/a.test.ts#359f8b28",
        e: [...head, [stops, "Test", true]],
        s: [
          ...fileRows,
          relation(FILE, "contains", stops),
          attribute(stops, "title", "stops twice"),
          attribute(stops, "known_as", "stops twice"),
          attribute(stops, "path", "src/a.test.ts"),
          attribute(stops, "anchor_hash", "359f8b28"),
          attribute(stops, "permalink", `${BLOB}/src/a.test.ts`),
          attribute(stops, "outcome", "failed"),
        ],
      },
    ]);
  });

  it("returns equal items for counts rounds at lines 4-9 and at lines 30-35", () => {
    const at = (startLine: number, endLine: number) =>
      build([{ ...ROUNDS_TEST, anchorHash: "1e7912b3", startLine, endLine }]);

    expect(at(30, 35)).toEqual(at(4, 9));
  });

  it("covers src/a.ts once, with no lines qualifier, when it has no known definitions, and adds no path or known_as rows for it", () => {
    const pushed = build(
      [ROUNDS_TEST],
      passing([
        { file: "src/a.ts", startLine: 6, endLine: 9 },
        { file: "src/a.ts", startLine: 3, endLine: 5 },
      ]),
    );
    const source = "re-cinq/lore:src/a.ts";

    expect({
      covers: relationsOf(pushed, "covers"),
      rows: pushed[0].s.filter((row) => row[1] === source),
      entity: pushed[0].e.filter(([name]) => name === source),
    }).toEqual({
      covers: [relation(ROUNDS, "covers", source)],
      rows: [],
      entity: [[source, "SourceFile", true]],
    });
  });

  it("covers runner.ts#step, which src/runner.ts defines, for lines 40-55 inside step at 38-60", () => {
    const pushed = coveringRunner(0);

    expect({
      covers: relationsOf(pushed, "covers"),
      defines: relationsOf(pushed, "defines"),
      entities: pushed[0].e.filter(([name]) => name.startsWith(RUNNER)),
    }).toEqual({
      covers: [relation(ROUNDS, "covers", `${RUNNER}#step`)],
      defines: [relation(RUNNER, "defines", `${RUNNER}#step`)],
      entities: [
        [RUNNER, "SourceFile", true],
        [`${RUNNER}#step`, "CodeDefinition", true],
      ],
    });
  });

  it("returns equal items when step and its covered lines move down 5 lines", () => {
    expect(coveringRunner(5)).toEqual(coveringRunner(0));
  });

  it("covers Runner.advance, not the class Runner around it, for lines 12-14 inside advance at 10-20", () => {
    const pushed = build(
      [ROUNDS_TEST],
      passing([{ file: "src/runner.ts", startLine: 12, endLine: 14 }]),
      new Map([
        [
          "src/runner.ts",
          [
            { symbol: "Runner", start: 1, end: 30 },
            { symbol: "Runner.advance", start: 10, end: 20 },
          ],
        ],
      ]),
    );

    expect(relationsOf(pushed, "covers")).toEqual([
      relation(ROUNDS, "covers", `${RUNNER}#Runner.advance`),
    ]);
  });

  it("covers the file src/runner.ts for lines 1-3 outside every definition, beside step for lines 40-55", () => {
    const pushed = build(
      [ROUNDS_TEST],
      passing([
        { file: "src/runner.ts", startLine: 1, endLine: 3 },
        { file: "src/runner.ts", startLine: 40, endLine: 55 },
      ]),
      new Map([["src/runner.ts", [{ symbol: "step", start: 38, end: 60 }]]]),
    );

    expect(relationsOf(pushed, "covers")).toEqual([
      relation(ROUNDS, "covers", RUNNER),
      relation(ROUNDS, "covers", `${RUNNER}#step`),
    ]);
  });

  it("splits a test covering 400 files into #hash, #hash.5 and #hash.3, each repeating the test and its outcome and each within the push limits", () => {
    const pushed = build([ROUNDS_TEST], passing(coveringFiles(400)));

    expect({
      ids: pushed.map((part) => part.externalId),
      fits: pushed.map(fitsOneItem),
      tests: pushed.map((part) => part.e.filter(([name]) => name === ROUNDS)),
      outcomes: pushed.map((part) => relationsOf([part], "outcome")),
      covers: relationsOf(pushed, "covers").length,
    }).toEqual({
      ids: [
        "test:src/a.test.ts#483b3bb1",
        "test:src/a.test.ts#483b3bb1.5",
        "test:src/a.test.ts#483b3bb1.3",
      ],
      fits: [true, true, true],
      tests: pushed.map(() => [[ROUNDS, "Test", true]]),
      outcomes: pushed.map(() => [attribute(ROUNDS, "outcome", "passed")]),
      covers: 400,
    });
  });

  it("returns known_as counts rounds for the test and a.test.ts and src/a.test.ts for its file", () => {
    const pushed = build([{ ...ROUNDS_TEST, spec: undefined }]);

    expect(relationsOf(pushed, "known_as")).toEqual([
      attribute(FILE, "known_as", "a.test.ts"),
      attribute(FILE, "known_as", "src/a.test.ts"),
      attribute(ROUNDS, "known_as", "counts rounds"),
    ]);
  });

  it("returns anchor_hash a3f9c1d2 for a test whose descriptor carries it, and none for one that does not", () => {
    const hashed = build([{ ...ROUNDS_TEST, anchorHash: "a3f9c1d2" }]);
    const plain = build([ROUNDS_TEST]);

    expect([
      relationsOf(hashed, "anchor_hash"),
      relationsOf(plain, "anchor_hash"),
    ]).toEqual([[attribute(ROUNDS, "anchor_hash", "a3f9c1d2")], []]);
  });

  it("names a test with no anchorHash by the hash of its title", () => {
    const pushed = build([ROUNDS_TEST]);

    expect({
      ids: pushed.map((part) => part.externalId),
      anchorHashes: relationsOf(pushed, "anchor_hash"),
    }).toEqual({ ids: ["test:src/a.test.ts#483b3bb1"], anchorHashes: [] });
  });

  it("names a test whose title is too short to hash by its first line", () => {
    const pushed = build([
      { id: "t2", name: "stops", file: "src/a.test.ts", startLine: 12 },
    ]);

    expect(pushed.map((part) => part.externalId)).toEqual([
      "test:src/a.test.ts#l12",
    ]);
  });

  it("merges two descriptors sharing one anchor hash into one item that is known as both titles and is failed when either failed", () => {
    const rows = ["row 1 of 2", "row 2 of 2"].map((row) => ({
      ...ROUNDS_TEST,
      id: `src/a.test.ts::${row}`,
      name: row,
      anchorHash: "a3f9c1d2",
      spec: undefined,
    }));
    const pushed = build(rows, [
      { id: rows[0].id, passed: true, covered: [] },
      { id: rows[1].id, passed: false, covered: [] },
    ]);
    const test = "re-cinq/lore:src/a.test.ts::row 1 of 2";

    expect({
      ids: pushed.map((part) => part.externalId),
      tests: pushed[0].e.filter(([, kind]) => kind === "Test"),
      titles: relationsOf(pushed, "title"),
      knownAs: relationsOf(pushed, "known_as").filter((row) => row[1] === test),
      outcome: relationsOf(pushed, "outcome"),
    }).toEqual({
      ids: ["test:src/a.test.ts#a3f9c1d2"],
      tests: [[test, "Test", true]],
      titles: [attribute(test, "title", "row 1 of 2")],
      knownAs: [
        attribute(test, "known_as", "row 1 of 2"),
        attribute(test, "known_as", "row 2 of 2"),
      ],
      outcome: [attribute(test, "outcome", "failed")],
    });
  });

  it("pushes a test with no result with neither outcome nor validated_by", () => {
    const pushed = build([ROUNDS_TEST]);

    expect(
      ["outcome", "validated_by", "violated_by"].flatMap((phrase) =>
        relationsOf(pushed, phrase),
      ),
    ).toEqual([]);
  });

  it("returns validated_by for the anchored statement when the anchored test passed", () => {
    const pushed = build([ROUNDS_TEST], passing());

    expect({
      outcome: relationsOf(pushed, "outcome"),
      validated: relationsOf(pushed, "validated_by"),
      violated: relationsOf(pushed, "violated_by"),
      statements: pushed[0].e.filter(([, kind]) => kind === "Statement"),
    }).toEqual({
      outcome: [attribute(ROUNDS, "outcome", "passed")],
      validated: [relation(STATEMENT, "validated_by", ROUNDS)],
      violated: [],
      statements: [[STATEMENT, "Statement", true]],
    });
  });

  it("returns violated_by and outcome failed when the anchored test failed", () => {
    const pushed = build([ROUNDS_TEST], failing);

    expect({
      validated: relationsOf(pushed, "validated_by"),
      violated: relationsOf(pushed, "violated_by"),
    }).toEqual({
      validated: [],
      violated: [relation(STATEMENT, "violated_by", ROUNDS)],
    });
  });

  it("returns one title and permalink for counts rounds when two describe blocks name a test counts rounds", () => {
    const pushed = build(
      ["specs", "adrs"].map((suite) => ({
        ...ROUNDS_TEST,
        id: `src/a.test.ts::${suite} > counts rounds`,
        name: `${suite} > counts rounds`,
        suite: [suite],
        spec: undefined,
      })),
    );

    expect({
      ids: pushed.map((part) => part.externalId),
      titles: relationsOf(pushed, "title"),
      permalinks: relationsOf(pushed, "permalink"),
    }).toEqual({
      ids: ["test:src/a.test.ts#483b3bb1"],
      titles: [attribute(ROUNDS, "title", "counts rounds")],
      permalinks: [attribute(ROUNDS, "permalink", `${BLOB}/src/a.test.ts`)],
    });
  });

  it("returns no covers when the result's covered is null", () => {
    expect(relationsOf(build([ROUNDS_TEST], passing(null)), "covers")).toEqual(
      [],
    );
  });

  it("returns one relation per anchor when a descriptor names two statements", () => {
    const pushed = build(
      [{ ...ROUNDS_TEST, spec: ["specs/a/spec.md#2", "specs/b/spec.md#1"] }],
      passing(),
    );

    expect(relationsOf(pushed, "validated_by")).toEqual([
      relation(STATEMENT, "validated_by", ROUNDS),
      relation("re-cinq/lore:specs/b/spec.md#s:fr8", "validated_by", ROUNDS),
    ]);
  });

  it("names the statement and test exactly as the doc mirror names them", () => {
    const spec = [
      "## Rounds",
      "",
      "- FR1 — Rounds are counted. ([validated by counts rounds](../../src/a.test.ts#L4))",
      "",
    ].join("\n");
    const doc = statementItems({
      repo: "re-cinq/lore",
      path: "specs/a/spec.md",
      content: spec,
      commit: COMMIT,
      kind: "spec",
    });
    const run = buildAll(
      [
        {
          ...ROUNDS_TEST,
          name: "testReportItems > counts rounds",
          suite: ["testReportItems"],
          spec: "specs/a/spec.md#0",
        },
      ],
      passing(),
      new Map(),
      new Map([["specs/a/spec.md", spec]]),
    );

    expect(relationsOf(run, "validated_by")).toEqual(
      relationsOf(doc, "validated_by"),
    );
  });

  it("links FR3 by the anchor specs/a/spec.md#3 once FR0 is inserted above FR1, as specs/a/spec.md#2 linked it before", () => {
    const inserted = SPEC_A.replace(
      "- FR1",
      "- FR0 — Rounds are set up.\n- FR1",
    );
    const run = buildAll(
      [{ ...ROUNDS_TEST, spec: "specs/a/spec.md#3" }],
      passing(),
      new Map(),
      new Map([["specs/a/spec.md", inserted]]),
    );

    expect(relationsOf(run, "validated_by")).toEqual(
      relationsOf(build([ROUNDS_TEST], passing()), "validated_by"),
    );
    expect(relationsOf(run, "validated_by")).toEqual([
      relation(STATEMENT, "validated_by", ROUNDS),
    ]);
  });

  it("links nothing for an anchor into a spec the report's commit does not hold, nor for one past the spec's last statement", () => {
    const pushed = build(
      [{ ...ROUNDS_TEST, spec: ["specs/gone/spec.md#0", "specs/a/spec.md#9"] }],
      passing(),
    );

    expect({
      validated: relationsOf(pushed, "validated_by"),
      statements: pushed[0].e.filter(([, kind]) => kind === "Statement"),
    }).toEqual({ validated: [], statements: [] });
  });
});

describe("anchoredSpecPaths", () => {
  it("returns specs/a/spec.md and specs/b/spec.md once each for three anchors and a test with none", () => {
    expect(
      anchoredSpecPaths([
        ROUNDS_TEST,
        { ...ROUNDS_TEST, spec: ["specs/b/spec.md#1", "specs/a/spec.md#0"] },
        { ...ROUNDS_TEST, spec: undefined },
      ]),
    ).toEqual(["specs/a/spec.md", "specs/b/spec.md"]);
  });
});

describe("testReportItems with titles that differ only by case and whitespace", () => {
  it("returns one item and one Test entity known as both titles for two titles that differ only by case and whitespace", () => {
    const shared = { file: "src/a.test.ts", startLine: 4, endLine: 9 };
    const pushed = build([
      { ...shared, id: "src/a.test.ts::upper", name: "types OLT-1" },
      { ...shared, id: "src/a.test.ts::lower", name: "types   olt-1 " },
    ]);
    const test = "re-cinq/lore:src/a.test.ts::types OLT-1";

    expect({
      ids: pushed.map((part) => part.externalId),
      tests: pushed[0].e.filter(([, kind]) => kind === "Test"),
      titles: relationsOf(pushed, "title"),
      knownAs: relationsOf(pushed, "known_as").filter((row) => row[1] === test),
    }).toEqual({
      ids: ["test:src/a.test.ts#7ca40cb1"],
      tests: [[test, "Test", true]],
      titles: [attribute(test, "title", "types OLT-1")],
      knownAs: [
        attribute(test, "known_as", "types OLT-1"),
        attribute(test, "known_as", "types   olt-1 "),
      ],
    });
  });
});

describe("testReportItems lines", () => {
  it("returns test:src/a.test.ts#483b3bb1.lines with line_start 4, line_end 9 and ranges src/runner.ts:40-62 and src/z.ts:3-5 after the test's item", () => {
    const pushed = buildAll(
      [ROUNDS_TEST],
      passing([
        { file: "src/z.ts", startLine: 3, endLine: 5 },
        { file: "src/runner.ts", startLine: 40, endLine: 55 },
        { file: "src/runner.ts", startLine: 56, endLine: 62 },
      ]),
    );

    expect(pushed.slice(1)).toEqual([
      {
        externalId: "test:src/a.test.ts#483b3bb1.lines",
        e: [[ROUNDS, "Test", true]],
        s: [
          attribute(ROUNDS, "line_start", "4"),
          attribute(ROUNDS, "line_end", "9"),
          attribute(ROUNDS, "ranges", "src/runner.ts:40-62"),
          attribute(ROUNDS, "ranges", "src/z.ts:3-5"),
        ],
      },
    ]);
  });

  it("returns equal test and lines items with ranges src/runner.ts#step:2-24 when step and its covered lines move down 5 lines", () => {
    const runnerAt = (shift: number) =>
      buildAll(
        [ROUNDS_TEST],
        passing([
          { file: "src/runner.ts", startLine: 40 + shift, endLine: 62 + shift },
        ]),
        new Map([
          [
            "src/runner.ts",
            [{ symbol: "step", start: 38 + shift, end: 70 + shift }],
          ],
        ]),
      );
    const moved = runnerAt(5);
    const kept = runnerAt(0);

    expect({
      pushed: moved,
      ranges: relationsOf(moved.filter(isLines), "ranges"),
    }).toEqual({
      pushed: kept,
      ranges: [attribute(ROUNDS, "ranges", "src/runner.ts#step:2-24")],
    });
  });

  it("returns ranges src/runner.ts:25-29, src/runner.ts#Runner:0-7,21-30 and src/runner.ts#Runner.step:0-2,11-12 for lines 25-40 and 49-60 with Runner at 30-80 and step at 38-50", () => {
    const pushed = linesOf(
      [ROUNDS_TEST],
      passing([
        { file: "src/runner.ts", startLine: 25, endLine: 40 },
        { file: "src/runner.ts", startLine: 49, endLine: 60 },
      ]),
      new Map([
        [
          "src/runner.ts",
          [
            { symbol: "Runner", start: 30, end: 80 },
            { symbol: "Runner.step", start: 38, end: 50 },
          ],
        ],
      ]),
    );

    expect(relationsOf(pushed, "ranges")).toEqual([
      attribute(ROUNDS, "ranges", "src/runner.ts:25-29"),
      attribute(ROUNDS, "ranges", "src/runner.ts#Runner:0-7,21-30"),
      attribute(ROUNDS, "ranges", "src/runner.ts#Runner.step:0-2,11-12"),
    ]);
  });

  it("returns no lines item for a test the runner gave no line and no covered range", () => {
    const pushed = linesOf(
      [{ ...ROUNDS_TEST, startLine: undefined, endLine: undefined }],
      passing(null),
    );

    expect(pushed).toEqual([]);
  });

  it("splits the ranges of a test covering 400 files into #hash.lines, #hash.lines.5 and #hash.lines.3, each within the push limits", () => {
    const pushed = linesOf([ROUNDS_TEST], passing(coveringFiles(400)));

    expect({
      ids: pushed.map((part) => part.externalId),
      fits: pushed.map(fitsOneItem),
      ranges: relationsOf(pushed, "ranges").length,
    }).toEqual({
      ids: [
        "test:src/a.test.ts#483b3bb1.lines",
        "test:src/a.test.ts#483b3bb1.lines.5",
        "test:src/a.test.ts#483b3bb1.lines.3",
      ],
      fits: [true, true, true],
      ranges: 400,
    });
  });

  it("changes #hash.3 alone of a test's three items when it covers a 401st file", () => {
    const before = build([ROUNDS_TEST], passing(coveringFiles(400)));
    const after = build([ROUNDS_TEST], passing(coveringFiles(401)));

    expect(changedIds(before, after)).toEqual([
      "test:src/a.test.ts#483b3bb1.3",
    ]);
  });

  it("changes #hash.lines.3 alone of a test's three lines items when it covers a 401st file", () => {
    const before = linesOf([ROUNDS_TEST], passing(coveringFiles(400)));
    const after = linesOf([ROUNDS_TEST], passing(coveringFiles(401)));

    expect(changedIds(before, after)).toEqual([
      "test:src/a.test.ts#483b3bb1.lines.3",
    ]);
  });
  it("repeats re-cinq/lore contains src/a.test.ts and the file's path in each of the three items of a test covering 400 files", () => {
    const pushed = build([ROUNDS_TEST], passing(coveringFiles(400)));

    expect(pushed.map((part) => relationsOf([part], "contains")[0])).toEqual(
      pushed.map(() => relation("re-cinq/lore", "contains", FILE)),
    );
    expect(
      pushed.map((part) =>
        part.s.some((row) => row[1] === FILE && row[2] === "path"),
      ),
    ).toEqual([true, true, true]);
  });
});

function changedIds(before: StatementItem[], after: StatementItem[]): string[] {
  const bodyOf = (pushedItems: StatementItem[]) =>
    new Map(
      pushedItems.map((pushedItem) => [
        pushedItem.externalId,
        JSON.stringify(pushedItem),
      ]),
    );
  const [was, now] = [bodyOf(before), bodyOf(after)];

  return [...new Set([...was.keys(), ...now.keys()])].filter(
    (id) => was.get(id) !== now.get(id),
  );
}

function buildAll(
  tests: TestDescriptor[],
  results: TaggedRunResult[] = [],
  definitions: TestReportInput["definitions"] = new Map(),
  specs: TestReportInput["specs"] = SPECS,
): StatementItem[] {
  return testReportItems({
    repo: "re-cinq/lore",
    tests,
    results,
    definitions,
    specs,
  });
}

function isLines(pushed: StatementItem): boolean {
  return /\.lines(\.\d+)?$/.test(pushed.externalId);
}

function linesOf(...args: Parameters<typeof buildAll>): StatementItem[] {
  return buildAll(...args).filter(isLines);
}
