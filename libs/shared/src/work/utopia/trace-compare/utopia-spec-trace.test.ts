import { describe, it, expect } from "vitest";
import type { EntityFact } from "../../../domain/utopia/read-shapes.js";
import type { UtopiaGraphReads } from "../../../outbound/utopia/utopia-graph-reads.js";
import { statementIndexOf, utopiaSpecTrace } from "./utopia-spec-trace.js";

const SPEC = "specs/utopia-graph-mirror/spec.md";

const TEST = "re-cinq/lore:libs/shared/src/a.test.ts::Counts rounds";

function fact(predicate: string, otherName: string): EntityFact {
  return {
    id: `f-${predicate}`,
    direction: "out",
    predicate,
    otherId: "t-1",
    otherName,
    otherType: "Test",
    value: null,
    recordedAt: "2026-11-20T09:14:07.311Z",
    documentIds: [],
    qualifiers: [],
  };
}

function ordinal(value: string): EntityFact {
  return {
    ...fact("ordinal", ""),
    otherId: null,
    otherName: null,
    otherType: null,
    value: { value },
  };
}

const FACTS: Record<string, EntityFact[]> = {
  "s-1": [ordinal("1"), fact("validated_by", TEST)],
  "s-2": [ordinal("2")],
  "s-4": [ordinal("4"), fact("violated_by", TEST)],
  "s-old": [fact("validated_by", TEST)],
  "s-gone": [],
};

const instance = (id: string, name: string) => ({ id, name, factCount: 1 });

function fakeReads(
  statementClass: string,
  echoedRelation = "rel-vb",
): UtopiaGraphReads {
  return {
    ontology: async () => ({
      entityTypes: [
        {
          id: "type-stmt",
          key: statementClass.toLowerCase(),
          label: statementClass,
        },
      ],
      relationTypes: [
        { id: "rel-vb", key: "validated_by", label: "validated_by" },
      ],
    }),
    entitiesByName: async () => [],
    entityDetail: async (_kb, id) => ({
      entity: {
        id,
        name: id,
        typeKey: "statement",
        typeLabel: "Statement",
        degree: 1,
      },
      facts: FACTS[id] ?? [],
    }),
    instancesOf: async (_kb, _type, missing) => ({
      entities: [
        instance("s-1", `re-cinq/lore:${SPEC}#s:fr1`),
        instance("s-2", `re-cinq/lore:${SPEC}#s:3f7067d9`),
        instance("s-4", `re-cinq/lore:${SPEC}#s:fr4`),
        instance("s-gone", `re-cinq/lore:${SPEC}#s:0a1b2c3d`),
        instance("s-old", `re-cinq/lore:${SPEC}#s0003`),
        instance("s-9", "re-cinq/lore:specs/other/spec.md#s:fr1"),
      ].filter((entity) => !missing || entity.id !== "s-1"),
      total: missing ? 5 : 6,
      missing: missing
        ? { relationTypeId: echoedRelation, phrases: [missing.predicate] }
        : null,
    }),
    neighbourhood: async () => ({ nodes: [], edges: [] }),
  };
}

describe("utopiaSpecTrace", () => {
  it("reads the spec's three statements by their ordinal attributes, 2 and 4 lacking validated_by, 1 validated and 4 violated by counts rounds, leaving out the old #s0003 and the closed #s:0a1b2c3d", async () => {
    const reads = fakeReads("Statement");
    const index = await statementIndexOf(reads, "kb-1");

    expect(
      await utopiaSpecTrace(
        reads,
        { kbId: "kb-1", repo: "re-cinq/lore", path: SPEC },
        index,
      ),
    ).toEqual({
      statements: [
        {
          ordinal: 1,
          tests: ["libs/shared/src/a.test.ts::counts rounds"],
          violated: false,
        },
        { ordinal: 2, tests: [], violated: false },
        { ordinal: 4, tests: [], violated: true },
      ],
      untested: [2, 4],
    });
  });
});

describe("statementIndexOf", () => {
  it("throws when the base declares no Statement class", async () => {
    await expect(statementIndexOf(fakeReads("Floor"), "kb-1")).rejects.toThrow(
      "base kb-1 declares no Statement class",
    );
  });

  it("throws when Utopia does not echo the base's validated_by relation for missing_predicate", async () => {
    await expect(
      statementIndexOf(fakeReads("Statement", "rel-other"), "kb-1"),
    ).rejects.toThrow(
      "base kb-1 did not filter on its validated_by relation rel-vb",
    );
  });
});
