import { describe, it, expect } from "vitest";
import {
  edgeSetOf,
  edgeSetRequest,
  edgeSetRevision,
  type Edge,
} from "./edge-sets.js";

const edge = (n: number, lines?: [number, number]): Edge => ({
  subject: { name: `t${n}`, kind: "SourceFile" },
  predicate: "covers",
  object: { name: `d${n}`, kind: "SourceFile" },
  ...(lines ? { object_lines: lines } : {}),
});

describe("one edge set's request", () => {
  it("gives one coverage one revision whatever order its edges came in", () => {
    const forward = edgeSetOf("k", [edge(1), edge(2), edge(1)]);
    const backward = edgeSetOf("k", [edge(2), edge(1)]);

    expect({
      edges: forward.edges,
      same: edgeSetRevision(forward) === edgeSetRevision(backward),
    }).toEqual({ edges: [edge(1), edge(2)], same: true });
  });

  it("gives a set whose edges only moved lines a new revision", () => {
    const before = edgeSetOf("k", [edge(1, [3, 9])]);
    const moved = edgeSetOf("k", [edge(1, [4, 10])]);

    expect(edgeSetRevision(before)).not.toBe(edgeSetRevision(moved));
  });

  it("refuses a set over the edges or the bytes of one request instead of cutting it", () => {
    const set = edgeSetOf("k", [edge(1), edge(2), edge(3)]);

    expect([
      edgeSetRequest(set, { edgesPerSet: 2, bytesPerSet: 256 * 1024 }),
      edgeSetRequest(set, { edgesPerSet: 10, bytesPerSet: 100 }),
    ]).toEqual([
      { ok: false, reason: "3 edges; the limit is 2" },
      { ok: false, reason: expect.stringMatching(/bytes; the limit is 100$/) },
    ]);
  });
});
