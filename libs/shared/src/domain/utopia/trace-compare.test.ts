import { describe, it, expect } from "vitest";
import type {
  TraceDocument,
  TraceStatement,
} from "../spec-trace/assemble-trace-document.js";
import {
  compareSpec,
  dgraphSpecTrace,
  statementOrdinalOf,
  testKeyOfEntity,
  type SpecTrace,
} from "./trace-compare.js";

const PATH = "specs/utopia-graph-mirror/spec.md";

const TEST_PATH = "libs/shared/src/outbound/utopia/utopia-reads.test.ts";

function statement(
  ordinal: number,
  state: TraceStatement["state"],
  titles: string[] = [],
): TraceStatement {
  return {
    uid: `0x${ordinal}`,
    ordinal,
    text: `Statement ${ordinal}.`,
    state,
    links: titles.map((title) => ({
      kind: "test",
      label: "utopia-reads.test.ts",
      path: TEST_PATH,
      detail: title,
    })),
  };
}

const DOCUMENT: TraceDocument = {
  filePath: PATH,
  title: "Mirror",
  description: "",
  sections: [],
  statements: [
    statement(1, "tested", ["Returns null  on a 404"]),
    statement(2, "untested"),
    statement(3, "narrative"),
  ],
  coverage: { testable: 2, covered: 1, untestable: 1, ratio: 0.5 },
};

const UTOPIA_AGREEING: SpecTrace = {
  statements: [
    {
      ordinal: 1,
      tests: [`${TEST_PATH}::returns null on a 404`],
      violated: false,
    },
    { ordinal: 2, tests: [], violated: false },
    { ordinal: 3, tests: [], violated: false },
  ],
  untested: [2, 3],
};

describe("dgraphSpecTrace", () => {
  it("reads the untested and narrative ordinals and each statement's tests as lower-cased path::title keys", () => {
    expect(dgraphSpecTrace(DOCUMENT)).toEqual({
      statements: [
        {
          ordinal: 1,
          tests: [`${TEST_PATH}::returns null on a 404`],
          violated: false,
        },
        { ordinal: 2, tests: [], violated: false },
        { ordinal: 3, tests: [], violated: false },
      ],
      untested: [2],
      narrative: [3],
    });
  });
});

describe("compareSpec", () => {
  it("agrees when Utopia lists the untested statement 2 and the narrative statement 3 as lacking validated_by", () => {
    const comparison = compareSpec(
      PATH,
      dgraphSpecTrace(DOCUMENT),
      UTOPIA_AGREEING,
    );

    expect({
      matches: comparison.matches,
      onlyUtopia: comparison.untested.onlyUtopia,
      narrative: comparison.narrativeInUtopia,
    }).toEqual({ matches: true, onlyUtopia: [3], narrative: [3] });
  });

  it("differs when Utopia misses statement 2's absence of a test and links another test to statement 1", () => {
    const comparison = compareSpec(PATH, dgraphSpecTrace(DOCUMENT), {
      statements: [
        { ordinal: 1, tests: [`${TEST_PATH}::posts q`], violated: true },
        { ordinal: 2, tests: [], violated: false },
      ],
      untested: [],
    });

    expect({
      matches: comparison.matches,
      untested: comparison.untested.onlyDgraph,
      links: comparison.links,
    }).toEqual({
      matches: false,
      untested: [2],
      links: [
        {
          ordinal: 1,
          onlyDgraph: [`${TEST_PATH}::returns null on a 404`],
          onlyUtopia: [`${TEST_PATH}::posts q`],
        },
      ],
    });
  });

  it("reports the statement Utopia lacks and the violation only Utopia holds", () => {
    const comparison = compareSpec(PATH, dgraphSpecTrace(DOCUMENT), {
      statements: [
        {
          ordinal: 1,
          tests: [`${TEST_PATH}::returns null on a 404`],
          violated: true,
        },
        { ordinal: 2, tests: [], violated: false },
      ],
      untested: [2],
    });

    expect({
      statements: comparison.statements.onlyDgraph,
      violated: comparison.violated.onlyUtopia,
    }).toEqual({ statements: [3], violated: [1] });
  });
});

describe("statementOrdinalOf", () => {
  it("reads 3 from re-cinq/lore:specs/utopia-graph-mirror/spec.md#s0003 and null for another spec's statement", () => {
    expect([
      statementOrdinalOf("re-cinq/lore", PATH, `re-cinq/lore:${PATH}#s0003`),
      statementOrdinalOf(
        "re-cinq/lore",
        PATH,
        "re-cinq/lore:specs/other/spec.md#s0003",
      ),
    ]).toEqual([3, null]);
  });
});

describe("testKeyOfEntity", () => {
  it("drops the repo prefix of a Test entity's name and folds case and whitespace", () => {
    expect(
      testKeyOfEntity(
        "re-cinq/lore",
        `re-cinq/lore:${TEST_PATH}::Returns  null on a 404`,
      ),
    ).toBe(`${TEST_PATH}::returns null on a 404`);
  });
});
