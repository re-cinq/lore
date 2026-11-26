import type { TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import type {
  SpecSummary,
  AdrSummary,
  GlobalDocEntry,
} from "../../spec-trace/trace-document-listing.js";
import type { SpecGraph, SpecRing } from "../../spec-trace/spec-graph.js";
import type {
  CoveringTest,
  CoverageTarget,
} from "../../spec-trace/tests-covering.js";
import type {
  LinkedStatement,
  LineSpan,
} from "../../spec-trace/statements-at.js";
import type {
  CallDirection,
  CodeCaller,
} from "../../spec-trace/code-callers.js";
import type { GraphContextBlock } from "../../spec-trace/graph-context.js";

export type {
  TraceDocument,
  SpecSummary,
  AdrSummary,
  GlobalDocEntry,
  SpecGraph,
  SpecRing,
  CoveringTest,
  CoverageTarget,
  CallDirection,
  CodeCaller,
  GraphContextBlock,
};

/** The commit the store's coverage ranges are expressed in: the one whose test report last wrote them, as the store recorded it once the write held. */
export interface CoverageBaseline {
  commit: string | null;
  /** ISO-8601 time the store recorded it. */
  at: string | null;
  source: "repo-stamp" | "utopia-mirror" | "none";
  /** Source files whose definitions the store mirrored again after it recorded the baseline: coverage it counts from a definition's first line cannot be placed on the baseline's lines for them. Absent when there are none, and from a store that keeps absolute lines. */
  movedFiles?: string[];
}

export const NO_COVERAGE_BASELINE: CoverageBaseline = {
  commit: null,
  at: null,
  source: "none",
};

/** The reads about one document and the lists of documents, which the Utopia adapter answers as well as the Dgraph one. */
export interface TraceDocumentReads {
  /** Spec document paths the graph holds for the repo. */
  listSpecs(repo: string): Promise<string[]>;
  /** Card summaries (title/description/coverage) for the repo's specs. */
  specSummaries(repo: string): Promise<SpecSummary[]>;
  /** ADR document paths the graph holds for the repo. */
  listAdrs(repo: string): Promise<string[]>;
  /** Card summaries (title/description) for the repo's ADRs. */
  adrSummaries(repo: string): Promise<AdrSummary[]>;
  /** One spec's ordered Section/Statement structure + links + coverage. */
  document(repo: string, filePath: string): Promise<TraceDocument>;
  /** Byte-exact source of any ingested document, reassembled from its Block nodes; null if never projected. */
  source(repo: string, filePath: string): Promise<string | null>;
  /** The repo's spec force-graph (Specs + linked Statements + test/code/ADR nodes), scoped to `filePath` when given. */
  graph(repo: string, filePath?: string): Promise<SpecGraph>;
  /** One spec's two-ring structure (sections + per-statement coverage) for graph expansion. */
  ring(repo: string, filePath: string): Promise<SpecRing>;
  /** Every spec of every repo with its status pill, for the global viewer. */
  allSpecs(): Promise<GlobalDocEntry[]>;
  /** Every ADR of every repo with its status pill, for the global viewer. */
  allAdrs(): Promise<GlobalDocEntry[]>;
}

/** Seam between the Project facade and the spec-traceability graph, Dgraph's or the Utopia mirror's (`LORE_TRACE_BACKEND`). */
export interface TracePort extends TraceDocumentReads {
  /** The spec statements that reach a span of one file on main. */
  statementsAt(repo: string, span: LineSpan): Promise<LinkedStatement[]>;
  /** Test files whose run on the default branch exercises a source span. */
  testsCovering(repo: string, target: CoverageTarget): Promise<CoveringTest[]>;
  /** One hop of the call graph: the definitions that call `symbol`, or that it calls. */
  callers(
    repo: string,
    symbol: string,
    direction: CallDirection,
  ): Promise<CodeCaller[]>;
  /** The repo's coupled spec statements, ranked by signal and capped at `limit`. */
  graphContext(
    repo: string,
    opts?: { limit?: number },
  ): Promise<GraphContextBlock>;
  /** The commit the coverage `testsCovering` reads was written from; none when the store holds no coverage it can vouch for. */
  coverageBaseline(repo: string): Promise<CoverageBaseline>;
}
