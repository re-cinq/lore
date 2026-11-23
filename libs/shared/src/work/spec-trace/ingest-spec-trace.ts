/** End-to-end spec-traceability-graph wiring for a test report: writes it into `main` or into a branch overlay, by whether the payload names an overlay branch. */

import type { DgraphClientPort } from "../../outbound/spec-trace/deps.js";
import { enforceTrue } from "../../lib/enforce.js";
import {
  isOverlay,
  mainScope,
  overlayScope,
  type TraceScope,
} from "../../domain/spec-trace/trace-scope.js";
import { ingestTestReport, type TestReport } from "./ingest-test-report.js";
import { upsertOverlay } from "./overlay.js";

/** Normalized graph effect of one ingest, surfaced for logging + audit. */
export interface SpecTraceOutcome {
  kind: string;
  testChunks: number;
  validatedBy: number;
  violated: number;
  coverageNodes: number;
  coversEdges: number;
  /** The branch whose overlay this ingest wrote into; absent when it wrote `main`. */
  overlayBranch?: string;
}

/** The fields a test report may carry to place itself on a branch rather than on `main`. `overlayBranch` is set by the ingress that knows the repo's default branch; a bare `branch` is only what the producer reported, and on its own writes `main`. */
interface ScopedPayload {
  overlayBranch?: string;
  commit?: string;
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
  const scoped = (payload ?? {}) as ScopedPayload;
  const scope = scopeFor(repo, scoped);

  await anchorOverlay(dgraph, scope, scoped);
  const result = await ingestTestReport(dgraph, scope, payload as TestReport);
  const outcome = { kind, ...result };

  return scope.branch ? { ...outcome, overlayBranch: scope.branch } : outcome;
}

/** Stamps the branch's overlay anchor with the head its ranges are expressed in, BEFORE the chunks land, so a crashed ingest still leaves an anchor the sweep can find and drop. */
async function anchorOverlay(
  dgraph: DgraphClientPort,
  scope: TraceScope,
  payload: ScopedPayload,
): Promise<void> {
  if (!isOverlay(scope)) {
    return;
  }
  await upsertOverlay(dgraph, scope, { headCommit: payload.commit ?? "" });
}

/** Where this payload writes: its branch's overlay when it names an overlay branch, else the repo's `main` graph. */
function scopeFor(repo: string, payload: ScopedPayload): TraceScope {
  return payload.overlayBranch
    ? overlayScope(repo, payload.overlayBranch)
    : mainScope(repo);
}
