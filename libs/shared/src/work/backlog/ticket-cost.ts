// What a loop ticket cost on the floor: every implementation-loop run keyed on it, failed, parked and upkeep runs included.
import type { CostsRow, RunView } from "@re-cinq/floor-client";
import { implementationLoopBranch } from "../../domain/subject-keys.js";
import { floorRepoOf } from "../../outbound/floor/floor-items.js";
import { startValueOf } from "../../outbound/floor/run-start-items.js";
import type { FloorRuns } from "../../outbound/project/runs/runs.js";
import { LOOP_LINE, ticketBacklog } from "./floor-loop.js";

export type TicketCostRuns = Pick<FloorRuns, "every" | "runCost">;

/** Unknown is not zero: null when the ticket has no run, or when the cost of any of its runs is not known in full. */
export async function ticketCostUsd(
  runs: TicketCostRuns,
  { repo, issueNumber }: { repo: string; issueNumber: number },
): Promise<number | null> {
  const ticketRuns = (await runs.every({ line: LOOP_LINE })).filter(
    (run) =>
      run.repo === floorRepoOf(repo) &&
      run.lineId === LOOP_LINE &&
      isKeyedOnTicket(run, issueNumber),
  );
  const rows = await Promise.all(ticketRuns.map((run) => runs.runCost(run.id)));

  return rows.length > 0 && rows.every(isFullyPriced)
    ? rows.reduce((total, row) => total + row.costUsd, 0)
    : null;
}

/** An upkeep run is keyed on its pull request and a plan's run on its task, so both are told by the issue or the branch they started with. */
function isKeyedOnTicket(run: RunView, issueNumber: number): boolean {
  const branch = startValueOf(run, "repo")?.split("@").at(1);

  return (
    run.subjectKey === `backlog:${ticketBacklog(issueNumber)}` ||
    startValueOf(run, "issue_number") === String(issueNumber) ||
    branch === implementationLoopBranch(issueNumber)
  );
}

/** Strict equality, as the row is the floor's JSON: a count it leaves out is unknown, not zero. */
function isFullyPriced(row: CostsRow | null): row is CostsRow {
  return (
    row !== null &&
    row.visitsMissingCost === 0 &&
    row.unpriced.length === 0 &&
    Number.isFinite(row.costUsd) &&
    row.costUsd >= 0
  );
}
