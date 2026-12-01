"use client";
import CollapsibleCard from "@/components/CollapsibleCard";
import type { PRDetails } from "@/lib/github";
import type { AssemblyRun } from "@/lib/assembly-runs";
import PRStatusBadge from "../PRStatusBadge";
import { usePrDetails } from "./use-pr-details";

type PRStatusCardProps = {
  run: Pick<AssemblyRun, "taskId" | "prUrl" | "prNumber">;
};

/** Container: live PR status for a run, nothing rendered without a task and a PR. */
export default function PRStatusCard({ run }: PRStatusCardProps) {
  const taskId = prTaskId(run);
  const prState = usePrDetails(taskId);

  if (!taskId || prState.status === "loading") {
    return null;
  }

  return prState.status === "loaded" ? (
    <PRStatusCardView details={prState.details} />
  ) : (
    <PRStatusUnavailable run={run} />
  );
}

function prTaskId(run: PRStatusCardProps["run"]): string | null {
  if (!run.prUrl && !run.prNumber) {
    return null;
  }

  return run.taskId || null;
}

function PRStatusUnavailable({ run }: PRStatusCardProps) {
  return (
    <CollapsibleCard title="Pull request" defaultOpen>
      <p>Status unavailable</p>
      {run.prUrl ? (
        <a href={run.prUrl} target="_blank" rel="noreferrer">
          {run.prNumber ? `#${run.prNumber}` : run.prUrl}
        </a>
      ) : (
        <span>#{run.prNumber}</span>
      )}
    </CollapsibleCard>
  );
}

function PRStatusCardView({ details }: { details: PRDetails }) {
  return (
    <CollapsibleCard title="Pull request" defaultOpen>
      <PRStatusBadge status={details.computed_status} />{" "}
      <a href={details.html_url} target="_blank" rel="noreferrer">
        #{details.number} {details.title}
      </a>
      <ChecksSummary checks={details.checks} />
      <ReviewVerdicts reviews={details.reviews} />
    </CollapsibleCard>
  );
}

function ChecksSummary({ checks }: { checks: PRDetails["checks"] }) {
  const failed = checks.filter((c) => c.conclusion === "failure").length;
  const passed = checks.filter((c) => c.conclusion === "success").length;

  return (
    <div>
      <p>
        Checks: {passed} passing, {failed} failing
      </p>
      <ul>
        {checks.map((c) => (
          <li key={c.name}>
            {c.name}: {c.conclusion ?? c.status}
          </li>
        ))}
      </ul>
    </div>
  );
}

const VERDICTS: Record<string, string> = {
  APPROVED: "Approved by",
  CHANGES_REQUESTED: "Changes requested by",
};

function ReviewVerdicts({ reviews }: { reviews: PRDetails["reviews"] }) {
  return (
    <ul>
      {reviews
        .filter((r) => r.state in VERDICTS)
        .map((r) => (
          <li key={`${r.user}-${r.submitted_at}`}>
            {VERDICTS[r.state]} {r.user}
          </li>
        ))}
    </ul>
  );
}
