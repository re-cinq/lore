import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import type {
  TraceDocument,
  TraceStatement,
} from "../spec-trace/assemble-trace-document.js";
import {
  compareSpec,
  dgraphSpecTrace,
  statedOrdinalOf,
  statementOrdinalOf,
  testKey,
  testKeyOfEntity,
  type SpecTrace,
} from "./trace-compare.js";
import { parseEntityDetail, type EntityFact } from "./read-shapes.js";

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

const DETAIL = JSON.parse(
  readFileSync(
    new URL("./fixtures/entity-detail.json", import.meta.url),
    "utf-8",
  ),
) as { facts: Array<Record<string, unknown>> };

const LINE_FACT = DETAIL.facts.find(
  (fact) => fact.predicate_key === "line_start",
);

function ordinalFacts(...ordinals: Array<[string, string]>): EntityFact[] {
  return parseEntityDetail({
    ...DETAIL,
    facts: ordinals.map(([value, recordedAt]) => ({
      ...LINE_FACT,
      id: `f-${recordedAt}`,
      predicate_key: "ordinal",
      predicate_label: "ordinal",
      object_value: { value },
      recorded_at: recordedAt,
    })),
  }).facts;
}

describe("statementOrdinalOf", () => {
  it("reads 155 from the entity detail's attribute fact as Utopia answers it, its value wrapped in object_value", () => {
    expect(
      statementOrdinalOf(
        ordinalFacts(["155", LINE_FACT?.recorded_at as string]),
      ),
    ).toBe(155);
  });

  it("reads 7 from the newer of two live ordinal facts, 3 and 7, and null when the entity has no live ordinal", () => {
    expect([
      statementOrdinalOf(
        ordinalFacts(
          ["3", "2026-11-20T09:00:00Z"],
          ["7", "2026-11-26T09:00:00Z"],
        ),
      ),
      statementOrdinalOf([]),
    ]).toEqual([7, null]);
  });
});

describe("statedOrdinalOf", () => {
  it("reads 4 while the statement's item reads back live as the document its ordinal stands on, and null when the item is tombstoned or lives on as another document", () => {
    const facts = ordinalFacts(["4", "2026-11-26T09:00:00Z"]);
    const [itemDocument] = facts[0]?.documentIds ?? [];

    expect([
      statedOrdinalOf(facts, itemDocument ?? ""),
      statedOrdinalOf(facts, null),
      statedOrdinalOf(facts, "7a3e0000-0000-4000-8000-000000000999"),
    ]).toEqual([4, null, null]);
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

  it("drops the repo prefix re-cinq/Lore of a Test entity's name for a comparison asked for as re-cinq/lore", () => {
    expect(
      testKeyOfEntity(
        "re-cinq/lore",
        `re-cinq/Lore:${TEST_PATH}::Returns null on a 404`,
      ),
    ).toBe(`${TEST_PATH}::returns null on a 404`);
  });

  it("keys a Test entity re-cinq/Lore whose test path begins with a blank as Dgraph keys that test", () => {
    expect(
      testKeyOfEntity(
        "re-cinq/lore",
        `re-cinq/Lore: ${TEST_PATH}::Returns null on a 404`,
      ),
    ).toBe(testKey(` ${TEST_PATH}`, "Returns null on a 404"));
  });
});
