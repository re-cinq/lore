// The graph tab's force-graph, a spec's ring and the repo's coupling block, built from documents derived from the mirror: each document is put in the shape the Dgraph query answers and flattened or ranked by the same code, so both adapters answer alike.

import { featureDirOf } from "../../../domain/spec-trace/feature-dir.js";
import { adrNumberFromPath } from "../../../domain/spec-trace/adr-refs.js";
import { fileName } from "../../../domain/utopia/names.js";
import type {
  TraceDocument,
  TraceLinkKind,
  TraceLinkRef,
  TraceStatement,
} from "../../../domain/spec-trace/assemble-trace-document.js";
import {
  flattenSpecGraph,
  flattenSpecRing,
  type RingResult,
  type SpecGraph,
  type SpecRing,
} from "../../spec-trace/spec-graph.js";
import type { GraphResult } from "../../spec-trace/spec-graph-flatten.js";
import { rankOf, recurringRanks } from "./trace-statement-ranks.js";
import {
  assembleGraphContext,
  type GraphContextBlock,
  type GraphContextResult,
} from "../../spec-trace/graph-context.js";

type SpecRow = NonNullable<GraphResult["q"]>[number];
type StatementRow = NonNullable<SpecRow["stmts"]>[number];
type ContextRow = NonNullable<GraphContextResult["q"]>[number];

const CRITERION = "acceptance-criterion";

/** The repo's spec force-graph over the given documents: each spec, its feature folder and its linked statements with their tests, code and ADRs, a statement whose words recur in its document with its rank among them. Covered files are not drawn: covered line ranges are read with the coverage reads. */
export function mirroredSpecGraph(
  repo: string,
  documents: TraceDocument[],
): SpecGraph {
  const graph = flattenSpecGraph({
    q: documents
      .filter((document) => document.filePath !== "")
      .map((document) => specRowOf(repo, document)),
  });
  const ranks = recurringRanks(documents);

  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const rank = rankOf(node, ranks);

      return rank === undefined ? node : { ...node, rank };
    }),
  };
}

/** One spec's sections and its statements, each tested when a test validates it. */
export function mirroredSpecRing(document: TraceDocument): SpecRing {
  const ring: RingResult = {
    q: [
      {
        uid: document.filePath,
        sections: document.sections.map((section) => ({
          uid: section.uid,
          "Section.heading": section.heading,
        })),
        stmts: document.statements
          .filter((statement) => statement.kind !== CRITERION)
          .map(ringStatementOf),
      },
    ],
  };

  return flattenSpecRing(document.filePath === "" ? {} : ring);
}

/** The repo's statements linked to a test, code or an ADR, each with its spec, section, tests and ADRs, ranked and capped as the graph's coupling block is. Acceptance criteria are left out, as the graph keeps them apart from the statements. */
export function mirroredGraphContext(
  documents: TraceDocument[],
  opts: { limit?: number } = {},
): GraphContextBlock {
  return assembleGraphContext({ q: documents.flatMap(contextRowsOf) }, opts);
}

function contextRowsOf(document: TraceDocument): ContextRow[] {
  const headings = new Map(document.sections.map((s) => [s.uid, s.heading]));
  const spec = {
    "Spec.file_path": document.filePath,
    "Spec.title": document.title,
  };

  return document.statements
    .filter((s) => s.kind !== CRITERION && s.links.length > 0)
    .map((statement) => ({
      ...contextFieldsOf(statement),
      spec,
      section: { "Section.heading": headings.get(statement.sectionUid ?? "") },
    }));
}

function contextFieldsOf(statement: TraceStatement) {
  return {
    uid: statement.uid,
    "Statement.xid": statement.uid,
    "Statement.ordinal": statement.ordinal,
    "Statement.text": statement.text,
    "Statement.testability": statement.testability,
    "Statement.violated": statement.violated,
    vb: linksOf(statement, "test").map(({ path }) => ({
      "TestChunk.file_path": path,
    })),
    db: linksOf(statement, "adr").map(({ path }) => ({
      "ADR.file_path": path,
    })),
  };
}

function ringStatementOf(statement: TraceStatement) {
  return {
    uid: statement.uid,
    v: linksOf(statement, "test").length,
    "Statement.text": statement.text,
    "Statement.ordinal": statement.ordinal,
    ...(statement.sectionUid ? { sec: { uid: statement.sectionUid } } : {}),
  };
}

function specRowOf(repo: string, document: TraceDocument): SpecRow {
  const linked = document.statements.filter((s) => s.links.length > 0);

  return {
    uid: `spec|${fileName(repo, document.filePath)}`,
    "Spec.file_path": document.filePath,
    ...featureRowOf(repo, document.filePath),
    stmts: linked
      .filter((statement) => statement.kind !== CRITERION)
      .map(statementRowOf),
    acs: linked
      .filter((statement) => statement.kind === CRITERION)
      .map(criterionRowOf),
  };
}

function statementRowOf(statement: TraceStatement) {
  return {
    ...ownerRowOf(statement),
    "Statement.text": statement.text,
    "Statement.ordinal": statement.ordinal,
  };
}

function criterionRowOf(statement: TraceStatement) {
  return {
    ...ownerRowOf(statement),
    "AcceptanceCriterion.text": statement.text,
    "AcceptanceCriterion.ordinal": statement.ordinal,
  };
}

/** The feature folder a spec hangs under, none for a file at the repo's root. */
function featureRowOf(repo: string, path: string): Pick<SpecRow, "feature"> {
  const feature = featureDirOf(path);

  return feature === null
    ? {}
    : {
        feature: {
          uid: `feature|${fileName(repo, feature)}`,
          "Feature.path": feature,
        },
      };
}

/** The statement's tests, one node per test file, its code, drawn per file, and its ADRs. */
function ownerRowOf(
  statement: TraceStatement,
): Omit<StatementRow, "Statement.text"> {
  return {
    uid: statement.uid,
    vb: linksOf(statement, "test").map((link) => ({
      uid: `test|${link.path}`,
      "TestChunk.file_path": link.path,
      "TestChunk.test_name": link.detail,
      "TestChunk.start_line": link.line,
    })),
    ib: linksOf(statement, "code").map((link) => ({
      uid: `code|${link.path}#${link.line ?? ""}`,
      "CodeChunk.file_path": link.path,
      "CodeChunk.start_line": link.line,
    })),
    db: linksOf(statement, "adr").map(adrRowOf),
  };
}

function adrRowOf(link: TraceLinkRef & { path: string }) {
  return {
    uid: `adr|${link.path}`,
    "ADR.file_path": link.path,
    "ADR.number": adrNumberFromPath(link.path) ?? undefined,
  };
}

function linksOf(
  statement: TraceStatement,
  kind: TraceLinkKind,
): Array<TraceLinkRef & { path: string }> {
  return statement.links.filter(
    (link): link is TraceLinkRef & { path: string } =>
      link.kind === kind && link.path !== undefined,
  );
}
