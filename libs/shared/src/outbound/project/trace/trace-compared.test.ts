import { describe, it, expect, afterEach, vi } from "vitest";
import { ComparedTrace, type TraceDifference } from "./trace-compared.js";
import {
  comparableGraph,
  comparableGraphContext,
  comparableRing,
  differencesBetween,
  keyedBy,
} from "./trace-comparable.js";
import type { TraceStatement } from "../../../domain/spec-trace/assemble-trace-document.js";
import type { SpecGraph, TraceDocument, TracePort } from "./trace-port.js";
import { flattenSpecGraph } from "../../spec-trace/spec-graph-flatten.js";
import { mirroredSpecGraph, mirroredSpecRing } from "./trace-utopia-shapes.js";
import { flattenSpecRing } from "../../spec-trace/spec-graph.js";

const statementOf = (
  ordinal: number,
  text: string,
  state: TraceStatement["state"],
): TraceStatement => ({
  uid: `uid-${ordinal}`,
  ordinal,
  text,
  kind: "list-item",
  sectionUid: "s-req",
  state,
  links: [],
});

const documentOf = (statements: TraceStatement[]): TraceDocument => ({
  filePath: "specs/a/spec.md",
  title: "A",
  description: "FR1 — Counts.",
  sections: [{ uid: "s-req", heading: "Requirements", ordinal: 0 }],
  statements,
  coverage: {
    testable: statements.length,
    covered: 0,
    untestable: 0,
    ratio: 0,
  },
});

const THREE = [
  statementOf(0, "FR1 — Counts.", "tested"),
  statementOf(1, "FR2 — Stops.", "untested"),
  statementOf(2, "FR3 — Resets.", "untested"),
];

const portOf = (reads: Partial<TracePort>) => reads as TracePort;

const comparing = (lore: Partial<TracePort>, utopia: Partial<TracePort>) => {
  const reported: TraceDifference[] = [];

  return {
    reported,
    trace: new ComparedTrace(portOf(lore), portOf(utopia), {
      report: (difference) => reported.push(difference),
    }),
  };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("ComparedTrace", () => {
  it("answers Dgraph's document and reports the state Utopia gives FR1, setting aside the ids each store mints", async () => {
    const lore = documentOf(THREE);
    const { trace, reported } = comparing(
      { document: async () => lore },
      {
        document: async () =>
          documentOf([
            { ...THREE[0], uid: "s0000", state: "untested" },
            ...THREE.slice(1),
          ]),
      },
    );

    expect(await trace.document("o/r", "specs/a/spec.md")).toBe(lore);
    await trace.comparisons();
    expect(reported.map((r) => r.difference)).toEqual([
      '$.statements.Requirements | list-item | FR1 — Counts..state: lore "tested", utopia "untested"',
    ]);
  });

  it("reports exactly one difference when Utopia lacks FR2 in the middle of the spec", async () => {
    const { trace, reported } = comparing(
      { document: async () => documentOf(THREE) },
      {
        document: async () =>
          documentOf([THREE[0], { ...THREE[2], ordinal: 1 }]),
      },
    );

    await trace.document("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(reported.map((r) => r.difference)).toEqual([
      '$.statements.Requirements | list-item | FR2 — Stops.: lore {"section":"Requirements","kind":"list-item","words":"FR2 — Stops.","state":"untested","links":{}}, utopia undefined',
    ]);
  });

  it("answers Dgraph's coverage baseline and reports that the mirror recorded another commit", async () => {
    const stamped = {
      commit: "a".repeat(40),
      at: "2026-11-24T10:00:00.000Z",
      source: "repo-stamp" as const,
    };
    const { trace, reported } = comparing(
      { coverageBaseline: async () => stamped },
      {
        coverageBaseline: async () => ({
          ...stamped,
          commit: "b".repeat(40),
          source: "utopia-mirror",
        }),
      },
    );

    const baseline = await trace.coverageBaseline("o/r");

    await trace.comparisons();

    expect({ baseline, reads: reported.map((r) => r.read) }).toEqual({
      baseline: stamped,
      reads: ["coverageBaseline"],
    });
  });

  it("hands the caller Dgraph's spec list before any difference is reported when Utopia answered first", async () => {
    const events: string[] = [];
    const trace = new ComparedTrace(
      portOf({
        listSpecs: async () => {
          await new Promise((resolve) => setImmediate(resolve));

          return ["specs/a/spec.md"];
        },
      }),
      portOf({ listSpecs: async () => ["specs/b/spec.md"] }),
      { report: ({ difference }) => events.push(difference) },
    );

    await trace.listSpecs("o/r");
    events.push("answered");
    await trace.comparisons();

    expect(events).toEqual([
      "answered",
      '$.specs/a/spec.md: lore "specs/a/spec.md", utopia undefined',
      '$.specs/b/spec.md: lore undefined, utopia "specs/b/spec.md"',
    ]);
  });

  it("answers Dgraph's spec list at once while Utopia never answers, and reports one timeout line after 10 s", async () => {
    vi.useFakeTimers();
    const { trace, reported } = comparing(
      { listSpecs: async () => ["specs/a/spec.md"] },
      { listSpecs: () => new Promise<string[]>(() => {}) },
    );

    expect(await trace.listSpecs("o/r")).toEqual(["specs/a/spec.md"]);
    expect(reported).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    await trace.comparisons();
    expect(reported).toEqual([
      {
        read: "listSpecs",
        scope: "o/r",
        difference: "utopia did not answer within 10000 ms",
      },
    ]);
  });

  it("answers Dgraph's spec list and reports Utopia's failure as a difference", async () => {
    const { trace, reported } = comparing(
      { listSpecs: async () => ["specs/a/spec.md"] },
      {
        listSpecs: async () => Promise.reject(new Error("utopia answered 503")),
      },
    );

    expect(await trace.listSpecs("o/r")).toEqual(["specs/a/spec.md"]);
    await trace.comparisons();
    expect(reported).toEqual([
      {
        read: "listSpecs",
        scope: "o/r",
        difference: "utopia failed: utopia answered 503",
      },
    ]);
  });

  it("tells the observer one same comparison for o/r when both stores list the same spec", async () => {
    const observed: unknown[] = [];
    const trace = new ComparedTrace(
      portOf({ listSpecs: async () => ["specs/a/spec.md"] }),
      portOf({ listSpecs: async () => ["specs/a/spec.md"] }),
      { report: () => undefined, observe: (seen) => observed.push(seen) },
    );

    await trace.listSpecs("o/r");
    await trace.comparisons();
    expect(observed).toEqual([
      { read: "listSpecs", repo: "o/r", outcome: "same", differences: 0 },
    ]);
  });

  it("tells the observer a different comparison with its two differences, naming the repo of a document read", async () => {
    const observed: unknown[] = [];
    const trace = new ComparedTrace(
      portOf({ listSpecs: async () => ["specs/a/spec.md"] }),
      portOf({ listSpecs: async () => ["specs/b/spec.md"] }),
      { report: () => undefined, observe: (seen) => observed.push(seen) },
    );

    await trace.listSpecs("o/r");
    await trace.comparisons();
    expect(observed).toEqual([
      { read: "listSpecs", repo: "o/r", outcome: "different", differences: 2 },
    ]);
  });

  it("tells the observer utopia_failed with no difference counted when Utopia rejects, and * for a read across every repo", async () => {
    const observed: unknown[] = [];
    const trace = new ComparedTrace(
      portOf({ allSpecs: async () => [] }),
      portOf({
        allSpecs: async () => Promise.reject(new Error("utopia answered 503")),
      }),
      { report: () => undefined, observe: (seen) => observed.push(seen) },
    );

    await trace.allSpecs();
    await trace.comparisons();
    expect(observed).toEqual([
      { read: "allSpecs", repo: "*", outcome: "utopia_failed", differences: 0 },
    ]);
  });

  it("tells the observer utopia_timeout once Utopia has not answered for 10 s", async () => {
    vi.useFakeTimers();
    const observed: Array<{ outcome: string }> = [];
    const trace = new ComparedTrace(
      portOf({ listSpecs: async () => [] }),
      portOf({ listSpecs: () => new Promise<string[]>(() => {}) }),
      { report: () => undefined, observe: (seen) => observed.push(seen) },
    );

    await trace.listSpecs("o/r");
    await vi.advanceTimersByTimeAsync(10_000);
    await trace.comparisons();
    expect(observed.map((seen) => seen.outcome)).toEqual(["utopia_timeout"]);
  });

  it("reports a source difference by length and sha256 and never logs the text", async () => {
    const { trace, reported } = comparing(
      { source: async () => "# Secret plan\n" },
      { source: async () => null },
    );

    await trace.source("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(reported).toEqual([
      {
        read: "source",
        scope: "o/r specs/a/spec.md",
        difference:
          '$: lore {"length":14,"sha256":"daff25a415ee295cd097b2dd145e9330a4d44bdf402c1a9744ae3c6b915d230b"}, utopia null',
      },
    ]);
  });

  it("throws Dgraph's failure even when Utopia answers the ADR list", async () => {
    const { trace } = comparing(
      { allAdrs: async () => Promise.reject(new Error("dgraph boom")) },
      { allAdrs: async () => [] },
    );

    await expect(trace.allAdrs()).rejects.toThrow("dgraph boom");
  });

  it("reports nothing when both stores list the same ADRs of every repo in another order", async () => {
    const entries = [
      { repo: "o/r", filePath: "adrs/ADR-1.md", status: null },
      { repo: "o/s", filePath: "adrs/ADR-2.md", status: null },
    ];
    const { trace, reported } = comparing(
      { allAdrs: async () => entries },
      { allAdrs: async () => [...entries].reverse() },
    );

    await trace.allAdrs();
    await trace.comparisons();

    expect(reported).toEqual([]);
  });
});

describe("comparableGraph", () => {
  const linked: SpecGraph = {
    nodes: [
      { id: "0x1", type: "Spec", label: "a (spec)", path: "specs/a/spec.md" },
      {
        id: "0x2",
        type: "Statement",
        label: "",
        path: "specs/a/spec.md",
        detail: "FR1",
      },
      {
        id: "0x3",
        type: "TestChunk",
        label: "a.test.ts",
        path: "src/a.test.ts",
      },
    ],
    links: [
      { source: "0x1", target: "0x2", kind: "in_spec" },
      { source: "0x2", target: "0x3", kind: "validated_by" },
    ],
  };

  it("compares a Dgraph graph whose tests cover files equal to the same graph without coverage", () => {
    const covered: SpecGraph = {
      nodes: [
        ...linked.nodes,
        {
          id: "file|src/a.ts",
          type: "File",
          label: "a.ts",
          path: "src/a.ts",
          detail: "1-9",
        },
        {
          id: "0x4",
          type: "TestChunk",
          label: "b.test.ts",
          path: "src/b.test.ts",
        },
      ],
      links: [
        ...linked.links,
        { source: "0x3", target: "file|src/a.ts", kind: "covers" },
        { source: "0x4", target: "file|src/a.ts", kind: "covers" },
      ],
    };

    expect(comparableGraph(covered)).toEqual(comparableGraph(linked));
  });

  it("reports the test src/a.test.ts moved from the first to the second of two statements with the same words", () => {
    const twice = (validated: string): SpecGraph => ({
      nodes: [
        ...linked.nodes,
        {
          id: "0x4",
          type: "Statement",
          label: "",
          path: "specs/a/spec.md",
          detail: "FR1",
        },
      ],
      links: [
        { source: "0x1", target: "0x2", kind: "in_spec" },
        { source: "0x1", target: "0x4", kind: "in_spec" },
        { source: validated, target: "0x3", kind: "validated_by" },
      ],
    });

    expect(
      differencesBetween(
        comparableGraph(twice("0x2")),
        comparableGraph(twice("0x4")),
      ),
    ).toEqual([
      '$.links.Statement specs/a/spec.md FR1 validated_by TestChunk src/a.test.ts: lore "Statement specs/a/spec.md FR1 validated_by TestChunk src/a.test.ts", utopia undefined',
      '$.links.["Statement specs/a/spec.md FR1",2] validated_by TestChunk src/a.test.ts: lore undefined, utopia "[\\"Statement specs/a/spec.md FR1\\",2] validated_by TestChunk src/a.test.ts"',
    ]);
  });
});

describe("ComparedTrace on a graph with two statements of the same words", () => {
  const SAME = "The run stops at the limit.";

  const placed = (
    ordinal: number,
    text: string,
    tests: string[],
  ): TraceStatement => ({
    ...statementOf(ordinal, text, tests.length > 0 ? "tested" : "untested"),
    links: tests.map((path) => ({
      kind: "test",
      label: path.slice(4),
      path,
    })),
  });

  const dgraphGraphOf = (
    statements: TraceStatement[],
    path = "specs/a/spec.md",
  ): SpecGraph =>
    flattenSpecGraph({
      q: [
        {
          uid: `0x1|${path}`,
          "Spec.file_path": path,
          feature: { uid: `0xf|${path}`, "Feature.path": path.slice(0, -8) },
          stmts: statements
            .filter((statement) => statement.links.length > 0)
            .map((statement) => ({
              uid: `0x${statement.ordinal + 10}|${path}`,
              "Statement.text": statement.text,
              "Statement.ordinal": statement.ordinal,
              vb: statement.links.map((link) => ({
                uid: `chunk|${link.path}`,
                "TestChunk.file_path": link.path,
              })),
            })),
        },
      ],
    });

  const comparingGraphs = (
    lore: { order: TraceStatement[]; document: TraceStatement[] },
    utopia: TraceStatement[],
  ) =>
    comparing(
      {
        graph: async () => dgraphGraphOf(lore.order),
        document: async () => documentOf(lore.document),
      },
      {
        graph: async () => mirroredSpecGraph("o/r", [documentOf(utopia)]),
      },
    );

  const linkDifferences = (reported: TraceDifference[]) =>
    reported
      .map((r) => r.difference)
      .filter((difference) => difference.includes("validated_by"));

  it("reports nothing when Dgraph returns the second of two same-worded statements, each linking its own test, before the first", async () => {
    const statements = [
      placed(0, "FR1 — Counts.", ["src/a.test.ts"]),
      placed(1, SAME, ["src/b.test.ts"]),
      placed(2, SAME, ["src/c.test.ts"]),
    ];
    const { trace, reported } = comparingGraphs(
      { order: [...statements].reverse(), document: statements },
      statements,
    );

    await trace.graph("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(reported).toEqual([]);
  });

  it("reports src/b.test.ts moved from the first to the second of two same-worded statements when each graph holds only the one it links", async () => {
    const inDgraph = [
      placed(0, "FR1 — Counts.", []),
      placed(1, SAME, ["src/b.test.ts"]),
      placed(2, SAME, []),
    ];
    const inUtopia = [
      placed(0, "FR1 — Counts.", []),
      placed(1, SAME, []),
      placed(2, SAME, ["src/b.test.ts"]),
    ];
    const { trace, reported } = comparingGraphs(
      { order: inDgraph, document: inDgraph },
      inUtopia,
    );

    await trace.graph("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(
      reported
        .map((r) => r.difference)
        .filter((difference) => difference.includes("validated_by")),
    ).toEqual([
      '$.links.Statement specs/a/spec.md The run stops at the limit. validated_by TestChunk src/b.test.ts: lore "Statement specs/a/spec.md The run stops at the limit. validated_by TestChunk src/b.test.ts", utopia undefined',
      '$.links.["Statement specs/a/spec.md The run stops at the limit.",2] validated_by TestChunk src/b.test.ts: lore undefined, utopia "[\\"Statement specs/a/spec.md The run stops at the limit.\\",2] validated_by TestChunk src/b.test.ts"',
    ]);
  });

  it("reports nothing for the graph when Utopia's spec lacks an unlinked statement above two same-worded ones", async () => {
    const below = [
      placed(1, "FR1 — Counts.", ["src/a.test.ts"]),
      placed(2, SAME, ["src/b.test.ts"]),
      placed(3, SAME, ["src/c.test.ts"]),
    ];
    const inDgraph = [placed(0, "FR0 — Starts.", []), ...below];
    const inUtopia = below.map((statement) => ({
      ...statement,
      ordinal: statement.ordinal - 1,
    }));
    const { trace, reported } = comparingGraphs(
      { order: inDgraph, document: inDgraph },
      inUtopia,
    );

    await trace.graph("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(reported).toEqual([]);
  });

  it("reports src/b.test.ts on the second of two same-worded statements in Dgraph and on the first in Utopia, though both stand at ordinal 1 in specs ordered Same, Same, Other and Other, Same, Same", async () => {
    const inDgraph = [
      placed(0, SAME, []),
      placed(1, SAME, ["src/b.test.ts"]),
      placed(2, "FR9 — Other.", []),
    ];
    const inUtopia = [
      placed(0, "FR9 — Other.", []),
      placed(1, SAME, ["src/b.test.ts"]),
      placed(2, SAME, []),
    ];
    const { trace, reported } = comparingGraphs(
      { order: inDgraph, document: inDgraph },
      inUtopia,
    );

    await trace.graph("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(linkDifferences(reported)).toEqual([
      '$.links.["Statement specs/a/spec.md The run stops at the limit.",2] validated_by TestChunk src/b.test.ts: lore "[\\"Statement specs/a/spec.md The run stops at the limit.\\",2] validated_by TestChunk src/b.test.ts", utopia undefined',
      '$.links.Statement specs/a/spec.md The run stops at the limit. validated_by TestChunk src/b.test.ts: lore undefined, utopia "Statement specs/a/spec.md The run stops at the limit. validated_by TestChunk src/b.test.ts"',
    ]);
  });

  it("reports src/b.test.ts on the second Same of Dgraph's Same, Same and on the only Same of Utopia's Other, Same, though neither graph holds a statement with the same words twice", async () => {
    const inDgraph = [placed(0, SAME, []), placed(1, SAME, ["src/b.test.ts"])];
    const inUtopia = [
      placed(0, "FR9 — Other.", []),
      placed(1, SAME, ["src/b.test.ts"]),
    ];
    const { trace, reported } = comparingGraphs(
      { order: inDgraph, document: inDgraph },
      inUtopia,
    );

    await trace.graph("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(linkDifferences(reported)).toEqual([
      '$.links.["Statement specs/a/spec.md The run stops at the limit.",2] validated_by TestChunk src/b.test.ts: lore "[\\"Statement specs/a/spec.md The run stops at the limit.\\",2] validated_by TestChunk src/b.test.ts", utopia undefined',
      '$.links.Statement specs/a/spec.md The run stops at the limit. validated_by TestChunk src/b.test.ts: lore undefined, utopia "Statement specs/a/spec.md The run stops at the limit. validated_by TestChunk src/b.test.ts"',
    ]);
  });

  it("reports src/b.test.ts moved from the second statement Same to the statement whose words are Same#2", async () => {
    const inDgraph = [
      placed(0, "Same", []),
      placed(1, "Same", ["src/b.test.ts"]),
      placed(2, "Same#2", []),
    ];
    const inUtopia = [
      placed(0, "Same", []),
      placed(1, "Same", []),
      placed(2, "Same#2", ["src/b.test.ts"]),
    ];
    const { trace, reported } = comparingGraphs(
      { order: inDgraph, document: inDgraph },
      inUtopia,
    );

    await trace.graph("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(linkDifferences(reported)).toEqual([
      '$.links.["Statement specs/a/spec.md Same",2] validated_by TestChunk src/b.test.ts: lore "[\\"Statement specs/a/spec.md Same\\",2] validated_by TestChunk src/b.test.ts", utopia undefined',
      '$.links.Statement specs/a/spec.md Same#2 validated_by TestChunk src/b.test.ts: lore undefined, utopia "Statement specs/a/spec.md Same#2 validated_by TestChunk src/b.test.ts"',
    ]);
  });

  it("reports the failed read of Dgraph's specs/a/spec.md, which ranking its graph needed, under the graph read of o/r specs/a/spec.md", async () => {
    const statements = [
      placed(0, SAME, []),
      placed(1, SAME, ["src/b.test.ts"]),
    ];
    const { trace, reported } = comparing(
      {
        graph: async () => dgraphGraphOf(statements),
        document: async () => Promise.reject(new Error("dgraph answered 503")),
      },
      {
        graph: async () => mirroredSpecGraph("o/r", [documentOf(statements)]),
      },
    );

    await trace.graph("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(reported).toEqual([
      {
        read: "graph",
        scope: "o/r specs/a/spec.md",
        difference: "comparing failed: dgraph answered 503",
      },
    ]);
  });

  it("reads Dgraph's documents of ten specs to rank at most four at a time, and none of Utopia's", async () => {
    const paths = Array.from({ length: 10 }, (_, n) => `specs/s${n}/spec.md`);
    const twice = [placed(0, SAME, []), placed(1, SAME, ["src/b.test.ts"])];
    const graphOf = (graph: (path: string) => SpecGraph) => {
      const parts = paths.map(graph);

      return {
        nodes: [
          ...new Map(
            parts.flatMap((part) => part.nodes).map((node) => [node.id, node]),
          ).values(),
        ],
        links: parts.flatMap((part) => part.links),
      };
    };
    const flight = { now: 0, most: 0 };
    const { trace, reported } = comparing(
      {
        graph: async () => graphOf((path) => dgraphGraphOf(twice, path)),
        document: async (_repo, path) => {
          flight.now += 1;
          flight.most = Math.max(flight.most, flight.now);
          await new Promise((resolve) => setImmediate(resolve));
          flight.now -= 1;

          return { ...documentOf(twice), filePath: path };
        },
      },
      {
        graph: async () =>
          mirroredSpecGraph(
            "o/r",
            paths.map((path) => ({
              ...documentOf(
                twice.map((statement) => ({
                  ...statement,
                  uid: `${path}#${statement.uid}`,
                })),
              ),
              filePath: path,
            })),
          ),
        document: async () => Promise.reject(new Error("not read")),
      },
    );

    await trace.graph("o/r");
    await trace.comparisons();

    expect({ most: flight.most, reported }).toEqual({ most: 4, reported: [] });
  });
});

describe("ComparedTrace on a ring and a graph context with two statements of the same words", () => {
  const SAME = "The run stops at the limit.";

  it("reports nothing for a ring whose Dgraph answer holds the untested second Same before the tested first", async () => {
    const inUidOrder = [2, 1].map((ordinal) => ({
      uid: `0x${ordinal}`,
      v: ordinal === 1 ? 1 : 0,
      "Statement.text": SAME,
      "Statement.ordinal": ordinal,
      sec: { uid: "0xs" },
    }));
    const document = documentOf([
      statementOf(0, "FR1 — Counts.", "untested"),
      {
        ...statementOf(1, SAME, "tested"),
        links: [{ kind: "test", label: "b", path: "src/b.test.ts" }],
      },
      statementOf(2, SAME, "untested"),
    ]);
    const { trace, reported } = comparing(
      {
        ring: async () =>
          flattenSpecRing({
            q: [
              {
                uid: "0x0",
                sections: [{ uid: "0xs", "Section.heading": "Requirements" }],
                stmts: [
                  {
                    uid: "0x0",
                    v: 0,
                    "Statement.text": "FR1 — Counts.",
                    "Statement.ordinal": 0,
                    sec: { uid: "0xs" },
                  },
                  ...inUidOrder,
                ],
              },
            ],
          }),
      },
      { ring: async () => mirroredSpecRing(document) },
    );

    await trace.ring("o/r", "specs/a/spec.md");
    await trace.comparisons();

    expect(reported).toEqual([]);
  });

  it("reports nothing for a graph context whose Dgraph answer holds the second Same, tested by c, before the first, tested by b", async () => {
    const statement = (ordinal: number, tests: string[]) => ({
      xid: `x${ordinal}`,
      ordinal,
      specPath: "specs/count/spec.md",
      specTitle: "Counting",
      section: "Requirements",
      statementText: SAME,
      signal: "normal" as const,
      adrs: [],
      testSelectors: tests,
    });
    const block = (statements: ReturnType<typeof statement>[]) => ({
      statements,
      adrRefs: [],
      testSelectors: ["b", "c"],
      truncated: false,
    });
    const { trace, reported } = comparing(
      {
        graphContext: async () =>
          block([statement(2, ["c"]), statement(1, ["b"])]),
      },
      {
        graphContext: async () =>
          block([statement(1, ["b"]), statement(2, ["c"])]),
      },
    );

    await trace.graphContext("o/r");
    await trace.comparisons();
    expect(reported).toEqual([]);
  });
});

describe("comparableRing and comparableGraphContext with a statement whose words are Same#2", () => {
  it("key the second Same apart by its rank as a field of its own and the statement Same#2 by its own words", () => {
    const ring = comparableRing({
      sections: [{ uid: "s", heading: "R", total: 3, tested: 0 }],
      statements: ["Same", "Same", "Same#2"].map((text, ordinal) => ({
        uid: `u${ordinal}`,
        sectionUid: "s",
        tested: false,
        text,
        ordinal,
      })),
    });
    const context = comparableGraphContext({
      statements: ["Same", "Same", "Same#2"].map((text, ordinal) => ({
        xid: `x${ordinal}`,
        ordinal,
        specPath: "specs/a/spec.md",
        specTitle: "A",
        section: "R",
        statementText: text,
        signal: "normal" as const,
        adrs: [],
        testSelectors: [],
      })),
      adrRefs: [],
      testSelectors: [],
      truncated: false,
    });

    expect([
      Object.keys(ring.statements),
      Object.keys(context.statements),
    ]).toEqual([
      ["R | Same", '["R | Same",2]', "R | Same#2"],
      [
        "specs/a/spec.md | R | Same",
        '["specs/a/spec.md | R | Same",2]',
        "specs/a/spec.md | R | Same#2",
      ],
    ]);
  });
});

describe("ComparedTrace on the reads that start from code", () => {
  const SPAN = { file: "src/count.ts", startLine: 10, endLine: 14 };

  it("answers Dgraph's statements at src/count.ts:10-14 and reports the one Utopia reaches by another way", async () => {
    const { trace, reported } = comparing(
      {
        statementsAt: async () => [
          { text: "FR1 — Counts.", via: "implemented" },
          { text: "FR2 — Stops.", via: "covered" },
        ],
      },
      {
        statementsAt: async () => [
          { text: "FR1 —  Counts.", via: "implemented" },
          { text: "FR2 — Stops.", via: "validated" },
        ],
      },
    );

    expect(await trace.statementsAt("o/r", SPAN)).toEqual([
      { text: "FR1 — Counts.", via: "implemented" },
      { text: "FR2 — Stops.", via: "covered" },
    ]);
    await trace.comparisons();
    expect(reported).toEqual([
      {
        read: "statementsAt",
        scope: "o/r src/count.ts:10-14",
        difference: '$.FR2 — Stops..via: lore "covered", utopia "validated"',
      },
    ]);
  });

  it("reports nothing when Dgraph's covering record 3-9,12-20 and Utopia's ranges 3-5,6-9,12-20 name the same lines of src/count.ts", async () => {
    const { trace, reported } = comparing(
      {
        testsCovering: async () => [
          {
            testFile: "src/count.test.ts",
            statement: "FR1 — Counts.",
            ranges: [
              [12, 20],
              [3, 9],
            ],
          },
        ],
      },
      {
        testsCovering: async () => [
          {
            testFile: "src/count.test.ts",
            statement: "FR1 — Counts.",
            ranges: [
              [3, 5],
              [6, 9],
              [12, 20],
            ],
          },
        ],
      },
    );

    await trace.testsCovering("o/r", { file: "src/count.ts" });
    await trace.comparisons();
    expect(reported).toEqual([]);
  });

  it("reports the caller of count only Utopia names and the start line both name differently", async () => {
    const { trace, reported } = comparing(
      {
        callers: async () => [
          { filePath: "src/run.ts", symbol: "run", startLine: 4 },
        ],
      },
      {
        callers: async () => [
          { filePath: "src/run.ts", symbol: "run", startLine: 5 },
          { filePath: "src/loop.ts", symbol: "loop", startLine: 9 },
        ],
      },
    );

    await trace.callers("o/r", "count", "callers");
    await trace.comparisons();
    expect(reported.map((r) => `${r.scope} ${r.difference}`)).toEqual([
      "o/r count callers $.src/run.ts#run.startLine: lore 4, utopia 5",
      'o/r count callers $.src/loop.ts#loop: lore undefined, utopia {"definition":"src/loop.ts#loop","startLine":9}',
    ]);
  });

  it("reports nothing for two graph contexts whose statement ids differ and whose tests come in another order", async () => {
    const statement = {
      specPath: "specs/count/spec.md",
      specTitle: "Counting",
      section: "Requirements",
      statementText: "FR1 — Counts.",
      signal: "normal" as const,
      adrs: [],
    };
    const { trace, reported } = comparing(
      {
        graphContext: async () => ({
          statements: [
            { ...statement, xid: "0x21", testSelectors: ["a", "b"] },
          ],
          adrRefs: [],
          testSelectors: ["a", "b"],
          truncated: false,
        }),
      },
      {
        graphContext: async () => ({
          statements: [
            {
              ...statement,
              xid: "o/r:specs/count/spec.md#s0001",
              testSelectors: ["b", "a"],
            },
          ],
          adrRefs: [],
          testSelectors: ["b", "a"],
          truncated: false,
        }),
      },
    );

    await trace.graphContext("o/r");
    await trace.comparisons();
    expect(reported).toEqual([]);
  });
});

describe("differencesBetween", () => {
  it("names one difference for a statement only Dgraph holds rather than shifting every later one", () => {
    const lore = keyedBy(["a", "b", "c"], (text) => text);
    const utopia = keyedBy(["a", "c"], (text) => text);

    expect(differencesBetween(lore, utopia)).toEqual([
      '$.b: lore "b", utopia undefined',
    ]);
  });

  it("keys a repeated text as #2 so both copies are compared", () => {
    expect(keyedBy(["x", "x"], (text) => text)).toEqual({ x: "x", "x#2": "x" });
  });
});
