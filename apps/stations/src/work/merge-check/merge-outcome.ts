// What a merged or rejected task does to the memory behind it and to its repo's trust.

import { pipeline, settings, memoryLifecycle } from "../../outbound/queues.js";
import { nextTrust, type TrustState } from "../lib/trust-ladder.js";

/** Boost or penalize task facts/memories by PR outcome. */
export async function applyOutcomeFeedback(
  taskId: string,
  action: "boost" | "penalize",
): Promise<void> {
  try {
    const refs = await pipeline().taskQueue.contextRefs(taskId);

    if (!refs) {
      return;
    }
    const factIds = refs.fact_ids ?? [];
    const memoryIds = refs.memory_ids ?? [];

    await (action === "boost"
      ? memoryLifecycle().boostContributors(factIds, memoryIds)
      : memoryLifecycle().penalizeContributors(factIds, memoryIds));
    await recordFeedback(taskId, action, factIds, memoryIds);
  } catch {
    /* outcome feedback is best-effort */
  }
}

// The audit entry for what the outcome did to the contributing facts and memories. Swallows its own failure: the boost or penalty has already landed, and losing the record of it is not a reason to report the feedback as failed.
async function recordFeedback(
  taskId: string,
  action: "boost" | "penalize",
  factIds: string[],
  memoryIds: string[],
): Promise<void> {
  await memoryLifecycle()
    .writeAuditLog({
      agentId: "merge-check",
      operation: "outcome-feedback",
      metadata: {
        task_id: taskId,
        action,
        fact_count: factIds.length,
        memory_count: memoryIds.length,
      },
    })
    .catch(() => {});
}

/** Bank one successful merge for progressive trust promotion. */
export async function promoteTrust(targetRepo: string): Promise<void> {
  try {
    await bankMerge(targetRepo);
  } catch {
    /* trust promotion is best-effort */
  }
}

// Moves the repo's trust one merge forward, writing the `trust` key alone, so a change to another key made after the read, such as a relation's edge state, stays. A repo with no settings row and a decision that holds are both no-ops: trust is banked, not inferred, so a repo Lore knows nothing about does not start climbing.
async function bankMerge(targetRepo: string): Promise<void> {
  const repoSettings = await settings().rawSettings(targetRepo);

  if (!repoSettings) {
    return;
  }
  const trust = repoSettings.trust as TrustState | undefined;
  const decision = nextTrust(trust);

  if (decision.hold) {
    return;
  }

  const banked = promotedTrust(trust, decision);

  await settings().setSetting(targetRepo, "trust", banked);

  if (decision.promoted) {
    console.log(
      `[job] merge-check: ${targetRepo} trust promoted to ${decision.level}`,
    );
  }
}

// The trust block after banking one merge. `promoted_at` is stamped only on an actual promotion — every merge moves the count, but only the one that crosses a tier is a moment worth dating.
function promotedTrust(
  trust: TrustState | undefined,
  decision: ReturnType<typeof nextTrust>,
) {
  return {
    ...trust,
    level: decision.level,
    successful_tasks: decision.successfulTasks,
    ...(decision.promoted ? { promoted_at: new Date().toISOString() } : {}),
  };
}
