import type { LinkedStatement } from "../../spec-trace/statements-at.js";
import type {
  TracePort,
  TraceDocument,
  SpecSummary,
  AdrSummary,
  GlobalDocEntry,
  SpecGraph,
  SpecRing,
  CoveringTest,
  CodeCaller,
  GraphContextBlock,
  CoverageBaseline,
} from "./trace-port.js";
import { NO_COVERAGE_BASELINE } from "./trace-port.js";

export function noGraphMessage(service: string): string {
  return `${service} has no Dgraph client (LORE_DGRAPH_HTTP unset)`;
}

/** What a Utopia trace read answers on a deployment that cannot read Utopia. */
export function noUtopiaMessage(service: string): string {
  return `${service} has no Utopia reader (UTOPIA_API_URL or UTOPIA_TOKEN unset)`;
}

/** TracePort for a deployment with no graph: the reads that degrade to "nothing known" answer empty, the document reads refuse naming the service, or with the message given. */
export class NoGraphTrace implements TracePort {
  constructor(
    service: string,
    private readonly message: string = noGraphMessage(service),
  ) {}

  async listSpecs(): Promise<string[]> {
    throw this.refusal();
  }

  async specSummaries(): Promise<SpecSummary[]> {
    throw this.refusal();
  }

  async listAdrs(): Promise<string[]> {
    throw this.refusal();
  }

  async adrSummaries(): Promise<AdrSummary[]> {
    throw this.refusal();
  }

  async document(): Promise<TraceDocument> {
    throw this.refusal();
  }

  async source(): Promise<string | null> {
    throw this.refusal();
  }

  async graph(): Promise<SpecGraph> {
    throw this.refusal();
  }

  async ring(): Promise<SpecRing> {
    throw this.refusal();
  }

  async allSpecs(): Promise<GlobalDocEntry[]> {
    return [];
  }

  async allAdrs(): Promise<GlobalDocEntry[]> {
    return [];
  }

  async testsCovering(): Promise<CoveringTest[]> {
    throw this.refusal();
  }

  async statementsAt(): Promise<LinkedStatement[]> {
    throw this.refusal();
  }

  async callers(): Promise<CodeCaller[]> {
    return [];
  }

  async graphContext(): Promise<GraphContextBlock> {
    return { statements: [], adrRefs: [], testSelectors: [], truncated: false };
  }

  async coverageBaseline(): Promise<CoverageBaseline> {
    return NO_COVERAGE_BASELINE;
  }

  private refusal(): Error {
    return new Error(this.message);
  }
}
