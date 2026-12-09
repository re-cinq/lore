import type { ApiResult } from "./api/result";
import type { components } from "./api/schema";

/** Where a repository's workflow update stands, as lore-api answers it (#4340). */
export type WorkflowUpdateStatus =
  components["schemas"]["RepoWorkflowUpdateStatus"];

/** The one line the overview shows under **Update workflows**. */
export type WorkflowStatusLine =
  | { kind: "pull-request"; number: number; url: string }
  | { kind: "error"; text: string };

/** An open pull request is the line; with none, the error the last workflow update recorded; with neither, no line. */
export function workflowStatusLine(
  status: WorkflowUpdateStatus | null | undefined,
): WorkflowStatusLine | null {
  if (status?.pull_request) {
    return { kind: "pull-request", ...status.pull_request };
  }

  return status?.error ? { kind: "error", text: status.error } : null;
}

/** The status for the page: a read that is refused, fails or throws is no status, never a failed page. */
export async function readWorkflowUpdateStatus(
  read: () => Promise<ApiResult<WorkflowUpdateStatus>>,
): Promise<WorkflowUpdateStatus | null> {
  try {
    const result = await read();

    return result.status === "ok" ? result.data : null;
  } catch {
    return null;
  }
}
