// The graph tab's force-graph and a spec's ring, built from documents derived from the mirror: each document is put in the shape the Dgraph query answers and flattened by the same code, so both adapters draw a spec alike.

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

type SpecRow = NonNullable<GraphResult["q"]>[number];
type StatementRow = NonNullable<SpecRow["stmts"]>[number];

const CRITERION = "acceptance-criterion";

/** The repo's spec force-graph over the given documents: each spec, its feature folder and its linked statements with their tests, code and ADRs. Covered files are not drawn: covered line ranges are read with the coverage reads. */
export function mirroredSpecGraph(
  repo: string,
  documents: TraceDocument[],
): SpecGraph {
  return flattenSpecGraph({
    q: documents
      .filter((document) => document.filePath !== "")
      .map((document) => specRowOf(repo, document)),
  });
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

function ringStatementOf(statement: TraceStatement) {
  return {
    uid: statement.uid,
    v: linksOf(statement, "test").length,
    "Statement.text": statement.text,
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
      .map((statement) => ({
        ...ownerRowOf(statement),
        "Statement.text": statement.text,
      })),
    acs: linked
      .filter((statement) => statement.kind === CRITERION)
      .map((statement) => ({
        ...ownerRowOf(statement),
        "AcceptanceCriterion.text": statement.text,
      })),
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
