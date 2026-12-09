import {
  workflowStatusLine,
  type WorkflowStatusLine,
  type WorkflowUpdateStatus,
} from "@/lib/workflow-update-status";
import styles from "./EnrollmentSection.module.css";

/** What became of the repository's workflow update, whoever started it (#4340): the open pull request, else the error the last update recorded, else nothing. */
export default function WorkflowUpdateStatusLine({
  status,
}: {
  status?: WorkflowUpdateStatus | null;
}) {
  const line = workflowStatusLine(status);

  return line ? (
    <p className={`meta ${styles.workflowStatus}`}>
      {line.kind === "error" ? (
        `The last workflow update failed: ${line.text}`
      ) : (
        <OpenPullRequest pull={line} />
      )}
    </p>
  ) : null;
}

type PullRequestLine = Extract<WorkflowStatusLine, { kind: "pull-request" }>;

function OpenPullRequest({ pull }: { pull: PullRequestLine }) {
  return (
    <>
      Workflow update pull request open:{" "}
      <a href={pull.url} target="_blank" rel="noopener noreferrer">
        #{pull.number}
      </a>
    </>
  );
}
