// What a merged loop pull request cost: the floor cost of every run keyed on its ticket.
import { issueNumberFromLoopBranch } from "@re-cinq/lore-shared/backlog/loop-merge-success.js";
import {
  runsCostUsd,
  ticketRunsOf,
  type TicketCostRuns,
} from "@re-cinq/lore-shared/backlog/ticket-cost.js";
import { recordChangeCost } from "@re-cinq/lore-shared/otel/metrics.js";

/** The runs behind a merged pull request, read once for every metric of the merge. */
export interface MergedChange {
  runs: TicketCostRuns;
  ticketRuns: Awaited<ReturnType<typeof ticketRunsOf>>;
}

interface LoopPull {
  repo: string;
  branch: string;
}

/** Undefined for a branch of no ticket, and when the floor's runs cannot be read: a failed lookup never blocks the settle. */
export async function readMergedChange(
  runsFor: ((repo: string) => Promise<TicketCostRuns | undefined>) | undefined,
  { repo, branch }: LoopPull,
): Promise<MergedChange | undefined> {
  const issueNumber = issueNumberFromLoopBranch(branch);

  if (!runsFor || issueNumber === null) {
    return undefined;
  }

  try {
    const runs = await runsFor(repo);
    const ticketRuns =
      runs && (await ticketRunsOf(runs, { repo, issueNumber }));

    return ticketRuns && { runs, ticketRuns };
  } catch (error) {
    warn({ repo, branch }, `runs not read: ${String(error)}`);

    return undefined;
  }
}

/** A change of unknown cost records nothing, and a failed lookup never blocks the settle. */
export async function recordMergedChangeCost(
  change: MergedChange | undefined,
  pull: LoopPull & { lineHash?: string },
): Promise<void> {
  if (!change) {
    return;
  }

  try {
    const costUsd = await runsCostUsd(change.runs, change.ticketRuns);

    if (costUsd !== null) {
      recordChangeCost(pull.repo, costUsd, pull.lineHash);
    }
  } catch (error) {
    warn(pull, `cost not read: ${String(error)}`);
  }
}

function warn({ repo, branch }: LoopPull, what: string): void {
  console.warn(`[stations] loop-merge: ${repo} ${branch}: ${what}`);
}
