import { describe, it, expect } from "vitest";
import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import {
  compareReport,
  compareSpecs,
  statementsSourceOf,
  type StatementsSource,
} from "./compare-run.js";
import type { SpecTraceReads } from "./utopia-spec-trace.js";

const SPEC = "specs/utopia-graph-mirror/spec.md";

const DOCUMENT: TraceDocument = {
  filePath: SPEC,
  title: "Mirror",
  description: "",
  sections: [],
  statements: [
    { uid: "0x1", ordinal: 1, text: "One.", state: "untested", links: [] },
    { uid: "0x2", ordinal: 2, text: "Two.", state: "untested", links: [] },
  ],
  coverage: { testable: 2, covered: 0, untestable: 0, ratio: 0 },
};

const READS: SpecTraceReads = {
  documentByExternalId: async (_kb, _source, externalId) => ({
    id: "d-fr1",
    externalId,
    filename: externalId,
    status: "ready",
    docTime: null,
    version: 1,
    content: "{}",
  }),
  ontology: async () => ({
    entityTypes: [{ id: "type-stmt", key: "statement", label: "Statement" }],
    relationTypes: [
      { id: "rel-vb", key: "validated_by", label: "validated_by" },
    ],
  }),
  entitiesByName: async () => [],
  entitiesContaining: async () => [],
  entityDetail: async (_kb, id) => ({
    entity: { id, name: id, typeKey: null, typeLabel: null, degree: 1 },
    facts: [
      {
        id: "f-ordinal",
        direction: "out",
        predicate: "ordinal",
        otherId: null,
        otherName: null,
        otherType: null,
        value: { value: "1" },
        recordedAt: "2026-11-26T09:00:00Z",
        documentIds: ["d-fr1"],
        qualifiers: [],
      },
    ],
  }),
  instancesOf: async (_kb, _type, missing) => ({
    entities: [{ id: "s-1", name: `re-cinq/lore:${SPEC}#s:fr1`, factCount: 2 }],
    total: 1,
    missing: missing
      ? { relationTypeId: "rel-vb", phrases: ["validated_by"] }
      : null,
  }),
  neighbourhood: async () => ({ nodes: [], edges: [] }),
  neighbours: async () => null,
};

const GIVEN: StatementsSource = { sourceId: "src-tc", sourceRecorded: false };

const run = (reads: SpecTraceReads = READS, source = GIVEN) =>
  compareSpecs(
    {
      reads,
      dgraphDocument: async (path) => (path === SPEC ? DOCUMENT : null),
    },
    {
      repo: "re-cinq/lore",
      kbId: "kb-1",
      ...source,
      specs: [SPEC, "specs/gone/spec.md"],
    },
  );

describe("compareSpecs", () => {
  it("compares the mirror spec, where Utopia lacks statement 2, and sets aside the spec Dgraph does not hold", async () => {
    const result = await run();

    expect({
      untestedOnlyDgraph: result.specs[0]?.untested.onlyDgraph,
      matches: result.specs[0]?.matches,
      unknownToDgraph: result.unknownToDgraph,
    }).toEqual({
      untestedOnlyDgraph: [2],
      matches: false,
      unknownToDgraph: ["specs/gone/spec.md"],
    });
  });

  it("refuses a source that answers none of the spec's stmt: items, as the docs source does, rather than report the statements deleted", async () => {
    const docsSource = { ...READS, documentByExternalId: async () => null };

    await expect(run(docsSource)).rejects.toThrow(
      "none of the 1 statements Utopia holds for these specs reads back from source src-tc",
    );
  });

  it("does not refuse a given source that answers fr1's stmt: item live beside fr2's gone one, and counts statement 2 out as Utopia holds it deleted", async () => {
    const result = await run(mixedReads());

    expect({
      onlyDgraph: result.specs[0]?.statements.onlyDgraph,
      utopia: result.specs[0]?.statements.utopia,
    }).toEqual({ onlyDgraph: [2], utopia: [1] });
  });

  it("reports statements 1 and 2 only in Dgraph when the source read from Lore's record answers none of the spec's stmt: items, Utopia holding them as deleted", async () => {
    const result = await run(
      { ...READS, documentByExternalId: async () => null },
      { sourceId: "src-tc", sourceRecorded: true },
    );

    expect({
      onlyDgraph: result.specs[0]?.statements.onlyDgraph,
      matches: result.specs[0]?.matches,
    }).toEqual({ onlyDgraph: [1, 2], matches: false });
  });
});

describe("statementsSourceOf", () => {
  const recorded = { source: { kbId: "kb-1", sourceId: "src-tc" } };

  it("takes the test-coverage source Lore records for the repo, also when --source names it, and --source as given without a database", () => {
    expect([
      statementsSourceOf("kb-1", undefined, recorded),
      statementsSourceOf("kb-1", "src-tc", recorded),
      statementsSourceOf("kb-1", "src-given"),
    ]).toEqual([
      { sourceId: "src-tc", sourceRecorded: true },
      { sourceId: "src-tc", sourceRecorded: true },
      { sourceId: "src-given", sourceRecorded: false },
    ]);
  });

  it("refuses a --source other than the recorded one, a record in another base, and a run with neither --source nor a database", () => {
    expect(() => statementsSourceOf("kb-1", "src-docs", recorded)).toThrow(
      "--source src-docs is not the repo's test-coverage source src-tc",
    );
    expect(() => statementsSourceOf("kb-2", undefined, recorded)).toThrow(
      "Lore records the repo's test-coverage source in base kb-1, not kb-2",
    );
    expect(() => statementsSourceOf("kb-1", undefined)).toThrow(
      "pass --source",
    );
  });

  it("refuses a run with a database when Lore records no test-coverage source for the repo, also when --source is given", () => {
    expect(() =>
      statementsSourceOf("kb-1", undefined, { source: null }),
    ).toThrow("Lore records no test-coverage source for the repo");
    expect(() =>
      statementsSourceOf("kb-1", "src-given", { source: null }),
    ).toThrow("Lore records no test-coverage source for the repo");
  });
});

describe("compareReport", () => {
  it("heads the report 0 of 1 specs agree and lists both untested lists and the unmeasured lag", async () => {
    const report = compareReport(await run(), null);

    expect(
      report
        .split("\n")
        .filter((line) => /^(#|- untested|- lacking|Lag)/.test(line)),
    ).toEqual([
      "# Dgraph and Utopia, 0 of 1 specs agree",
      `## ${SPEC}: differs`,
      "- untested, Dgraph: #1, #2",
      "- lacking validated_by, Utopia: #1",
      "- untested differences: only Dgraph #2; narrative in Dgraph: none",
      "Lag: not measured (run with --probe-lag).",
    ]);
  });

  it("states the lag in entity detail when the probe measured it", async () => {
    const report = compareReport(await run(), {
      statement: "lore-lag-probe:x#s0001",
      byNameMs: 30_000,
      inDetailMs: 60_000,
    });

    expect(report.split("\n").at(-1)).toBe(
      "Lag: lore-lag-probe:x#s0001 showed by name after 30000 ms and in entity detail after 60000 ms.",
    );
  });
});

function mixedReads(): SpecTraceReads {
  const ordinals: Record<string, string> = { "s-1": "1", "s-2": "2" };

  return {
    ...READS,
    documentByExternalId: async (kb, source, externalId) =>
      externalId.endsWith("#s:fr1")
        ? READS.documentByExternalId(kb, source, externalId)
        : null,
    entityDetail: async (kb, id) => {
      const detail = await READS.entityDetail(kb, id);
      const value = { value: ordinals[id] ?? "" };

      return (
        detail && {
          ...detail,
          facts: detail.facts.map((f) => ({ ...f, value })),
        }
      );
    },
    instancesOf: async (kb, type, missing) => {
      const listed = await READS.instancesOf(kb, type, missing);
      const fr2 = {
        id: "s-2",
        name: `re-cinq/lore:${SPEC}#s:fr2`,
        factCount: 2,
      };

      return { ...listed, entities: [...listed.entities, fr2], total: 2 };
    },
  };
}
