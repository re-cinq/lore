import { describe, it, expect } from "vitest";
import { edgePlanOf } from "./edge-plan.js";
import { edgeSetOf, edgeSetRequest, type Edge } from "./edge-sets.js";
import { edgeSetKey } from "../test-coverage/coverage-edges.js";
import { outcomeSetKey } from "../test-coverage/test-file-edges.js";
import { docEdgeSetKey } from "../docs/doc-edges.js";

const edge = (n: number): Edge => ({
  subject: { name: `re-cinq/lore:specs/big/spec.md`, kind: "Spec" },
  predicate: "implemented_by",
  object: { name: `re-cinq/lore:src/f${n}.ts`, kind: "SourceFile" },
  subject_lines: [n, n],
  object_lines: [1, 1],
});

const LIMITS = { edgesPerSet: 10, bytesPerSet: 256 * 1024 };

describe("a set over one request", () => {
  it("is split into numbered sets that each fit one request and together hold every edge once", () => {
    const set = edgeSetOf(
      "doc:specs/big/spec.md",
      Array.from({ length: 35 }, (_, n) => edge(n + 1)),
    );
    const { sets } = edgePlanOf([set], LIMITS);

    expect({
      keys: sets.every(({ key }) =>
        /^doc:specs\/big\/spec\.md#\d+\/\d+$/.test(key),
      ),
      fit: sets.every((part) => edgeSetRequest(part, LIMITS).ok),
      edges: sets.flatMap((part) => part.edges).length,
      several: sets.length > 1,
    }).toEqual({ keys: true, fit: true, edges: 35, several: true });
  });

  it("spreads many edges between the same two ends, apart only in their lines, over several sets that each fit", () => {
    const same = (n: number): Edge => ({
      subject: { name: "t", kind: "Test" },
      predicate: "covers",
      object: { name: "re-cinq/lore:src/a.ts", kind: "SourceFile" },
      object_lines: [n, n],
    });
    const { sets } = edgePlanOf(
      [
        edgeSetOf(
          "test:src/a.test.ts>src/a.ts",
          Array.from({ length: 35 }, (_, n) => same(n + 1)),
        ),
      ],
      LIMITS,
    );

    expect({
      fit: sets.every((part) => edgeSetRequest(part, LIMITS).ok),
      edges: sets.flatMap((part) => part.edges).length,
    }).toEqual({ fit: true, edges: 35 });
  });

  it("rewrites at most the set that held a changed edge and the set it moves to", () => {
    const edges = Array.from({ length: 35 }, (_, n) => edge(n + 1));
    const before = edgePlanOf(
      [edgeSetOf("doc:specs/big/spec.md", edges)],
      LIMITS,
    ).sets;
    const changed = edges.map((one, n) =>
      n === 17 ? { ...one, object_lines: [2, 2] as const } : one,
    );
    const after = edgePlanOf(
      [edgeSetOf("doc:specs/big/spec.md", changed)],
      LIMITS,
    ).sets;
    const same = (key: string) =>
      JSON.stringify(before.find((part) => part.key === key)) ===
      JSON.stringify(after.find((part) => part.key === key));

    expect(after.filter(({ key }) => !same(key)).length).toBeLessThanOrEqual(2);
  });

  it("packs the edges in order when hashing leaves a part too big, as two edges that hash alike at every count, so every part still fits", () => {
    const set = edgeSetOf("doc:specs/two/spec.md", [edge(1), edge(12)]);
    const one = { edgesPerSet: 1, bytesPerSet: 256 * 1024 };
    const { sets } = edgePlanOf([set], one);

    expect({
      fit: sets.every((part) => edgeSetRequest(part, one).ok),
      edges: sets.flatMap((part) => part.edges).length,
    }).toEqual({ fit: true, edges: 2 });
  });

  it("packs each part to fit with its numbered key, not the shorter key of the whole set", () => {
    const set = edgeSetOf("doc:specs/two/spec.md", [
      edge(1),
      edge(12),
      edge(18),
    ]);
    const firstTwo = edgeSetRequest(edgeSetOf(set.key, set.edges.slice(0, 2)), {
      edgesPerSet: 2,
      bytesPerSet: 1024 * 1024,
    });
    const bytes = firstTwo.ok
      ? Buffer.byteLength(JSON.stringify(firstTwo.request)) + 2
      : 0;
    const tight = { edgesPerSet: 2, bytesPerSet: bytes };
    const { sets } = edgePlanOf([set], tight);

    expect(sets.every((part) => edgeSetRequest(part, tight).ok)).toBe(true);
  });

  it("leaves a set that fits one request whole, under its own key", () => {
    const set = edgeSetOf("doc:specs/small/spec.md", [edge(1), edge(2)]);

    expect(edgePlanOf([set], LIMITS).sets).toEqual([set]);
  });
});

describe("a set's key", () => {
  it("names two pairs of a test file and a covered file apart though their paths hold > and #, and keeps a plain pair readable", () => {
    expect({
      pairs:
        edgeSetKey("a.test.ts>b.test.ts", "src/x.ts") !==
        edgeSetKey("a.test.ts", "b.test.ts>src/x.ts"),
      outcome:
        outcomeSetKey("src/a#outcome.test.ts") !==
        edgeSetKey("src/a#outcome.test.ts", ""),
      part:
        docEdgeSetKey("specs/a#1/2.md") !== `${docEdgeSetKey("specs/a")}#1/2`,
      plain: edgeSetKey("src/a.test.ts", "src/a.ts"),
    }).toEqual({
      pairs: true,
      outcome: true,
      part: true,
      plain: "test:src/a.test.ts>src/a.ts",
    });
  });
});
