/** GitHub webhook → event mapping: produces zero or more EventInputs per PR/review/comment, check suite and branch push, plus the Utopia mirror's event for an issue or pull request that changed. */

import { githubDedupeKey } from "./dedupe.js";
import {
  mirrorEvents,
  type MappedEvent,
  RELEASE_CHANGED,
  TRACKER_CHANGED,
} from "./github-map-mirror.js";
import { branchPushParams, checkSuiteParams } from "./github-map-ci.js";

const PR_REVIEW_TRIGGER_ACTIONS = new Set([
  "synchronize",
  "opened",
  "reopened",
  "ready_for_review",
]);

/** Every event name `mapGitHubEvent` can produce (the registry must cover each). */
export const GITHUB_EVENT_NAMES: string[] = [
  "github.pull_request.closed",
  ...[...PR_REVIEW_TRIGGER_ACTIONS].map(
    (action) => `github.pull_request.${action}`,
  ),
  "github.pull_request_review.submitted",
  "github.pull_request_review_comment.created",
  "github.issue_comment.created",
  "github.issues.labeled",
  "github.repository.renamed",
  "github.check_suite.completed",
  "github.push",
  TRACKER_CHANGED,
  RELEASE_CHANGED,
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- GitHub webhook payload; shape varies by event type and is navigated defensively below
type GitHubPayload = any;

type EventMapper = (
  payload: GitHubPayload,
  repo: string,
  key: string,
) => MappedEvent[];

const EVENT_MAPPERS: Record<string, EventMapper | undefined> = {
  pull_request: mapPullRequest,
  pull_request_review: mapPullRequestReview,
  issue_comment: mapIssueComment,
  pull_request_review_comment: mapReviewComment,
  issues: mapIssueLabeled,
  repository: mapRepositoryRenamed,
  check_suite: (payload, repo, key) =>
    eventWhen(
      "github.check_suite.completed",
      checkSuiteParams(payload, repo),
      key,
    ),
  push: (payload, repo, key) =>
    eventWhen("github.push", branchPushParams(payload, repo), key),
};

export function mapGitHubEvent(
  eventType: string,
  payload: GitHubPayload,
  deliveryId: string,
): MappedEvent[] {
  const repo: string | undefined = payload?.repository?.full_name;

  if (!repo) {
    return [];
  }
  const mapper = EVENT_MAPPERS[eventType];
  const own = mapper ? mapper(payload, repo, githubDedupeKey(deliveryId)) : [];

  return [...own, ...mirrorEvents(eventType, payload, repo, deliveryId)];
}

function mapPullRequest(
  payload: GitHubPayload,
  repo: string,
  key: string,
): MappedEvent[] {
  const pr = payload.pull_request;
  const prNumber: number | undefined = pr?.number;

  if (!prNumber) {
    return [];
  }

  if (payload.action === "closed") {
    return closedPrEvent(pr, prNumber, repo, key);
  }

  if (PR_REVIEW_TRIGGER_ACTIONS.has(payload.action)) {
    return reviewTriggerEvent(payload, prNumber, repo, key);
  }

  return [];
}

function mapPullRequestReview(
  payload: GitHubPayload,
  repo: string,
  key: string,
): MappedEvent[] {
  const pr = payload.pull_request;

  return payload.action === "submitted" && pr?.number
    ? oneEvent(
        "github.pull_request_review.submitted",
        {
          repo,
          pr_number: pr.number,
          branch: pr.head?.ref,
          ...reviewFields(payload.review),
          ...senderParams(payload),
        },
        key,
      )
    : [];
}

function mapIssueComment(
  payload: GitHubPayload,
  repo: string,
  key: string,
): MappedEvent[] {
  const prNumber: number | undefined = payload.issue?.number;
  const onPr = Boolean(payload.issue?.pull_request && prNumber);

  return payload.action === "created" && onPr
    ? oneEvent(
        "github.issue_comment.created",
        {
          repo,
          pr_number: prNumber!,
          ...commentParams(payload.comment),
          ...senderParams(payload),
        },
        key,
      )
    : [];
}

function mapReviewComment(
  payload: GitHubPayload,
  repo: string,
  key: string,
): MappedEvent[] {
  const prNumber: number | undefined = payload.pull_request?.number;

  return payload.action === "created" && prNumber
    ? oneEvent(
        "github.pull_request_review_comment.created",
        {
          repo,
          pr_number: prNumber,
          ...commentParams(payload.comment),
          ...senderParams(payload),
          // Thread root for reply hanging; GitHub replies endpoint keys on it.
          in_reply_to_id: payload.comment?.in_reply_to_id ?? null,
        },
        key,
      )
    : [];
}

function mapIssueLabeled(
  payload: GitHubPayload,
  repo: string,
  key: string,
): MappedEvent[] {
  const label: string | undefined = payload.label?.name;

  return payload.action === "labeled" && payload.issue && label
    ? oneEvent(
        "github.issues.labeled",
        {
          repo,
          label,
          issue: issueSummary(payload.issue),
          ...senderParams(payload),
        },
        key,
      )
    : [];
}

function mapRepositoryRenamed(
  payload: GitHubPayload,
  repo: string,
  key: string,
): MappedEvent[] {
  const previousName = previousNameOf(payload.changes?.repository);

  if (payload.action !== "renamed" || !previousName) {
    return [];
  }
  const [owner] = repo.split("/");

  return oneEvent(
    "github.repository.renamed",
    { from: `${owner}/${previousName}`, to: repo },
    key,
  );
}

function closedPrEvent(
  pr: GitHubPayload,
  prNumber: number,
  repo: string,
  key: string,
): MappedEvent[] {
  // Emit for merged AND unmerged: specPrMerge guards on `merged`, code-review's onClose finishes on any.
  return oneEvent(
    "github.pull_request.closed",
    {
      repo,
      pr_number: prNumber,
      merged: pr.merged === true,
      ...closedPrRefs(pr),
      body: pr.body ?? null,
      labels: labelNames(pr.labels),
    },
    key,
  );
}

function closedPrRefs(pr: GitHubPayload) {
  return {
    branch: pr.head?.ref ?? "",
    base_ref: pr.base?.ref ?? "",
    merge_commit_sha: pr.merge_commit_sha ?? null,
  };
}

function reviewTriggerEvent(
  payload: GitHubPayload,
  prNumber: number,
  repo: string,
  key: string,
): MappedEvent[] {
  return oneEvent(
    `github.pull_request.${payload.action}`,
    { repo, pr_number: prNumber, ...senderParams(payload) },
    key,
  );
}

interface SubmittedReview {
  id?: number;
  state?: string;
  user?: { login?: string };
  body?: string;
  author_association?: string;
}

/** `review_author_association` is GitHub's own word on the reviewer's standing; the reply line starts only for one who may write. */
function reviewFields(review: SubmittedReview = {}): Record<string, unknown> {
  return {
    review_id: review.id ?? null,
    review_state: review.state ?? "",
    review_author: commentAuthor(review.user),
    review_author_association: review.author_association ?? "",
    review_body: review.body ?? "",
  };
}

interface SubmittedComment {
  id?: number;
  user?: { login?: string };
  author_association?: string;
  body?: string;
}

/** Comment identity the review handlers need — author drives the bot-loop guard, and its association is GitHub's word on whether that author may write, which an `@lore review` needs; the payload is an untyped webhook body, so a malformed delivery falls back rather than throwing. */
function commentParams(
  comment: SubmittedComment = {},
): Record<string, unknown> {
  return {
    comment_id: comment.id ?? 0,
    comment_author: commentAuthor(comment.user),
    comment_author_association: comment.author_association ?? "",
    comment_body: comment.body ?? "",
  };
}

function issueSummary(issue: GitHubPayload): {
  number: number;
  title: string;
  body: string;
  html_url: string;
  labels: string[];
} {
  return {
    number: issue.number,
    title: issue.title ?? "",
    body: issue.body ?? "",
    html_url: issue.html_url ?? "",
    labels: labelNames(issue.labels),
  };
}

function previousNameOf(change?: {
  name?: { from?: string };
}): string | undefined {
  return change?.name?.from;
}

/** The GitHub numeric id of whoever caused the event: the person a run it starts is recorded against (FR-215). Absent when the payload names no sender. */
function senderParams(payload: GitHubPayload): {
  sender_github_id?: number;
} {
  const id: unknown = payload.sender?.id;

  return typeof id === "number" ? { sender_github_id: id } : {};
}

function commentAuthor(user?: { login?: string }): string {
  return user?.login ?? "";
}

/** The single-event shape every mapper below returns; the source is always `github` here. */
function oneEvent(
  eventName: string,
  params: Record<string, unknown>,
  key: string,
): MappedEvent[] {
  return [{ eventName, source: "github", params, dedupeKey: key }];
}

function eventWhen(
  eventName: string,
  params: Record<string, unknown> | null,
  key: string,
): MappedEvent[] {
  return params ? oneEvent(eventName, params, key) : [];
}

function labelNames(labels: unknown): string[] {
  return Array.isArray(labels)
    ? (labels
        .map((l: { name?: string } | null | undefined) => l?.name)
        .filter(Boolean) as string[])
    : [];
}
