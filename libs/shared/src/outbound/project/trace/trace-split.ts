// A trace port whose document and listing reads go to one adapter and whose coverage, statement, caller and graph-context reads go to another.

import type {
  LinkedStatement,
  LineSpan,
} from "../../spec-trace/statements-at.js";
import type {
  AdrSummary,
  CallDirection,
  CodeCaller,
  CoverageTarget,
  CoveringTest,
  GlobalDocEntry,
  GraphContextBlock,
  SpecGraph,
  SpecRing,
  SpecSummary,
  TraceDocument,
  TraceDocumentReads,
  TracePort,
} from "./trace-port.js";

export class SplitTrace implements TracePort {
  constructor(
    private readonly documents: TraceDocumentReads,
    private readonly rest: TracePort,
  ) {}

  listSpecs(repo: string): Promise<string[]> {
    return this.documents.listSpecs(repo);
  }

  specSummaries(repo: string): Promise<SpecSummary[]> {
    return this.documents.specSummaries(repo);
  }

  listAdrs(repo: string): Promise<string[]> {
    return this.documents.listAdrs(repo);
  }

  adrSummaries(repo: string): Promise<AdrSummary[]> {
    return this.documents.adrSummaries(repo);
  }

  document(repo: string, filePath: string): Promise<TraceDocument> {
    return this.documents.document(repo, filePath);
  }

  source(repo: string, filePath: string): Promise<string | null> {
    return this.documents.source(repo, filePath);
  }

  graph(repo: string, filePath?: string): Promise<SpecGraph> {
    return this.documents.graph(repo, filePath);
  }

  ring(repo: string, filePath: string): Promise<SpecRing> {
    return this.documents.ring(repo, filePath);
  }

  allSpecs(): Promise<GlobalDocEntry[]> {
    return this.documents.allSpecs();
  }

  allAdrs(): Promise<GlobalDocEntry[]> {
    return this.documents.allAdrs();
  }

  statementsAt(repo: string, span: LineSpan): Promise<LinkedStatement[]> {
    return this.rest.statementsAt(repo, span);
  }

  testsCovering(
    repo: string,
    target: CoverageTarget,
    branch?: string,
  ): Promise<CoveringTest[]> {
    return this.rest.testsCovering(repo, target, branch);
  }

  callers(
    repo: string,
    symbol: string,
    direction: CallDirection,
  ): Promise<CodeCaller[]> {
    return this.rest.callers(repo, symbol, direction);
  }

  graphContext(
    repo: string,
    opts?: { limit?: number },
  ): Promise<GraphContextBlock> {
    return this.rest.graphContext(repo, opts);
  }
}
