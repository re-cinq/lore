// The record of one default-branch test report's real effect on the traceability graph: a log line and a `spec_trace_ingest` audit row.

import type { SpecTraceOutcome } from "@re-cinq/lore-shared";
import type { IngestDeltaDeps } from "./ingest-delta-deps.js";

/** The one-line log and the `spec_trace_ingest` audit row for one report's real graph effect; an audit failure is logged, never failing the ingest the graph has already absorbed. */
export async function recordSpecTraceIngest(
  deps: IngestDeltaDeps,
  repo: string,
  commit: string,
  outcome: SpecTraceOutcome,
): Promise<void> {
  const { testChunks, validatedBy, violated, coverageNodes, coversEdges } =
    outcome;

  console.log(
    `spec-trace ingest: repo=${repo} commit=${commit.slice(0, 9)} testChunks=${testChunks} validatedBy=${validatedBy} violated=${violated} coverageNodes=${coverageNodes} coversEdges=${coversEdges}`,
  );
  await writeSpecTraceAudit(deps, repo, commit, outcome);
}

async function writeSpecTraceAudit(
  deps: IngestDeltaDeps,
  repo: string,
  commit: string,
  outcome: SpecTraceOutcome,
): Promise<void> {
  const payload = { commit, ...outcome };

  try {
    await deps.audit({ event_type: "spec_trace_ingest", repo, payload });
  } catch (error) {
    console.error(`spec-trace ingest: audit write failed for ${repo}`, error);
  }
}
