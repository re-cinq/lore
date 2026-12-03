// The task states the loops and the dedup reads group a pipeline task by.

/** Task states still "in flight" (duplicate suppression); single-sourced for drift-dedup/gap-dedup. "failed" deliberately excluded — whether it suppresses a refile is job-specific. */
export const OPEN_TASK_STATES = [
  "pending",
  "queued",
  "running",
  "pr-created",
  "review",
  "retried",
] as const;

const SETTLED_TASK_STATUSES: readonly string[] = ["completed", "merged"];

/** Whether the task's work ended; such a task holds its ticket only through a pull request still open on the loop branch. */
export function isSettledTask(status: string): boolean {
  return SETTLED_TASK_STATUSES.includes(status);
}
