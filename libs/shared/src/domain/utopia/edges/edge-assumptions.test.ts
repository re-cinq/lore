import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  EDGE_RELATIONS,
  NODE_LEVEL,
  edgeNodes,
  edgeOf,
} from "./edge-assumptions.js";

import { parseEdgePhases } from "./edge-phases.js";

const ONTOLOGY = readFileSync(
  fileURLToPath(new URL("../../lore-ontology.ttl", import.meta.url)),
  "utf8",
);

const temporalOf = (relation: string) =>
  new RegExp(
    String.raw`lore:${relation} a owl:ObjectProperty ;[\s\S]*?utopia:temporal "(\w+)"`,
  ).exec(ONTOLOGY)?.[1];

const statement = {
  repo: "re-cinq/lore",
  path: "specs/a/spec.md",
  kindWord: "Spec",
  name: "re-cinq/lore:specs/a/spec.md#the-runner-counts",
  lines: [4, 5] as const,
};

describe("the two decisions the edge route waits on", () => {
  it("writes as edges only relations Lore's ontology declares eternal", () => {
    expect(EDGE_RELATIONS.map(temporalOf)).toEqual(
      EDGE_RELATIONS.map(() => "eternal"),
    );
  });

  it("lets only covers, validated_by, violated_by, implemented_by and decided_by move, and refuses contains, defines and references, which stay statements", () => {
    const refused = ["contains", "defines", "references"].map((relation) => {
      try {
        return [...parseEdgePhases(`${relation}:edges`).keys()];
      } catch (error) {
        return (error as Error).message.includes("may not be written as edges");
      }
    });

    expect({ movable: [...EDGE_RELATIONS], refused }).toEqual({
      movable: [
        "covers",
        "validated_by",
        "violated_by",
        "implemented_by",
        "decided_by",
      ],
      refused: [true, true, true],
    });
  });

  it("carries the lines of an ADR's statement on an Adr file end and the lines of code on a SourceFile end at the file-lines level", () => {
    const nodes = edgeNodes();
    const decided = nodes.statement({
      ...statement,
      path: "adrs/ADR-001-ten.md",
      kindWord: "Adr",
    });
    const code = nodes.code({
      repo: "re-cinq/lore",
      path: "src/run.ts",
      symbol: "run",
      lines: [12, 14],
    });

    expect([decided.end, decided.lines, code]).toEqual([
      { name: "re-cinq/lore:adrs/ADR-001-ten.md", kind: "Adr" },
      [4, 5],
      {
        end: { name: "re-cinq/lore:src/run.ts", kind: "SourceFile" },
        lines: [12, 14],
      },
    ]);
  });

  it("joins files with the lines each end relates at the file-lines level, the level agreed", () => {
    const nodes = edgeNodes();

    expect({
      level: NODE_LEVEL,
      statement: nodes.statement(statement),
      test: nodes.test({
        repo: "re-cinq/lore",
        path: "src/a.test.ts",
        title: "counts rounds",
        lines: [4, 9],
      }),
    }).toEqual({
      level: "file-lines",
      statement: {
        end: { name: "re-cinq/lore:specs/a/spec.md", kind: "Spec" },
        lines: [4, 5],
        ref: statement.name,
      },
      test: {
        end: { name: "re-cinq/lore:src/a.test.ts", kind: "SourceFile" },
        lines: [4, 9],
        ref: "re-cinq/lore:src/a.test.ts::counts rounds",
      },
    });
  });

  it("names what each end's lines mean by a reference at the file-lines level: the statement's name, the test's name shortened when over 512 bytes, and the hash a code link cites its line by", () => {
    const nodes = edgeNodes();
    const code = { repo: "re-cinq/lore", path: "src/run.ts" };
    const title = "t".repeat(600);
    const edge = edgeOf(
      nodes.statement(statement),
      "implemented_by",
      nodes.code({ ...code, lines: [3, 3], hash: "1a2b3c4d" }),
    );

    expect({
      edge: [edge.subject_ref, edge.object_ref],
      plain: edgeOf(
        nodes.statement(statement),
        "implemented_by",
        nodes.code(code),
      ).object_ref,
      long: Buffer.byteLength(
        nodes.test({ repo: "re-cinq/lore", path: "src/a.test.ts", title })
          .ref ?? "",
      ),
    }).toEqual({
      edge: [statement.name, "1a2b3c4d"],
      plain: undefined,
      long: 512,
    });
  });

  it("joins statements, tests and definitions without lines at the definitions level", () => {
    const nodes = edgeNodes("definitions");

    expect([
      nodes.statement(statement),
      nodes.test({
        repo: "re-cinq/lore",
        path: "src/a.test.ts",
        title: "counts rounds",
      }),
      nodes.code({
        repo: "re-cinq/lore",
        path: "src/run.ts",
        symbol: "run",
        lines: [3, 3],
      }),
    ]).toEqual([
      { end: { name: statement.name, kind: "Statement" } },
      {
        end: {
          name: "re-cinq/lore:src/a.test.ts::counts rounds",
          kind: "Test",
        },
      },
      { end: { name: "re-cinq/lore:src/run.ts#run", kind: "CodeDefinition" } },
    ]);
  });
});
