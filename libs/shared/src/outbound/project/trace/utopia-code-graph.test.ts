import { describe, it, expect } from "vitest";
import { UtopiaCodeGraph } from "./utopia-code-graph.js";

const node = (id: string, name: string, typeKey: string) => ({
  id,
  name,
  typeKey,
  typeLabel: null,
  degree: 1,
});

const graphOver = (asked: string[]) =>
  new UtopiaCodeGraph(
    "O/R",
    { kbId: "kb-1", sourceId: "src-cov" },
    {
      records: {
        itemIds: async (_repo, key) => {
          asked.push(`ids ${key}`);

          return [`${key}.lines`, key];
        },
      },
      reads: {
        documentByExternalId: async (_kb, _source, id) => {
          asked.push(`item ${id}`);

          return null;
        },
      },
      graph: {
        entitiesByName: async (_kb, name) => {
          asked.push(`name ${name}`);

          return [
            node("d1", "o/r:src/count.ts#count", "code_definition"),
            node("d2", "o/other:src/count.ts#count", "code_definition"),
            node("f1", "o/r:src/count.ts", "source_file"),
          ];
        },
        entitiesContaining: async (_kb, text) => {
          asked.push(`containing ${text}`);

          return [
            node("d1", "o/r:src/count.ts#count", "code_definition"),
            node("d2", "o/other:src/count.ts#count", "code_definition"),
            node("d3", "o/r:src/count.ts#counter", "code_definition"),
            node("d4", "o/r:src/tally.ts#Tally.count", "code_definition"),
            node("t1", "o/r:src/count.test.ts::#count rounds", "test"),
          ];
        },
        entityDetail: async () => null,
      },
    },
  );

describe("UtopiaCodeGraph", () => {
  it("keeps only o/r's CodeDefinition named count, whatever the repo's case, and asks Utopia for the name once", async () => {
    const asked: string[] = [];
    const graph = graphOver(asked);

    expect({
      first: await graph.entities("count", "CodeDefinition"),
      second: await graph.entities("count", "CodeDefinition"),
      asked,
    }).toEqual({
      first: [{ id: "d1", name: "o/r:src/count.ts#count" }],
      second: [{ id: "d1", name: "o/r:src/count.ts#count" }],
      asked: ["name count"],
    });
  });

  it("finds o/r's definitions of count by the canonical names ending in #count, not counter, Tally.count, another repo's or a test, and asks Utopia once", async () => {
    const asked: string[] = [];
    const graph = graphOver(asked);

    expect({
      first: await graph.definitionsOf("count"),
      second: await graph.definitionsOf("count"),
      asked,
    }).toEqual({
      first: [{ id: "d1", name: "o/r:src/count.ts#count" }],
      second: [{ id: "d1", name: "o/r:src/count.ts#count" }],
      asked: ["containing #count"],
    });
  });

  it("reads only the .lines items of src/a.test.ts for its test lines, and once", async () => {
    const asked: string[] = [];
    const graph = graphOver(asked);

    await graph.testLines("src/a.test.ts");
    await graph.testLines("src/a.test.ts");
    expect(asked).toEqual([
      "ids test:src/a.test.ts",
      "item test:src/a.test.ts.lines",
    ]);
  });

  it("names src/count.ts#count the path of o/r:src/count.ts#count, and nothing for another repo's entity", () => {
    const graph = graphOver([]);

    expect([
      graph.pathOf("o/r:src/count.ts#count"),
      graph.pathOf("o/other:src/count.ts"),
    ]).toEqual(["src/count.ts#count", null]);
  });
});
