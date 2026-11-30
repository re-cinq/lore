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
  const hasPr = Boolean(run.taskId && (run.prUrl || run.prNumber));
  const details = usePrDetails(hasPr ? run.taskId : null);

  return hasPr && details ? <PRStatusCardView details={details} /> : null;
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
