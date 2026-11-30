/** Registry of every station; missing entry = compile error, preventing "unknown station type" at pod runtime. */

import type { StationModule } from "./lib/station.js";
import { anthropicCostSync } from "./anthropic-cost-sync/manifest.js";
import { ingestSecretRepairStation } from "./ingest-secret-repair/manifest.js";
import { importanceDecayStation } from "./importance-decay/manifest.js";
import { memoryTtl } from "./memory-ttl/manifest.js";
import { mergeCheck } from "./merge-check/manifest.js";
import { specUpkeepTickStation } from "./spec-upkeep-tick/manifest.js";
import { digestTickStation } from "./digest-tick/manifest.js";
import { changelogTickStation } from "./changelog-tick/manifest.js";
import { releaseTickStation } from "./release-tick/manifest.js";
import { mirrorSyncTickStation } from "./mirror-sync-tick/manifest.js";
import { loopTickStation } from "./loop-tick/manifest.js";
import { loopReap } from "./loop-reap/manifest.js";
import { blockedReason } from "./blocked-reason/manifest.js";
import { busPrune } from "./bus-prune/manifest.js";
import { prBlockedReasonsPrune } from "./pr-blocked-reasons-prune/manifest.js";
import { telemetryPrune } from "./telemetry-prune/manifest.js";
import { azureCostSync } from "./azure-cost-sync/manifest.js";
import { gcpCostSync } from "./gcp-cost-sync/manifest.js";
import { consolidationStation } from "./consolidation/manifest.js";
import { prReadyCheck } from "./pr-ready-check/manifest.js";
import { issueTriageTickStation } from "./issue-triage-tick/manifest.js";
import { autoMergeTickStation } from "./auto-merge-tick/manifest.js";
import { utopiaBackfillTickStation } from "./utopia-backfill-tick/manifest.js";
import { packSyncTickStation } from "./pack-sync-tick/manifest.js";
import { reconcileReposStation } from "./reconcile-repos/manifest.js";
import { reworkAfterMergeTickStation } from "./rework-after-merge-tick/manifest.js";
import { webhookEnsureTickStation } from "./webhook-ensure-tick/manifest.js";

/** The single list. A folder missing from it fails the registry's own test. */
export const STATION_NAMES = [
  "anthropic-cost-sync",
  "auto-merge-tick",
  "azure-cost-sync",
  "blocked-reason",
  "bus-prune",
  "changelog-tick",
  "consolidation",
  "digest-tick",
  "gcp-cost-sync",
  "importance-decay",
  "ingest-secret-repair",
  "issue-triage-tick",
  "loop-reap",
  "loop-tick",
  "memory-ttl",
  "merge-check",
  "mirror-sync-tick",
  "pack-sync-tick",
  "pr-blocked-reasons-prune",
  "pr-ready-check",
  "reconcile-repos",
  "release-tick",
  "rework-after-merge-tick",
  "spec-upkeep-tick",
  "telemetry-prune",
  "utopia-backfill-tick",
  "webhook-ensure-tick",
] as const;

export type StationName = (typeof STATION_NAMES)[number];

export const STATIONS: Record<StationName, StationModule> = {
  "anthropic-cost-sync": anthropicCostSync,
  "auto-merge-tick": autoMergeTickStation,
  "azure-cost-sync": azureCostSync,
  "blocked-reason": blockedReason,
  "bus-prune": busPrune,
  "changelog-tick": changelogTickStation,
  consolidation: consolidationStation,
  "digest-tick": digestTickStation,
  "gcp-cost-sync": gcpCostSync,
  "importance-decay": importanceDecayStation,
  "ingest-secret-repair": ingestSecretRepairStation,
  "issue-triage-tick": issueTriageTickStation,
  "loop-reap": loopReap,
  "loop-tick": loopTickStation,
  "memory-ttl": memoryTtl,
  "merge-check": mergeCheck,
  "mirror-sync-tick": mirrorSyncTickStation,
  "pack-sync-tick": packSyncTickStation,
  "pr-blocked-reasons-prune": prBlockedReasonsPrune,
  "pr-ready-check": prReadyCheck,
  "reconcile-repos": reconcileReposStation,
  "release-tick": releaseTickStation,
  "rework-after-merge-tick": reworkAfterMergeTickStation,
  "spec-upkeep-tick": specUpkeepTickStation,
  "telemetry-prune": telemetryPrune,
  "utopia-backfill-tick": utopiaBackfillTickStation,
  "webhook-ensure-tick": webhookEnsureTickStation,
};
