// Which failed approvals of the auto-merge loop say nothing about the pull request (specs/protected-branch-merge): the loop tries those again without a push.

export const LOOP_OFF =
  "the auto-merge loop was switched off before the pull request was approved";

export const NEEDS_ADMINISTRATION_READ =
  "needs Administration read on the GitHub App: classic branch protection answered 403 and no ruleset requires an approval, so Lore cannot tell whether the branch is unprotected";

/** The refusals the approve step reports that a push to the pull request cannot change: a permission the GitHub App lacks, and the repository's own loop switch. Every other reported refusal (a code owner's path, Lore's own pull request, a dependency, a closed pull request) is the pull request's own business. */
export const OUTSIDE_REASONS: ReadonlySet<string> = new Set([
  NEEDS_ADMINISTRATION_READ,
  LOOP_OFF,
]);

/** One visit of a run's approve node, as the floor holds it. */
export interface ApproveVisit {
  iteration: number;
  report: {
    outcome: string;
    produced?: Record<string, string>;
    error?: string;
  } | null;
}

/** True when the run's last visit of its approve node failed for a reason outside the pull request. A run that never reached approve (cancelled, closed while it waited) or whose approve succeeded is not one. */
export function failedOutsidePull(visits: readonly ApproveVisit[]): boolean {
  const report = lastOf(visits)?.report;

  return (
    report?.outcome === "failed" &&
    outsideReason(report.produced?.merge_blocked)
  );
}

/** The station reports every refusal it decides on as `merge_blocked`; a failed report without one is the station itself erroring (GitHub answering 5xx or a rate limit, a token that could not be minted), which floor-station reports as an error alone. */
function outsideReason(refusal: string | undefined): boolean {
  return refusal === undefined || OUTSIDE_REASONS.has(refusal);
}

function lastOf(visits: readonly ApproveVisit[]): ApproveVisit | undefined {
  return [...visits].sort((a, b) => b.iteration - a.iteration)[0];
}
