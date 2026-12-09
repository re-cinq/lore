import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  docPathOf,
  ontologyTypeOf,
  parseEntityDetail,
  parseInstancePage,
  parseNeighbourRows,
  parseNeighbourhood,
  parseOntology,
  parseSearchPage,
  parseStoredDocument,
} from "./read-shapes.js";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf-8");

describe("parseSearchPage", () => {
  it("parses a scored search page into hits with source_id and external_id, null ranks kept as null", () => {
    const page = parseSearchPage(JSON.parse(fixture("search-page.json")));

    expect(page).toEqual({
      hits: [
        {
          chunkId: "0b7e3c1a-2f4d-4c8e-9a51-6d2f0e8b7c11",
          documentId: "5c9d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e22",
          seq: 0,
          text: '{\n  "external_id": "stmt:specs/utopia-graph-mirror/spec.md#0003.2"\n}',
          filename: "stmt:specs/utopia-graph-mirror/spec.md#0003.2",
          sourceId: "9e8d7c6b-5a49-4382-b1a0-f9e8d7c6b533",
          externalId: "stmt:specs/utopia-graph-mirror/spec.md#0003.2",
          score: 0.0325,
          bm25Rank: 1,
          vectorRank: null,
        },
        {
          chunkId: "1c8f4d2b-3e5a-4d9f-8b62-7e3f1a9c8d44",
          documentId: "6dae2f30-4b5c-4d6e-9f70-8b9cad1e2f55",
          seq: 4,
          text: "Retention notes uploaded by hand",
          filename: "retention.md",
          sourceId: null,
          externalId: null,
          score: 0.0161,
          bm25Rank: null,
          vectorRank: 2,
        },
      ],
      hasMore: true,
      vectorUsed: true,
    });
  });
});

describe("parseStoredDocument", () => {
  it("reads stmt:specs/utopia-graph-mirror/spec.md#0003 at version 2 with its content from a response without missing_since", () => {
    expect(
      parseStoredDocument(JSON.parse(fixture("stored-document.json"))),
    ).toEqual({
      id: "5c9d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e22",
      externalId: "stmt:specs/utopia-graph-mirror/spec.md#0003",
      filename: "stmt:specs/utopia-graph-mirror/spec.md#0003",
      status: "ready",
      docTime: "2026-10-15T10:00:00Z",
      version: 2,
      content:
        '{\n  "external_id": "stmt:specs/utopia-graph-mirror/spec.md#0003"\n}',
    });
  });
});

describe("docPathOf", () => {
  it("returns the ADR path for doc:adrs/ADR-052-x.md", () => {
    expect(docPathOf("doc:adrs/ADR-052-x.md")).toBe("adrs/ADR-052-x.md");
  });

  it("returns null for stmt:, commit: and page: ids, which are no pushed document of a file", () => {
    expect([
      docPathOf("stmt:specs/utopia-graph-mirror/spec.md#0003"),
      docPathOf("commit:7b89df02"),
      docPathOf("page:wiki/home.md"),
    ]).toEqual([null, null, null]);
  });
});

describe("parseOntology", () => {
  it("resolves Statement, CodeDefinition and validated_by to their type ids by label or snake_case key", () => {
    const ontology = parseOntology(JSON.parse(fixture("ontology.json")));

    expect([
      ontologyTypeOf(ontology.entityTypes, "Statement")?.key,
      ontologyTypeOf(ontology.entityTypes, "code_definition")?.label,
      ontologyTypeOf(ontology.relationTypes, "validated_by")?.id,
    ]).toEqual([
      "statement",
      "CodeDefinition",
      "7a3e0000-0000-4000-8000-00000000000b",
    ]);
  });

  it("returns null for a class the base does not declare", () => {
    const ontology = parseOntology(JSON.parse(fixture("ontology.json")));

    expect(ontologyTypeOf(ontology.entityTypes, "Floor")).toBe(null);
  });
});

describe("parseEntityDetail", () => {
  it("reads the statement's validated_by fact out to its test with the label statement qualifier", () => {
    const detail = parseEntityDetail(JSON.parse(fixture("entity-detail.json")));

    expect(
      detail.facts.find((fact) => fact.predicate === "validated_by"),
    ).toEqual({
      id: "7a3e0000-0000-4000-8000-000000000192",
      direction: "out",
      predicate: "validated_by",
      otherId: "7a3e0000-0000-4000-8000-0000000000c8",
      otherName:
        "re-cinq/lore:libs/shared/src/outbound/utopia/utopia-reads.test.ts::returns null on a 404 from by-external-id",
      otherType: "Test",
      value: null,
      recordedAt: "2026-11-20T09:14:07.311Z",
      documentIds: ["7a3e0000-0000-4000-8000-000000000384"],
      qualifiers: [
        {
          key: "label",
          value: { value: "returns null on a 404 from by-external-id" },
          entityName: null,
        },
      ],
    });
  });

  it("keeps the entity's name and type and an attribute fact's value", () => {
    const detail = parseEntityDetail(JSON.parse(fixture("entity-detail.json")));

    expect({
      name: detail.entity.name,
      type: detail.entity.typeKey,
      line: detail.facts.find((fact) => fact.predicate === "line_start")?.value,
    }).toEqual({
      name: "re-cinq/lore:specs/utopia-graph-mirror/spec.md#s0003",
      type: "statement",
      line: { value: "155" },
    });
  });
});

describe("parseInstancePage", () => {
  it("reads 100 instances of a total of 103 and the validated_by relation they lack", () => {
    const page = parseInstancePage(
      JSON.parse(
        fixture("instances-statement-missing-validated-by-page-0.json"),
      ),
    );

    expect({
      count: page.entities.length,
      total: page.total,
      missing: page.missing,
    }).toEqual({
      count: 100,
      total: 103,
      missing: {
        relationTypeId: "7a3e0000-0000-4000-8000-00000000000b",
        phrases: ["validated_by", "validated by"],
      },
    });
  });

  it("reads missing as null when the list asked for no relation", () => {
    expect(parseInstancePage({ entities: [], total: 0 }).missing).toBe(null);
  });
});

describe("parseNeighbourhood", () => {
  it("reads the section, statement and test nodes and the validated_by edge with its qualifier", () => {
    const around = parseNeighbourhood(
      JSON.parse(fixture("neighbourhood.json")),
    );

    expect({
      nodes: around.nodes.map((node) => node.typeKey),
      edges: around.edges.map((edge) => [
        edge.predicate,
        edge.qualifiers.length,
      ]),
    }).toEqual({
      nodes: ["statement", "section", "test"],
      edges: [
        ["contains", 0],
        ["validated_by", 1],
      ],
    });
  });
});

describe("parseNeighbourRows", () => {
  it("reads a row per asked entity and neighbour, a name Utopia does not hold as empty", () => {
    expect(
      parseNeighbourRows({
        neighbours: [
          {
            entity_id: "file-1",
            id: "test-1",
            name: "o/r:src/a.test.ts::adds",
          },
          { entity_id: "file-1", id: "test-2", name: null },
        ],
      }),
    ).toEqual([
      { entityId: "file-1", id: "test-1", name: "o/r:src/a.test.ts::adds" },
      { entityId: "file-1", id: "test-2", name: "" },
    ]);
  });

  it("throws on an answer without a neighbours list", () => {
    expect(() => parseNeighbourRows({ entities: [] })).toThrow(/neighbours/);
  });
});
