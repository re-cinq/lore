import { createHash } from "node:crypto";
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

  it("keeps two edges apart only in a reference as two, and gives a set whose reference changed a new revision", () => {
    const named = (ref: string): Edge => ({
      ...edge(1, [3, 9]),
      subject_ref: ref,
    });
    const set = edgeSetOf("k", [named("b"), named("a"), named("b")]);

    expect({
      refs: set.edges.map((one) => one.subject_ref),
      renamed:
        edgeSetRevision(edgeSetOf("k", [named("a")])) ===
        edgeSetRevision(edgeSetOf("k", [named("c")])),
    }).toEqual({ refs: ["a", "b"], renamed: false });
  });

  it("gives a set of edges without references the revision it had before ends carried them", () => {
    const wire = JSON.stringify([
      "t1",
      "SourceFile",
      "covers",
      "d1",
      "SourceFile",
      null,
      [3, 9],
    ]);

    expect(edgeSetRevision(edgeSetOf("k", [edge(1, [3, 9])]))).toBe(
      createHash("sha256")
        .update(JSON.stringify([wire]))
        .digest("hex"),
    );
  });

  it("leaves off a reference that is empty, holds NUL or is over 512 bytes, keeps the edge with its lines and a reference that passes, and refuses no set for it", () => {
    const refused = ["", "a\0b", "x".repeat(513)].map((ref, n) => ({
      ...edge(n + 1, [n, n]),
      subject_ref: ref,
      object_ref: `kept ${n}`,
    }));
    const set = edgeSetOf("k", refused);

    expect({
      edges: set.edges,
      plan: edgeSetRequest(set).ok,
    }).toEqual({
      edges: [0, 1, 2].map((n) => ({
        ...edge(n + 1, [n, n]),
        object_ref: `kept ${n}`,
      })),
      plan: true,
    });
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
