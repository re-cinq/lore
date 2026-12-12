import { describe, it, expect } from "vitest";
import type { Requester } from "./utopia-client.js";
import { edgesReader } from "./utopia-edge-reads.js";

const row = (n: number) => ({
  set: `s${n}`,
  subject: { name: `a${n}`, kind: "SourceFile" },
  predicate: "covers",
  object: { name: "f", kind: "SourceFile" },
  subject_lines: null,
  object_lines: [n, n + 1],
});

describe("reading a source's edges by name", () => {
  it("follows next to the last page and asks with the name, a page of 1,000 and after as query parameters", async () => {
    const asked: string[] = [];
    const request = (async (path: string) => {
      asked.push(path);

      return path.includes("after=")
        ? { edges: [row(2)] }
        : { edges: [row(1)], next: "c1" };
    }) as Requester;

    const edges = await edgesReader(request, "t")(
      "kb",
      "src",
      "re-cinq/lore:a b.ts",
    );

    expect({
      asked,
      sets: edges.map((one) => [one.set, one.object_lines]),
    }).toEqual({
      asked: [
        "/kbs/kb/sources/src/edges?name=re-cinq%2Flore%3Aa+b.ts&limit=1000",
        "/kbs/kb/sources/src/edges?name=re-cinq%2Flore%3Aa+b.ts&limit=1000&after=c1",
      ],
      sets: [
        ["s1", [1, 2]],
        ["s2", [2, 3]],
      ],
    });
  });
});
