// Maps GitHub `issues` webhook actions (`labeled`, `unlabeled`, `edited`) onto internal bus events, plus the shared sender-field helpers.

import type { MappedEvent } from "./github-map-mirror.js";
import { labelNames } from "./github-map-pr.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- GitHub webhook payload; shape varies by event type and is navigated defensively below
type GitHubPayload = any;

interface IssueEvent {
  eventName: string;
  params: Record<string, unknown>;
}

const ISSUE_ACTION_MAPPERS: Record<
  string,
  ((payload: GitHubPayload, repo: string) => IssueEvent | null) | undefined
> = {
  labeled: labeledIssue,
  unlabeled: unlabeledIssue,
  edited: editedIssue,
};

export function mapIssue(
  payload: GitHubPayload,
  repo: string,
  key: string,
): MappedEvent[] {
  if (!payload.issue) {
    return [];
  }
  const build = ISSUE_ACTION_MAPPERS[payload.action];
  const mapped = build ? build(payload, repo) : null;

  return mapped ? [{ ...mapped, source: "github", dedupeKey: key }] : [];
}

function labeledIssue(payload: GitHubPayload, repo: string): IssueEvent | null {
  return issueLabelEvent(
    "github.issues.labeled",
    payload,
    repo,
    senderParams(payload),
  );
}

function unlabeledIssue(
  payload: GitHubPayload,
  repo: string,
): IssueEvent | null {
  return issueLabelEvent(
    "github.issues.unlabeled",
    payload,
    repo,
    senderLoginParams(payload),
  );
}

function editedIssue(payload: GitHubPayload, repo: string): IssueEvent {
  return {
    eventName: "github.issues.edited",
    params: {
      repo,
      issue: issueSummary(payload.issue),
      ...senderLoginParams(payload),
    },
  };
}

function issueLabelEvent(
  eventName: string,
  payload: GitHubPayload,
  repo: string,
  actor: Record<string, unknown>,
): IssueEvent | null {
  const label: string | undefined = payload.label?.name;

  return label
    ? {
        eventName,
        params: { repo, label, issue: issueSummary(payload.issue), ...actor },
      }
    : null;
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

/** The GitHub numeric id of whoever caused the event: the person a run it starts is recorded against (FR-215). Absent when the payload names no sender. */
export function senderParams(payload: GitHubPayload): {
  sender_github_id?: number;
} {
  const id: unknown = payload.sender?.id;

  return typeof id === "number" ? { sender_github_id: id } : {};
}

/** The login of whoever caused the event, for the human-intervention counter (a `[bot]` login is not a person). */
export function senderLoginParams(payload: GitHubPayload): {
  sender_login?: string;
} {
  const login: unknown = payload.sender?.login;

  return typeof login === "string" ? { sender_login: login } : {};
}
