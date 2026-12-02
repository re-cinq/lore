import type { PipelineRepositories } from "../pipeline/pipeline-repositories.js";
import type { TracePort } from "../trace/trace-port.js";
import type { RunsPort } from "../runs/runs-port.js";

/** Optional injected clients for capabilities beyond pg+dgraph. */
export interface ProjectProviders {
  /** Org-wide pipeline bundle (avoid per-request construction). */
  pipeline?: PipelineRepositories;
  /** The spec-traceability graph reads; Dgraph over the Project's client when absent. */
  trace?: TracePort;
  /** The floor's runs; the process's floor client when absent, or a port refusing every call on a deployment with no floor. */
  runs?: RunsPort;
}
