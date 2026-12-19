// What a merged loop pull request cost: the floor cost of every run keyed on its ticket.
import { issueNumberFromLoopBranch } from "@re-cinq/lore-shared/backlog/loop-merge-success.js";
import {
  ticketCostUsd,
  type TicketCostRuns,
} from "@re-cinq/lore-shared/backlog/ticket-cost.js";
import { recordChangeCost } from "@re-cinq/lore-shared/otel/metrics.js";

export interface ChangeCostPull {
  repo: string;
  branch: string;
}

type RunsFor = (repo: string) => Promise<TicketCostRuns | undefined>;

/** A failed lookup never blocks the settle. */
export async function recordMergedChangeCost(
  runsFor: RunsFor | undefined,
  pull: ChangeCostPull,
): Promise<void> {
  try {
    const costUsd = runsFor ? await changeCostUsd(runsFor, pull) : null;

    if (costUsd !== null) {
      recordChangeCost(pull.repo, costUsd);
    }
  } catch (error) {
    console.warn(
      `[stations] loop-merge: change cost of ${pull.repo} ${pull.branch}: ${String(error)}`,
    );
  }
}

async function changeCostUsd(
  runsFor: RunsFor,
  { repo, branch }: ChangeCostPull,
): Promise<number | null> {
  const issueNumber = issueNumberFromLoopBranch(branch);

  if (issueNumber === null) {
    return null;
  }
  const runs = await runsFor(repo);

  return runs ? ticketCostUsd(runs, { repo, issueNumber }) : null;
}
