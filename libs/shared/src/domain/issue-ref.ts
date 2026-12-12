// An issue as Lore reads it from its tracker: what the backlog, triage and every issue reader share.

export type IssueState = "open" | "closed";

export interface IssueRef {
  repo: string;
  number: number;
  title: string;
  state: IssueState;
  labels: string[];
  url?: string;
  /** ISO timestamp (backlog picker tie-break; octokit adapter only). */
  createdAt?: string;
  /** GitHub's id of the user who opened the issue (octokit adapter only; absent when GitHub names no user). */
  authorId?: number;
  /** Login of the user who opened the issue (octokit adapter only; absent when GitHub names no user). */
  author?: string;
  /** True when GitHub's issue is a pull request (octokit adapter only; absent otherwise). */
  pullRequest?: boolean;
  /** Issue body (octokit adapter only; GitHub returns null if empty). */
  body?: string;
  /** How many blocked-by links the issue carries, open or closed (octokit adapter, single and list reads; absent when none). */
  blockedByCount?: number;
  /** How many open issues this issue blocks (octokit list read only; absent when none). */
  unblocksCount?: number;
  /** Assignee logins (octokit adapter only; empty when nobody is assigned). */
  assignees?: string[];
  /** ISO close time (octokit adapter only; absent while open). */
  closedAt?: string;
}
