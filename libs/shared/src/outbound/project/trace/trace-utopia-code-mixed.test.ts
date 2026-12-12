import { describe, it, expect } from "vitest";
import type { TraceStatement } from "../../../domain/spec-trace/assemble-trace-document.js";
import type { CodeReads } from "./trace-utopia-code.js";
import { itemStatementsOfTestFiles } from "./trace-utopia-code-mixed.js";
import type { UtopiaCodeGraph } from "./utopia-code-graph.js";

const REPO = "o/r";

const statement = (uid: string): TraceStatement =>
  ({
    uid,
    ordinal: 1,
    text: `${uid} holds`,
    state: "active",
    links: [{ kind: "test", path: "src/a.test.ts" }],
  }) as unknown as TraceStatement;

const testEntity = (title: string) => ({
  id: title,
  name: `${REPO}:src/a.test.ts::${title}`,
});

function readsOf(): CodeReads {
  const graph = {
    repo: REPO,
    pathOf: (name: string) => name.slice(REPO.length + 1),
    entities: async () => [{ id: "file", name: `${REPO}:src/a.test.ts` }],
    testNames: async () => [testEntity("stays").name],
    testLines: async () => [],
    neighbours: async () => [testEntity("stays"), testEntity("gone")],
    neighboursOf: async (ids: string[], predicate: string) =>
      new Map(
        predicate === "validated_by"
          ? ids.map((id) => [id, [{ id: `s-${id}`, name: `FR-${id}` }]])
          : [],
      ),
  } as unknown as UtopiaCodeGraph;

  return {
    graph,
    statement: async (name: string) => statement(name),
  } as CodeReads;
}

describe("the covered part with covering test files from edges and outcomes from the items", () => {
  it("passes over a test its file no longer has, though the graph still holds its facts, and keeps one its runner gave no lines", async () => {
    const found = await itemStatementsOfTestFiles(readsOf(), ["src/a.test.ts"]);

    expect(found).toEqual([{ text: "FR-stays holds", via: "covered" }]);
  });
});
