import { describe, it, expect } from "vitest";
import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import type { UtopiaGraphReads } from "../../../outbound/utopia/utopia-graph-reads.js";
import { compareReport, compareSpecs } from "./compare-run.js";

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

const READS: UtopiaGraphReads = {
  ontology: async () => ({
    entityTypes: [{ id: "type-stmt", key: "statement", label: "Statement" }],
    relationTypes: [
      { id: "rel-vb", key: "validated_by", label: "validated_by" },
    ],
  }),
  entitiesByName: async () => [],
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
        documentIds: [],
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
};

const run = () =>
  compareSpecs(
    {
      reads: READS,
      dgraphDocument: async (path) => (path === SPEC ? DOCUMENT : null),
    },
    { repo: "re-cinq/lore", kbId: "kb-1", specs: [SPEC, "specs/gone/spec.md"] },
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
