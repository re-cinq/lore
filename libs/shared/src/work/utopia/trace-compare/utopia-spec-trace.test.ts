import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  parseEntityDetail,
  parseInstancePage,
  parseOntology,
  type EntityFact,
  type StoredDocument,
} from "../../../domain/utopia/read-shapes.js";
import {
  statementIndexOf,
  utopiaSpecTrace,
  type SpecTraceReads,
} from "./utopia-spec-trace.js";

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
    documentIds: [`d-${value}`],
  };
}

const LIVE_ITEMS: Record<string, string> = {
  [`stmt:${SPEC}#s:fr1`]: "d-1",
  [`stmt:${SPEC}#s:3f7067d9`]: "d-2",
  [`stmt:${SPEC}#s:fr4`]: "d-4",
};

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
): SpecTraceReads {
  return {
    documentByExternalId: async (_kb, _source, externalId) => {
      const id = LIVE_ITEMS[externalId];

      return id ? stored(id, externalId) : null;
    },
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
    entitiesContaining: async () => [],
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
    neighbours: async () => null,
  };
}

describe("utopiaSpecTrace", () => {
  it("reads the spec's three statements by their ordinal attributes, 2 and 4 lacking validated_by, 1 validated and 4 violated by counts rounds, leaving out the old #s0003 and the closed #s:0a1b2c3d", async () => {
    const reads = fakeReads("Statement");
    const index = await statementIndexOf(reads, "kb-1");

    expect(
      await utopiaSpecTrace(
        reads,
        { kbId: "kb-1", repo: "re-cinq/lore", path: SPEC, sourceId: "src-tc" },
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
      unstated: 0,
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

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../domain/utopia/fixtures/${name}`, import.meta.url),
      "utf-8",
    ),
  );

const GONE = "specs/gone/spec.md";

const TOMBSTONED = fixture("statements-of-a-tombstoned-spec.json") as {
  instances: unknown;
  missing_validated_by: unknown;
  details: Record<string, unknown>;
};

const LIVE_GONE: Record<string, string> = {
  [`stmt:${GONE}#s:fr1`]: "01a2185d-a6c8-73c3-b28f-b3c42ca9b716",
  [`stmt:${GONE}#s:fr2`]: "01a2185d-a6d0-7df1-beaa-8fc8a6e3b734",
};

async function goneSpecTrace(reads: SpecTraceReads) {
  const scope = { kbId: "kb-1", repo: "re-cinq/lore", path: GONE };

  return utopiaSpecTrace(
    reads,
    { ...scope, sourceId: "src-tc" },
    await statementIndexOf(reads, "kb-1"),
  );
}

function tombstonedSpecReads(
  liveItems: Record<string, string>,
): SpecTraceReads {
  return {
    ontology: async () => parseOntology(fixture("ontology.json")),
    entitiesByName: async () => [],
    entitiesContaining: async () => [],
    entityDetail: async (_kb, id) => parseEntityDetail(TOMBSTONED.details[id]),
    instancesOf: async (_kb, _type, missing) =>
      parseInstancePage(
        missing ? TOMBSTONED.missing_validated_by : TOMBSTONED.instances,
      ),
    neighbourhood: async () => ({ nodes: [], edges: [] }),
    neighbours: async () => null,
    documentByExternalId: async (_kb, _source, externalId) => {
      const id = liveItems[externalId];

      return id ? stored(id, externalId) : null;
    },
  };
}

describe("utopiaSpecTrace of a deleted spec", () => {
  it("leaves out both statements of the deleted spec gone, which Utopia still lists with every fact standing until the sweep, once their stmt: items read back as tombstoned", async () => {
    expect(await goneSpecTrace(tombstonedSpecReads({}))).toEqual({
      statements: [],
      untested: [],
      unstated: 2,
    });
  });

  it("reads the same two statements of the spec gone, 1 lacking validated_by, while their stmt: items read back live as the documents their facts stand on", async () => {
    expect(await goneSpecTrace(tombstonedSpecReads(LIVE_GONE))).toEqual({
      statements: [
        { ordinal: 0, tests: ["src/a.test.ts::checks reads"], violated: false },
        { ordinal: 1, tests: [], violated: false },
      ],
      untested: [1],
      unstated: 0,
    });
  });

  it("reads both statements of the spec gone by their stmt: items #s:fr1 and #s:fr2 when Utopia answers their names upper-cased as RE-CINQ/LORE:…#S:FR1", async () => {
    const trace = await goneSpecTrace(shouted(tombstonedSpecReads(LIVE_GONE)));

    expect(trace.statements.map((s) => s.ordinal)).toEqual([0, 1]);
  });
});

function shouted(reads: SpecTraceReads): SpecTraceReads {
  return {
    ...reads,
    instancesOf: async (...asked) => {
      const page = await reads.instancesOf(...asked);
      const entities = page.entities.map((e) => ({
        ...e,
        name: e.name.toUpperCase(),
      }));

      return { ...page, entities };
    },
  };
}

function stored(id: string, externalId: string): StoredDocument {
  return {
    id,
    externalId,
    filename: externalId,
    status: "ready",
    docTime: null,
    version: 1,
    content: "{}",
  };
}
