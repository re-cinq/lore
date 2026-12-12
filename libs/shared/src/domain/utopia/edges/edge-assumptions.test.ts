import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EDGE_RELATIONS, NODE_LEVEL, edgeNodes } from "./edge-assumptions.js";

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
      },
      test: {
        end: { name: "re-cinq/lore:src/a.test.ts", kind: "SourceFile" },
        lines: [4, 9],
      },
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
