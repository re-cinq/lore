import { describe, it, expect } from "vitest";
import {
  mirroredGraphContext,
  mirroredSpecGraph,
} from "./trace-utopia-shapes.js";
import type { TraceDocument } from "./trace-port.js";

const glossary: TraceDocument = {
  filePath: "specs/glossary.md",
  title: "Glossary",
  description: "A run is one pass.",
  sections: [],
  statements: [
    {
      uid: "o/r:specs/glossary.md#s0000",
      ordinal: 0,
      text: "A run is one pass.",
      state: "tested",
      links: [{ kind: "test", label: "run.test.ts", path: "src/run.test.ts" }],
    },
  ],
  coverage: { testable: 1, covered: 1, untestable: 0, ratio: 1 },
};

describe("mirroredSpecGraph", () => {
  it("gives specs/glossary.md and its feature folder, both named specs/glossary.md, two nodes joined by in_feature", () => {
    const graph = mirroredSpecGraph("o/r", [glossary]);

    expect({
      nodes: graph.nodes.map(({ id, type }) => `${type} ${id}`),
      links: graph.links.map(
        ({ source, kind, target }) => `${source} ${kind} ${target}`,
      ),
    }).toEqual({
      nodes: [
        "Spec spec|o/r:specs/glossary.md",
        "Feature feature|o/r:specs/glossary.md",
        "Statement o/r:specs/glossary.md#s0000",
        "TestChunk test|src/run.test.ts",
      ],
      links: [
        "feature|o/r:specs/glossary.md in_feature spec|o/r:specs/glossary.md",
        "spec|o/r:specs/glossary.md in_spec o/r:specs/glossary.md#s0000",
        "o/r:specs/glossary.md#s0000 validated_by test|src/run.test.ts",
      ],
    });
  });
});

describe("mirroredSpecGraph ranks", () => {
  it("gives the linked second of two statements reading A run is one pass. rank 2 and ordinal 2, and the linked statement whose words do not recur no rank", () => {
    const [first] = glossary.statements;
    const graph = mirroredSpecGraph("o/r", [
      {
        ...glossary,
        statements: [
          { ...first, uid: "s0", links: [] },
          { ...first, uid: "s1", ordinal: 1, text: "A pass ends a run." },
          { ...first, uid: "s2", ordinal: 2 },
        ],
      },
    ]);

    expect(
      graph.nodes
        .filter((node) => node.type === "Statement")
        .map(({ id, ordinal, rank }) => ({ id, ordinal, rank })),
    ).toEqual([
      { id: "s1", ordinal: 1, rank: undefined },
      { id: "s2", ordinal: 2, rank: 2 },
    ]);
  });
});

describe("mirroredGraphContext", () => {
  it("gives the glossary's statement its ordinal 0 beside its name, which carries no ordinal", () => {
    const [statement] = mirroredGraphContext([
      {
        ...glossary,
        statements: [
          {
            ...glossary.statements[0],
            uid: "o/r:specs/glossary.md#s:1a2b3c4d",
          },
        ],
      },
    ]).statements;

    expect({ xid: statement.xid, ordinal: statement.ordinal }).toEqual({
      xid: "o/r:specs/glossary.md#s:1a2b3c4d",
      ordinal: 0,
    });
  });
});
