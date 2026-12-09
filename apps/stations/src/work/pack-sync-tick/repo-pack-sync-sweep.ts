import { RepoPackSyncResultSchema } from "@re-cinq/lore-shared/models/pack-sync-state.js";
import { parsedJson } from "../../outbound/repo-pack-answer.js";
import { askFor, counted, type RepoAnswer } from "../lib/repo-sweep.js";

type SyncOutcome =
  "applied" | "unchanged" | "failed" | "lease held" | "refused";

/** Asks lore-api to sync every onboarded repository's pack, all at once; one repository's refusal never stops the others. */
export async function repoPackSyncSweep(
  repos: readonly string[],
  sync: (repo: string) => Promise<RepoAnswer>,
): Promise<string> {
  const tally: Record<SyncOutcome, string[]> = {
    applied: [],
    unchanged: [],
    failed: [],
    "lease held": [],
    refused: [],
  };

  await Promise.all(
    repos.map(async (repo) => {
      tally[outcomeOf(await askFor(sync, repo))].push(repo);
    }),
  );

  return `${String(repos.length)} repositories: ${tallyLine(tally)}`;
}

function tallyLine(tally: Record<SyncOutcome, string[]>): string {
  return (Object.keys(tally) as SyncOutcome[])
    .map((outcome) => counted(tally, outcome))
    .join(", ");
}

function outcomeOf(answer: RepoAnswer): SyncOutcome {
  const result = RepoPackSyncResultSchema.safeParse(parsedJson(answer.body));

  if (answer.status !== 200 || !result.success) {
    return "refused";
  }

  return "skipped" in result.data ? "lease held" : result.data.status;
}
