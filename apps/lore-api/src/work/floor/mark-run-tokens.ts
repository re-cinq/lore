// Marks installation tokens for revocation once their run has ended, was cancelled or is unknown to the floor; an unreachable floor marks nothing (specs/machine-callers-own-credentials FR-455, FR-479, FR-480, FR-481).
import type { FloorClient } from "@re-cinq/floor-client";
import type { PgPool } from "@re-cinq/lore-shared";
import {
  markRunTokens,
  runIdsWithLiveTokens,
} from "../../outbound/installation-token-store.js";

export type MarkRunsFloor = Pick<FloorClient, "runs">;

export const MARK_RUN_TOKENS_INTERVAL_MS = 60_000;

/** Runs a pass every minute; returns the stop function. */
export function startMarkRunTokensWorker(
  getPool: () => Pick<PgPool, "query"> | null,
  floor: () => MarkRunsFloor,
): () => void {
  const timer = setInterval(
    singleFlightPass(getPool, floor),
    MARK_RUN_TOKENS_INTERVAL_MS,
  );

  timer.unref();

  return () => clearInterval(timer);
}

function singleFlightPass(
  getPool: () => Pick<PgPool, "query"> | null,
  floor: () => MarkRunsFloor,
): () => void {
  let running = false;

  return () => {
    const db = getPool();

    if (!db || running) {
      return;
    }
    running = true;
    markRunTokensPass(db, floor())
      .catch(warnPassFailed)
      .finally(() => {
        running = false;
      });
  };
}

function warnPassFailed(error: unknown): void {
  console.warn("[mark-run-tokens] pass failed", error);
}

/** One pass: asks the floor about each run holding a live token and marks the rows of those that finished or are unknown. A run whose lookup fails is left for the next pass. */
export async function markRunTokensPass(
  db: Pick<PgPool, "query">,
  floor: MarkRunsFloor,
): Promise<void> {
  for (const runId of await runIdsWithLiveTokens(db)) {
    try {
      const found = await floor.runs.get(runId);

      if (found === null || found.run.finishedAt !== null) {
        await markRunTokens(db, runId);
      }
    } catch (error) {
      console.warn(`[mark-run-tokens] floor lookup failed for ${runId}`, error);
    }
  }
}
