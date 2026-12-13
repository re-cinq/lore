import { describe, it, expect } from "vitest";
import type {
  TraceDocument,
  TraceStatement,
} from "../../../domain/spec-trace/assemble-trace-document.js";
import type { ReadEdge } from "../../utopia/utopia-edge-reads.js";
import { mirroredFile, statementLookup } from "./trace-utopia-files.js";
import type { UtopiaCodeGraph } from "./utopia-code-graph.js";
import {
  edgeTraceReads,
  edgesMeeting,
  statementsOfEdge,
} from "./trace-utopia-edge-reads.js";

const REPO = "re-cinq/lore";
const SPEC = "specs/a.md";
const at = (path: string) => `${REPO}:${path}`;

const FILE = [
  "The counter is quick. It resets at ten.",
  "",
  "- FR2 — It counts rounds.",
  "",
  "## Acceptance Criteria",
  "",
  "- It shows the count.",
  "",
].join("\n");

const statement = (ordinal: number, key: string, text: string) =>
  ({ uid: `${at(SPEC)}#s:${key}`, ordinal, text }) as TraceStatement;

const DOCUMENT = {
  statements: [
    statement(0, "quick", "The counter is quick."),
    statement(1, "resets", "It resets at ten."),
    statement(2, "fr2", "FR2 — It counts rounds."),
    statement(3, "shows-ac", "It shows the count."),
  ],
} as TraceDocument;

const edge = (fields: Partial<ReadEdge>): ReadEdge => ({
  set: "doc:specs/a.md",
  subject: { name: at(SPEC), kind: "Spec" },
  predicate: "implemented_by",
  object: { name: at("src/run.ts"), kind: "SourceFile" },
  subject_lines: null,
  object_lines: null,
  ...fields,
});

function readsOf(edges: ReadEdge[] = [], asked: string[] = []) {
  return edgeTraceReads(
    REPO,
    async () => edges,
    async (path) => {
      asked.push(`document ${path}`);

      return { file: FILE, document: DOCUMENT };
    },
    async (path) => {
      asked.push(`definitions ${path}`);

      return [
        { anchorHash: "1a2b3c4d", start: 40 },
        { anchorHash: null, start: 12 },
      ];
    },
  );
}

const textsOf = async (fields: Partial<ReadEdge>) =>
  (await statementsOfEdge(readsOf(), edge(fields))).map(({ text }) => text);

describe("an edge's ends resolved when it is read", () => {
  it("resolves a statement end to exactly the statement its reference names in the document as it stands, whatever lines the edge stored and whatever case the name is read in", async () => {
    expect([
      await textsOf({
        subject_lines: [3, 3],
        subject_ref: `${at(SPEC)}#s:resets`,
      }),
      await textsOf({
        subject_lines: [1, 1],
        subject_ref: `${at(SPEC).toUpperCase()}#S:FR2`,
      }),
    ]).toEqual([["It resets at ten."], ["FR2 — It counts rounds."]]);
  });

  it("falls back to the statements on the edge's lines when it carries no reference or its reference names no statement of the document any more, and to none without lines", async () => {
    const both = ["The counter is quick.", "It resets at ten."];

    expect([
      await textsOf({ subject_lines: [1, 1] }),
      await textsOf({
        subject_lines: [1, 1],
        subject_ref: `${at(SPEC)}#s:gone`,
      }),
      await textsOf({ subject_ref: `${at(SPEC)}#s:gone` }),
    ]).toEqual([both, both, []]);
  });

  it("answers no statement for a reference the document gives an acceptance criterion, as the item read does, instead of the statements on its lines", async () => {
    expect(
      await textsOf({
        subject_lines: [1, 1],
        subject_ref: `${at(SPEC)}#s:shows`,
      }),
    ).toEqual([]);
  });

  it("meets a span by the line the definition carrying a code link's hash stands on now, and by the stored line for a hash no definition carries or an edge without one", async () => {
    const edges = [
      edge({ object_lines: [39, 39], object_ref: "1a2b3c4d" }),
      edge({ object_lines: [39, 39], object_ref: "ffffffff" }),
      edge({ object_lines: [39, 39] }),
      edge({ object_ref: "1a2b3c4d", subject_ref: "no stored line" }),
    ];
    const metAt = async (line: number) =>
      (
        await edgesMeeting(
          readsOf(edges),
          { file: "src/run.ts", startLine: line, endLine: line },
          () => true,
        )
      ).map((met) => edges.indexOf(met));

    expect([await metAt(40), await metAt(39)]).toEqual([
      [0, 3],
      [1, 2],
    ]);
  });

  it("places a hashed code link on the definition nearest its stored line when several definitions carry its hash", async () => {
    const linked = edge({ object_lines: [44, 44], object_ref: "1a2b3c4d" });
    const reads = edgeTraceReads(
      REPO,
      async () => [linked],
      async () => ({ file: FILE, document: DOCUMENT }),
      async () =>
        [10, 40, 90].map((start) => ({ anchorHash: "1a2b3c4d", start })),
    );
    const met = async (line: number) =>
      (
        await edgesMeeting(
          reads,
          { file: "src/run.ts", startLine: line, endLine: line },
          () => true,
        )
      ).length;

    expect([
      await met(10),
      await met(40),
      await met(44),
      await met(90),
    ]).toEqual([0, 1, 0, 0]);
  });

  it("derives a document once for every edge that names a statement of it, and reads a file's definitions only for an edge that cites a line by hash", async () => {
    const asked: string[] = [];
    const reads = readsOf([edge({ object_lines: [39, 39] })], asked);
    const span = { file: "src/run.ts", startLine: 39, endLine: 39 };

    await statementsOfEdge(reads, edge({ subject_lines: [1, 1] }));
    await statementsOfEdge(reads, edge({ subject_ref: `${at(SPEC)}#s:fr2` }));
    await statementsOfEdge(reads, edge({ subject_lines: [3, 3] }));
    await edgesMeeting(reads, span, () => true);

    expect(asked).toEqual([`document ${SPEC}`]);
  });

  it("resolves no statement for an end on a document that is no spec, by its reference or by its lines, as the item read finds none by its name", async () => {
    const adr = "adrs/ADR-001-ten.md";
    const name = `${at(adr)}#s:fr2`;
    const context = {
      repo: REPO,
      adrPaths: [adr],
      run: undefined,
      code: null,
      specAt: async () => null,
      fetchText: async () =>
        `File: ${adr}\nRepository: ${REPO}\nKind: adr\n\n${FILE}`,
    };
    const reads = edgeTraceReads(
      REPO,
      async () => [],
      (path) => mirroredFile(context, path),
    );
    const on = (fields: Partial<ReadEdge>) =>
      statementsOfEdge(
        reads,
        edge({ subject: { name: at(adr), kind: "Adr" }, ...fields }),
      );
    const graph = { pathOf: (named: string) => named.slice(REPO.length + 1) };

    expect([
      await on({ subject_ref: name }),
      await on({ subject_lines: [1, 3] }),
      await on({ subject_ref: name, subject_lines: [1, 3] }),
      await statementLookup(context, graph as UtopiaCodeGraph)(name),
    ]).toEqual([[], [], [], null]);
  });
});
