/** Params of `github.pull_request.closed`: refs, body, labels and timestamps for merge and review handlers. */

interface ClosedPullPayload {
  merged?: boolean;
  head?: { ref?: string };
  base?: { ref?: string };
  merge_commit_sha?: string | null;
  created_at?: string | null;
  merged_at?: string | null;
  body?: string | null;
  labels?: unknown;
}

export function closedPrParams(
  pr: ClosedPullPayload,
  prNumber: number,
  repo: string,
): Record<string, unknown> {
  return {
    repo,
    pr_number: prNumber,
    merged: pr.merged === true,
    ...closedPrRefs(pr),
    ...closedPrTimestamps(pr),
    body: pr.body ?? null,
    labels: labelNames(pr.labels),
  };
}

export function labelNames(labels: unknown): string[] {
  return Array.isArray(labels)
    ? (labels
        .map((label: { name?: string } | null | undefined) => label?.name)
        .filter(Boolean) as string[])
    : [];
}

function closedPrRefs(pr: ClosedPullPayload) {
  return {
    branch: pr.head?.ref ?? "",
    base_ref: pr.base?.ref ?? "",
    merge_commit_sha: pr.merge_commit_sha ?? null,
  };
}

function closedPrTimestamps(pr: ClosedPullPayload) {
  return {
    created_at: pr.created_at ?? null,
    merged_at: pr.merged_at ?? null,
  };
}
