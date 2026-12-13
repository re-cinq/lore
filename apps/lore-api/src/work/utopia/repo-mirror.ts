// What every ingest-side door to the Utopia mirror shares: a repo whose settings name its Utopia knowledge base, on a deployment given a Utopia, has what it ingests pushed there; on a deployment holding a Utopia write token, a repo not set up yet is set up first.

import { errorMessage } from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { LORE_ONTOLOGY_VERSION } from "@re-cinq/lore-shared/lore-ontology.js";
import {
  UtopiaMirrorSettingsSchema,
  type UtopiaMirrorSettings,
} from "@re-cinq/lore-shared/models/repo-settings.js";
import { recordUtopiaMirrorFailure } from "@re-cinq/lore-shared/otel/metrics.js";
import {
  utopiaAutoSetupConfigured,
  utopiaConfigured,
  type UtopiaEnv,
} from "@re-cinq/lore-shared/utopia/utopia-client.js";
import {
  mirrorFailure,
  type MirrorOutcome,
} from "@re-cinq/lore-shared/utopia/push-items.js";
import type { Pool } from "pg";
import { projectFor } from "../../outbound/project-boot.js";
import {
  heldRepo,
  logAmbiguous,
} from "../../outbound/utopia/utopia-repo-name.js";
import {
  autoSetUpRepo,
  autoExtractHistory,
  autoSilenceExtraction,
  autoSplitHistorySources,
  autoUpgradeOntology,
} from "./setup/auto-setup.js";

/** The id of the knowledge base a repo's mirrors push to, the repo set up first where the deployment may; null when it has none. Its settings are read from the one `lore.repos` row the name matches in any case, and a setup or upgrade is stored under that row's name (FR22.15); a name two rows hold apart only in case has none, logged, and is never set up. */
export async function repoKnowledgeBase(
  pool: Pool,
  repo: string,
  env: UtopiaEnv = process.env,
): Promise<string | null> {
  const held = await heldRepo(pool, repo);

  if (held.name === null && held.rows > 1) {
    logAmbiguous(repo, held.rows, "it is not mirrored");

    return null;
  }
  const name = held.name ?? repo;
  const settings = await (await projectFor(name)).settings.rawSettings();

  return knowledgeBaseToMirror(pool, name, settings, env);
}

/** The knowledge base the repo's settings name, its ontology upgraded first where the base holds an older one, else a fresh setup where the deployment may run one itself, else null; null too on a deployment with no Utopia. A failed setup throws, so the ingest logs and counts it as a failed mirror. */
export async function knowledgeBaseToMirror(
  pool: Pool,
  repo: string,
  settings: Record<string, unknown> | null,
  env: UtopiaEnv = process.env,
): Promise<string | null> {
  const mirror = UtopiaMirrorSettingsSchema.safeParse(settings?.utopia);

  if (utopiaConfigured(env) && mirror.success) {
    await bringUpToDateQuietly(pool, repo, mirror.data, env);

    return mirror.data.kb_id;
  }

  return utopiaAutoSetupConfigured(env) ? autoSetUpRepo(pool, repo, env) : null;
}

/** The one-off steps a base set up earlier may still need, in order. */
async function bringUpToDateQuietly(
  pool: Pool,
  repo: string,
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): Promise<void> {
  await upgradeOntologyQuietly(pool, repo, mirror, env);
  await splitHistorySourcesQuietly(pool, repo, mirror, env);
  await extractHistoryQuietly(pool, repo, mirror, env);
  await silenceExtractionQuietly(pool, repo, mirror, env);
}

/** Without a write token the push goes ahead on the old ontology, its new attributes landing unbound; a failed upgrade is logged and counted as a failed mirror, and the push goes ahead all the same. */
async function upgradeOntologyQuietly(
  pool: Pool,
  repo: string,
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): Promise<void> {
  if (ontologyUpgradable(mirror, env)) {
    await countingFailure(
      repo,
      "ontology upgrade",
      autoUpgradeOntology(pool, repo, mirror, env),
    );
  }
}

/** Once per repo: its existing `git-history` and `github` sources stop extracting entities (ADR-052); failed like an upgrade, the next ingest tries again. */
async function silenceExtractionQuietly(
  pool: Pool,
  repo: string,
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): Promise<void> {
  if (
    !mirror.sources_extract_off &&
    !mirror.history_extract &&
    utopiaAutoSetupConfigured(env)
  ) {
    await countingFailure(
      repo,
      "source extraction switch",
      autoSilenceExtraction(pool, repo, mirror, env),
    );
  }
}

/** Once per repo that sets `history_extract`: its history sources start extracting and are re-extracted (ADR-052); failed like an upgrade, the next ingest tries again. */
async function extractHistoryQuietly(
  pool: Pool,
  repo: string,
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): Promise<void> {
  if (
    mirror.history_extract &&
    !mirror.history_extract_applied &&
    utopiaAutoSetupConfigured(env)
  ) {
    await countingFailure(
      repo,
      "history extraction switch",
      autoExtractHistory(pool, repo, mirror, env),
    );
  }
}

/** Once per repo: its `git-history` source is shown as `commits` and its `github` source is deleted for the sources of issues, pull requests and releases; failed like an upgrade, the next ingest tries again. */
async function splitHistorySourcesQuietly(
  pool: Pool,
  repo: string,
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): Promise<void> {
  if (!mirror.history_sources_split && utopiaAutoSetupConfigured(env)) {
    await countingFailure(
      repo,
      "history sources split",
      autoSplitHistorySources(pool, repo, mirror, env),
    );
  }
}

function countingFailure(
  repo: string,
  step: string,
  work: Promise<void>,
): Promise<void> {
  return work.catch((error: unknown) => {
    console.error(`[utopia-mirror] ${repo} ${step}: ${errorMessage(error)}`);
    recordUtopiaMirrorFailure(repo);
  });
}

function ontologyUpgradable(
  mirror: UtopiaMirrorSettings,
  env: UtopiaEnv,
): boolean {
  return (
    (mirror.ontology_version ?? 0) < LORE_ONTOLOGY_VERSION &&
    utopiaAutoSetupConfigured(env)
  );
}

/** One failed item fails the document, so the ingest logs and counts it. */
export function settled(outcome: MirrorOutcome): void {
  const failure = mirrorFailure(outcome);

  enforceTrue(failure === null, Error, failure ?? "");
}
