import { describe, it, expect } from "vitest";
import { parseEdgePhases } from "../edges/edge-phases.js";
import { docEdgeSet } from "./doc-edges.js";
import { statementItems } from "./doc-statements.js";

const SPEC = [
  "## Runs",
  "",
  "- FR1 — Counts rounds. ([validated by counts rounds](../../src/a.test.ts#L7), [run](../../src/run.ts#L12))",
  "- FR2 — Stops at ten. ([ADR-001](../../adrs/ADR-001-ten.md))",
  "",
].join("\n");

const input = {
  repo: "re-cinq/lore",
  path: "specs/runs/spec.md",
  content: SPEC,
  commit: "0123456789abcdef0123456789abcdef01234567",
  kind: "spec" as const,
};

const ALL = "validated_by:edges,implemented_by:edges,decided_by:edges";

const end = (path: string, kind = "SourceFile") => ({
  name: `re-cinq/lore:${path}`,
  kind,
});

const FR1 = "re-cinq/lore:specs/runs/spec.md#s:fr1";

const FR2 = "re-cinq/lore:specs/runs/spec.md#s:fr2";

describe("a document's links as one edge set", () => {
  it("relates each statement's own lines to the test, the code and the ADR its links name, at the lines they cite", () => {
    const spec = end("specs/runs/spec.md", "Spec");

    expect(docEdgeSet(input, parseEdgePhases(ALL))).toEqual({
      key: "doc:specs/runs/spec.md",
      edges: [
        {
          subject: spec,
          predicate: "decided_by",
          object: end("adrs/ADR-001-ten.md", "Adr"),
          subject_lines: [4, 4],
          subject_ref: FR2,
        },
        {
          subject: spec,
          predicate: "implemented_by",
          object: end("src/run.ts"),
          subject_lines: [3, 3],
          object_lines: [12, 12],
          subject_ref: FR1,
        },
        {
          subject: spec,
          predicate: "validated_by",
          object: end("src/a.test.ts"),
          subject_lines: [3, 3],
          object_lines: [7, 7],
          subject_ref: FR1,
          object_ref: "re-cinq/lore:src/a.test.ts::counts rounds",
        },
      ],
    });
  });

  it("names a statement by the name its item has and a code link by the hash it cites, so of two sentences on one line only the linked one is named", () => {
    const content =
      "It counts rounds. It stops at ten. ([`run@1a2b3c4d`](../../src/run.ts#L12))\n";
    const linked = statementItems({ ...input, content })
      .flatMap((pushed) => pushed.s)
      .find((row) => row[2] === "text" && String(row[4]).includes("stops"));
    const { edges } = docEdgeSet({ ...input, content }, parseEdgePhases(ALL));

    expect(
      edges.map((edge) => [
        edge.subject_lines,
        edge.subject_ref,
        edge.object_lines,
        edge.object_ref,
      ]),
    ).toEqual([[[1, 1], linked?.[1], [12, 12], "1a2b3c4d"]]);
  });

  it("leaves the moved links out of the statement items and keeps each statement's words", () => {
    const moved = parseEdgePhases(ALL);
    const statements = statementItems(input, (relation) => moved.has(relation));
    const phrases = statements.flatMap((pushed) =>
      pushed.s.map((row) => row[2]),
    );

    expect({
      links: phrases.filter((phrase) =>
        ["validated_by", "implemented_by", "decided_by"].includes(phrase),
      ),
      words: phrases.filter((phrase) => phrase === "text").length,
    }).toEqual({ links: [], words: 2 });
  });

  it("writes no edge for a relation still in the items", () => {
    expect(
      docEdgeSet(input, parseEdgePhases("implemented_by:drain")).edges,
    ).toEqual([]);
  });
});
