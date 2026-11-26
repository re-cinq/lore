import type { DgraphClientPort } from "../../memory-store.js";
import { type TraceDocument } from "../../../domain/spec-trace/assemble-trace-document.js";
import {
  fetchTraceDocument,
  listSpecDocuments,
  listAdrDocuments,
  listSpecSummaries,
  listAdrSummaries,
  listAllSpecDocuments,
  listAllAdrDocuments,
  type SpecSummary,
  type AdrSummary,
  type GlobalDocEntry,
} from "../../spec-trace/trace-document-listing.js";
import { recomputeFile } from "../../spec-trace/recompute-spec-file.js";
import {
  fetchSpecGraph,
  fetchSpecRing,
  type SpecGraph,
  type SpecRing,
} from "../../spec-trace/spec-graph.js";
import {
  testsCovering,
  type CoveringTest,
  type CoverageTarget,
} from "../../spec-trace/tests-covering.js";
import {
  statementsAt,
  type LinkedStatement,
  type LineSpan,
} from "../../spec-trace/statements-at.js";
import {
  callersOf,
  type CallDirection,
  type CodeCaller,
} from "../../spec-trace/code-callers.js";
import {
  fetchGraphContext,
  type GraphContextBlock,
} from "../../spec-trace/graph-context.js";
import { readGraphBaseline } from "../../spec-trace/graph-baseline.js";
import type { CoverageBaseline, TracePort } from "./trace-port.js";

/** TracePort over the live spec-trace Dgraph — the same client the ingest path projects into. */
export class DgraphTrace implements TracePort {
  constructor(private readonly dgraph: DgraphClientPort) {}

  listSpecs(repo: string): Promise<string[]> {
    return listSpecDocuments(repo, this.dgraph);
  }

  specSummaries(repo: string): Promise<SpecSummary[]> {
    return listSpecSummaries(repo, this.dgraph);
  }

  listAdrs(repo: string): Promise<string[]> {
    return listAdrDocuments(repo, this.dgraph);
  }

  adrSummaries(repo: string): Promise<AdrSummary[]> {
    return listAdrSummaries(repo, this.dgraph);
  }

  document(repo: string, filePath: string): Promise<TraceDocument> {
    return fetchTraceDocument(repo, filePath, this.dgraph);
  }

  source(repo: string, filePath: string): Promise<string | null> {
    return recomputeFile(repo, filePath, this.dgraph);
  }

  graph(repo: string, filePath?: string): Promise<SpecGraph> {
    return fetchSpecGraph(repo, this.dgraph, filePath);
  }

  ring(repo: string, filePath: string): Promise<SpecRing> {
    return fetchSpecRing(repo, filePath, this.dgraph);
  }

  allSpecs(): Promise<GlobalDocEntry[]> {
    return listAllSpecDocuments(this.dgraph);
  }

  allAdrs(): Promise<GlobalDocEntry[]> {
    return listAllAdrDocuments(this.dgraph);
  }

  testsCovering(repo: string, target: CoverageTarget): Promise<CoveringTest[]> {
    return testsCovering(this.dgraph, repo, target);
  }

  statementsAt(repo: string, span: LineSpan): Promise<LinkedStatement[]> {
    return statementsAt(this.dgraph, repo, span);
  }

  callers(
    repo: string,
    symbol: string,
    direction: CallDirection,
  ): Promise<CodeCaller[]> {
    return callersOf(this.dgraph, repo, symbol, direction);
  }

  graphContext(
    repo: string,
    opts?: { limit?: number },
  ): Promise<GraphContextBlock> {
    return fetchGraphContext(this.dgraph, repo, opts);
  }

  /** `Repo.trace_commit`, stamped by the coverage ingest that wrote the ranges. */
  coverageBaseline(repo: string): Promise<CoverageBaseline> {
    return readGraphBaseline(this.dgraph, repo);
  }
}
