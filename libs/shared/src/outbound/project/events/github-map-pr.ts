/** GitHub `pull_request` webhook → bus event mapping: closed PRs, review-triggering updates, and review requests. */

import type { MappedEvent } from "./github-map-mirror.js";

export const PR_REVIEW_TRIGGER_ACTIONS = new Set([
  "synchronize",
  "opened",
  "reopened",
  "ready_for_review",
]);

export function mapPullRequest(
  payload: Record<string, unknown>,
  repo: string,
  key: string,
): MappedEvent[] {
  const pr = asRecord(payload.pull_request);
  const prNumber = typeof pr?.number === "number" ? pr.number : 0;

  if (!pr || !prNumber) {
    return [];
  }

  return prEventForAction(payload, pr, prNumber, repo).map(
    ({ eventName, params }) => ({
      eventName,
      source: "github",
      params,
      dedupeKey: key,
    }),
  );
}

function prEventForAction(
  payload: Record<string, unknown>,
  pr: Record<string, unknown>,
  prNumber: number,
  repo: string,
): Array<{ eventName: string; params: Record<string, unknown> }> {
  const action = typeof payload.action === "string" ? payload.action : "";

  if (action === "closed") {
    return [closedPrSpec(payload, pr, prNumber, repo)];
  }

  if (action === "review_requested") {
    return reviewRequestedSpec(payload, prNumber, repo);
  }

  return PR_REVIEW_TRIGGER_ACTIONS.has(action)
    ? [reviewTriggerSpec(action, payload, prNumber, repo)]
    : [];
}

function closedPrSpec(
  payload: Record<string, unknown>,
  pr: Record<string, unknown>,
  prNumber: number,
  repo: string,
): { eventName: string; params: Record<string, unknown> } {
  // Emit for merged AND unmerged: specPrMerge guards on `merged`, code-review's onClose finishes on any.
  return {
    eventName: "github.pull_request.closed",
    params: {
      ...closedPrParams(pr, prNumber, repo),
      ...senderLoginParams(payload),
    },
  };
}

/** Params of `github.pull_request.closed`: refs, body, labels and timestamps for merge and review handlers. */
export function closedPrParams(
  pr: Record<string, unknown>,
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

function closedPrRefs(pr: Record<string, unknown>) {
  return {
    branch: stringField(pr.head, "ref") ?? "",
    base_ref: stringField(pr.base, "ref") ?? "",
    merge_commit_sha: pr.merge_commit_sha ?? null,
  };
}

function closedPrTimestamps(pr: Record<string, unknown>) {
  return {
    created_at: pr.created_at ?? null,
    merged_at: pr.merged_at ?? null,
  };
}

/** A review asked of a person (`requested_reviewer`) or a team (`requested_team`, its slug); `created_at` is the delivery's time, since the payload carries no request time. */
function reviewRequestedSpec(
  payload: Record<string, unknown>,
  prNumber: number,
  repo: string,
): Array<{ eventName: string; params: Record<string, unknown> }> {
  const target = requestedTargetParams(payload);

  return target
    ? [
        {
          eventName: "github.pull_request.review_requested",
          params: {
            repo,
            pr_number: prNumber,
            ...target,
            created_at: new Date().toISOString(),
          },
        },
      ]
    : [];
}

function requestedTargetParams(
  payload: Record<string, unknown>,
): Record<string, string> | null {
  const reviewer = stringField(payload.requested_reviewer, "login");
  const team = stringField(payload.requested_team, "slug");

  if (!reviewer && !team) {
    return null;
  }

  return {
    ...(reviewer ? { requested_reviewer: reviewer } : {}),
    ...(team ? { requested_team: team } : {}),
  };
}

function reviewTriggerSpec(
  action: string,
  payload: Record<string, unknown>,
  prNumber: number,
  repo: string,
): { eventName: string; params: Record<string, unknown> } {
  return {
    eventName: `github.pull_request.${action}`,
    params: { repo, pr_number: prNumber, ...senderParams(payload) },
  };
}

/** The GitHub numeric id of whoever caused the event: the person a run it starts is recorded against (FR-215). Absent when the payload names no sender. */
export function senderParams(payload: Record<string, unknown>): {
  sender_github_id?: number;
} {
  const id = asRecord(payload.sender)?.id;

  return typeof id === "number" ? { sender_github_id: id } : {};
}

/** The login of whoever caused the event, for the human-intervention counter (a `[bot]` login is not a person). */
export function senderLoginParams(payload: Record<string, unknown>): {
  sender_login?: string;
} {
  const login = asRecord(payload.sender)?.login;

  return typeof login === "string" ? { sender_login: login } : {};
}

function stringField(holder: unknown, key: string): string | undefined {
  const fieldValue = asRecord(holder)?.[key];

  return typeof fieldValue === "string" && fieldValue.length > 0
    ? fieldValue
    : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}
