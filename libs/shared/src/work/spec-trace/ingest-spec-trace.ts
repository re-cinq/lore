/** End-to-end spec-traceability-graph wiring for a test report of the repo's default branch: the ingress projects no other branch's report (ADR-052, 2026-11-25). */

import type { DgraphClientPort } from "../../outbound/spec-trace/deps.js";
import { enforceTrue } from "../../lib/enforce.js";
import { mainScope } from "../../domain/spec-trace/trace-scope.js";
import { ingestTestReport, type TestReport } from "./ingest-test-report.js";

/** Normalized graph effect of one ingest, surfaced for logging + audit. */
export interface SpecTraceOutcome {
  kind: string;
  testChunks: number;
  validatedBy: number;
  violated: number;
  coverageNodes: number;
  coversEdges: number;
}

export async function ingestSpecTrace(
  dgraph: DgraphClientPort,
  repo: string,
  kind: string,
  payload: unknown,
): Promise<SpecTraceOutcome> {
  enforceTrue(
    kind === "test-report",
    Error,
    `ingestSpecTrace: unrecognized kind "${kind}"`,
  );
  const result = await ingestTestReport(
    dgraph,
    mainScope(repo),
    payload as TestReport,
  );

  return { kind, ...result };
}
