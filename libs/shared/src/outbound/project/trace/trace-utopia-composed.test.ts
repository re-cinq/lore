import { describe, it, expect } from "vitest";
import { docDocument } from "../../../domain/utopia/docs/doc-text.js";
import { docEdgeSet } from "../../../domain/utopia/docs/doc-edges.js";
import { statementItems } from "../../../domain/utopia/docs/doc-statements.js";
import { codeFileItems } from "../../../domain/utopia/test-coverage/code-statements.js";
import { testReportFiles } from "../../../domain/utopia/test-coverage/test-report-statements.js";
import {
  leftOutOfItems,
  writePhasesOf,
  type EdgeState,
  type EdgeStates,
} from "../../../domain/utopia/edges/edge-phases.js";
import type { EdgeSet } from "../../../domain/utopia/edges/edge-sets.js";
import { parseEntityDetail } from "../../../domain/utopia/read-shapes.js";
import type { StatementItem } from "../../../domain/utopia/statements.js";
import type { ReadEdge } from "../../utopia/utopia-edge-reads.js";
import { NO_COVERAGE_BASELINE, type TracePort } from "./trace-port.js";
import type { MirroredDocRecords } from "./mirrored-docs-pg.js";
import { UtopiaTrace } from "./trace-utopia.js";
import type { DocumentReads, GraphReads } from "./utopia-scope.js";

const REPO = "o/r";

const SPEC_PATH = "specs/count/spec.md";

const SPEC = [
  "# Counting",
  "",
  "## Requirements",
  "",
  "- FR1 — The counter adds one per round. ([validated by counts rounds](../../src/count.test.ts#L3))",
  "- FR2 — The counter starts at zero. ([count](../../src/count.ts#L2))",
  "",
].join("\n");

const FR1 = SPEC.split("\n")[4].slice(2);

const FR2 = SPEC.split("\n")[5].slice(2);

const STABLE: readonly EdgeState[] = ["statements", "edges"];

const COMBINATIONS: EdgeStates[] = STABLE.flatMap((covers) =>
  STABLE.flatMap((outcomes) =>
    STABLE.flatMap((implemented) =>
      covers === "statements" && outcomes === "edges"
        ? []
        : [
            {
              covers,
              validated_by: outcomes,
              violated_by: outcomes,
              implemented_by: implemented,
            },
          ],
    ),
  ),
);

const answersOf = async (trace: TracePort) => ({
  code: await trace.statementsAt(REPO, {
    file: "src/count.ts",
    startLine: 2,
    endLine: 2,
  }),
  test: await trace.statementsAt(REPO, {
    file: "src/count.test.ts",
    startLine: 3,
    endLine: 4,
  }),
  covering: await trace.testsCovering(REPO, { file: "src/count.ts" }),
  missed: await trace.testsCovering(REPO, {
    file: "src/count.ts",
    ranges: [[10, 12]],
  }),
});

describe("the code reads composed per relation", () => {
  it("answers one delivery alike for every allowed combination of statements and edges as with every relation in the statement items", async () => {
    const baseline = await answersOf(traceFor({}));
    const answers = await Promise.all(
      COMBINATIONS.map(async (states) => [
        JSON.stringify(states),
        await answersOf(traceFor(states)),
      ]),
    );

    expect({ baseline, combinations: COMBINATIONS.length }).toEqual({
      baseline: {
        code: [
          { text: FR2, via: "implemented" },
          { text: FR1, via: "covered" },
        ],
        test: [{ text: FR1, via: "validated" }],
        covering: [
          { testFile: "src/count.test.ts", statement: FR1, ranges: [[2, 4]] },
        ],
        missed: [],
      },
      combinations: 6,
    });
    expect(Object.fromEntries(answers)).toEqual(
      Object.fromEntries(
        COMBINATIONS.map((states) => [JSON.stringify(states), baseline]),
      ),
    );
  });

  it("reads no edge for a repo whose relations are all at statements or still writing, and asks its settings once a call", async () => {
    const writing = {
      covers: "writing",
      validated_by: "writing",
      violated_by: "writing",
      implemented_by: "writing",
    } as const;
    const plain: string[] = [];
    const moving: string[] = [];

    await answersOf(traceFor({}, plain));
    await answersOf(traceFor(writing, moving));
    expect({ plain, moving }).toEqual({
      plain: Array(4).fill("edgeStates"),
      moving: Array(4).fill("edgeStates"),
    });
  });
});

function traceFor(states: EdgeStates, asked: string[] = []): TracePort {
  const { pushed, sets } = deliveryFor(states);
  const records = recordsOf(pushed, states);
  const edgesOf = edgesReadOf(sets);

  return new UtopiaTrace(
    {
      ...records,
      edgeStates: (repo) => {
        asked.push("edgeStates");

        return records.edgeStates(repo);
      },
    },
    documentReadsOf(pushed),
    {
      ...itemGraphOf(pushed),
      edgesOf: (kb, source, name) => {
        asked.push(`edges ${name}`);

        return edgesOf!(kb, source, name);
      },
    },
    async (_repo, path) => (path === SPEC_PATH ? SPEC : null),
  );
}

const COMMIT = "a".repeat(40);

const TEST = {
  id: "t1",
  name: "counts rounds",
  file: "src/count.test.ts",
  startLine: 2,
  endLine: 6,
  spec: `${SPEC_PATH}#0`,
};

const DOC = {
  repo: REPO,
  path: SPEC_PATH,
  content: SPEC,
  commit: COMMIT,
  kind: "spec" as const,
};

const CODE_ITEMS = codeFileItems({
  repo: REPO,
  path: "src/count.ts",
  symbols: [
    {
      name: "count",
      kind: "function",
      exported: true,
      anchorHash: null,
      extends: [],
      implements: [],
      startLine: 1,
      endLine: 5,
      calls: [],
    },
  ],
  imports: [],
});

function deliveryFor(states: EdgeStates) {
  const phases = writePhasesOf(states);
  const files = testReportFiles(
    {
      repo: REPO,
      specs: new Map([[SPEC_PATH, SPEC]]),
      tests: [TEST],
      results: [
        {
          id: "t1",
          passed: true,
          covered: [{ file: "src/count.ts", startLine: 2, endLine: 4 }],
        },
      ],
      definitions: new Map([
        ["src/count.ts", [{ symbol: "count", start: 1, end: 5 }]],
      ]),
    },
    { phases },
  );
  const pushed = [
    ...CODE_ITEMS,
    ...files.flatMap((file) => file.items()),
    ...statementItems(DOC, (relation) => leftOutOfItems(phases, relation)),
  ];
  const sets = [
    docEdgeSet(DOC, phases),
    ...files.flatMap((file) => file.edgeSets().sets),
  ];

  return { pushed, sets };
}

const keyOf = (id: string) =>
  id.startsWith("code:") ? id.replace(/(\.\d+)+$/, "") : id.replace(/#.*$/, "");

function recordsOf(
  pushed: readonly StatementItem[],
  states: EdgeStates,
): MirroredDocRecords {
  return {
    listed: async (kind) =>
      kind === "spec" ? [{ repo: REPO, path: SPEC_PATH, status: null }] : [],
    docsSource: async () => ({ kbId: "kb", sourceId: "docs" }),
    coverageSource: async () => ({ kbId: "kb", sourceId: "cov" }),
    itemIds: async (_repo, key) =>
      pushed
        .map(({ externalId }) => externalId)
        .filter((id) => keyOf(id) === key),
    latestRun: async () => ({
      tests: [TEST],
      outcomes: { t1: true },
      anchoredAt: { [TEST.file]: COMMIT },
    }),
    edgeStates: async () => states,
    coverageBaseline: async () => NO_COVERAGE_BASELINE,
  };
}

function documentReadsOf(pushed: readonly StatementItem[]): DocumentReads {
  const stored = (externalId: string, content: string) => ({
    id: externalId,
    externalId,
    filename: externalId,
    status: "ready",
    docTime: null,
    version: 1,
    content,
  });

  return {
    documentByExternalId: async (_kb, source, id) => {
      if (source === "docs") {
        return id === `doc:${SPEC_PATH}`
          ? stored(id, docDocument(DOC).content ?? "")
          : null;
      }
      const found = pushed.find((one) => one.externalId === id);

      return found
        ? stored(id, JSON.stringify({ e: found.e, s: found.s }))
        : null;
    },
  };
}

function itemGraphOf(pushed: readonly StatementItem[]): GraphReads {
  const kinds = new Map(
    pushed.flatMap(({ e }) => e).map(([name, kind]) => [name, kind]),
  );
  const relations = pushed
    .flatMap(({ s: statements }) => statements)
    .filter(([, , , object]) => object !== null);
  const nodeOf = (name: string) => ({
    id: name,
    name,
    type_key: (kinds.get(name) ?? "")
      .replace(/(?<=.)([A-Z])/g, "_$1")
      .toLowerCase(),
    type_label: kinds.get(name) ?? null,
    degree: 1,
  });
  const factsOf = (id: string) =>
    relations.flatMap(([, subject, predicate, object]) =>
      [
        subject === id ? ["out", object as string] : null,
        object === id ? ["in", subject] : null,
      ].flatMap((end) =>
        end
          ? [
              {
                id: `${subject} ${predicate} ${object}`,
                direction: end[0],
                predicate_key: predicate,
                other_id: end[1],
                other_name: end[1],
                other_type: kinds.get(end[1]) ?? null,
                object_value: null,
                recorded_at: "2026-12-12T08:00:00Z",
                document_ids: [],
              },
            ]
          : [],
      ),
    );

  return {
    entitiesByName: async (_kb, name) =>
      [...kinds.keys()]
        .filter((known) => known.toLowerCase() === name.toLowerCase())
        .map((known) => {
          const node = nodeOf(known);

          return {
            id: node.id,
            name: node.name,
            typeKey: node.type_key,
            typeLabel: node.type_label,
            degree: 1,
          };
        }),
    entitiesContaining: async () => [],
    entityDetail: async (_kb, id) =>
      kinds.has(id)
        ? parseEntityDetail({ entity: nodeOf(id), facts: factsOf(id) })
        : null,
  };
}

function edgesReadOf(sets: readonly EdgeSet[]): GraphReads["edgesOf"] {
  return async (_kb, _source, name) =>
    sets.flatMap((set) =>
      set.edges
        .filter((edge) =>
          [edge.subject.name, edge.object.name].some(
            (end) => end.toLowerCase() === name.toLowerCase(),
          ),
        )
        .map((edge): ReadEdge => ({
          set: set.key,
          subject: edge.subject,
          predicate: edge.predicate,
          object: edge.object,
          subject_lines: edge.subject_lines ?? null,
          object_lines: edge.object_lines ?? null,
        })),
    );
}
