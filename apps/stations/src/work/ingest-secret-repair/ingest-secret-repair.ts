// Re-writes the ingest secret and URL on every onboarded repo. Repos enrolled before the onboarding step used lore-api's token hold one lore-api answers 403.

import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";

/** What the repair did for one repository: what it could not set, and whether it wrote the repository's key. */
export interface RepairOutcome {
  failures: string[];
  keyWritten: boolean;
}

export interface IngestSecretRepairDeps {
  repos: () => Promise<string[]>;
  /** Sets the repository's `LORE_INGEST_URL`, and its own key on an install in token mode. */
  configure: (repo: string) => Promise<RepairOutcome>;
  log: (line: string) => void;
}

interface Tally {
  repaired: number;
  variablesOnly: number;
  failed: number;
}

export async function ingestSecretRepair(
  deps: IngestSecretRepairDeps,
): Promise<string> {
  const tally: Tally = { repaired: 0, variablesOnly: 0, failed: 0 };

  for (const repo of await deps.repos()) {
    tally[await repairOne(deps, repo)] += 1;
  }

  return summaryOf(tally);
}

/** A repository with no failure and no key written is not "repaired": on an install that uses GitHub identity tokens the repair sets `LORE_INGEST_URL`, writes no key and changes nothing about how the repository's CI authenticates (FR-552), and the 2026-12-01 upgrade rehearsal read "1 repaired" as a new key. */
async function repairOne(
  deps: IngestSecretRepairDeps,
  repo: string,
): Promise<keyof Tally> {
  const outcome = await deps.configure(repo).catch((err: unknown) => ({
    failures: [errorMessage(err)],
    keyWritten: false,
  }));

  outcome.failures.forEach((failure) => deps.log(`${repo}: ${failure}`));

  if (outcome.failures.length > 0) {
    return "failed";
  }

  if (outcome.keyWritten) {
    return "repaired";
  }
  deps.log(`${repo}: LORE_INGEST_URL set, no key written`);

  return "variablesOnly";
}

function summaryOf({ repaired, variablesOnly, failed }: Tally): string {
  if (variablesOnly === 0) {
    return `ingest secret repair: ${repaired} repaired, ${failed} failed`;
  }
  const had =
    variablesOnly === 1
      ? "1 repository had LORE_INGEST_URL set, its CI authentication left as it is"
      : `${variablesOnly} repositories had LORE_INGEST_URL set, their CI authentication left as it is`;
  const keys = repaired > 0 ? `${repaired} repaired, ` : "";

  return `ingest secret repair: ${had}: this install uses GitHub identity tokens, so no key is written; workflows move through the reconciliation job; ${keys}${failed} failed`;
}
