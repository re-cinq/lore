// A start that names a comment is started by that comment's author: someone with write access who asked for it in writing on the issue. The comment must still say what its author wrote, be recent, and be on the issue the start names.
import type { IssueCommentFacts } from "@re-cinq/lore-shared/project/lib/github-port.js";
import type { StartedRun } from "@re-cinq/lore-shared/floor/floor-client.js";
import type { AskedStart, StartingComment } from "./line-start-body.js";
import { fromGithub } from "./line-start-github.js";
import { refuse, type Refusal } from "./line-start-problem.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How old a comment may be when it starts a line, unless `LORE_LINE_START_COMMENT_DAYS` says otherwise. */
export const DEFAULT_COMMENT_DAYS = 14;

export interface CommentRule {
  maxAgeDays: number;
  now: Date;
}

/** `LORE_LINE_START_COMMENT_DAYS` as a whole number of days above zero, else the default. */
export function commentDaysFrom(stored?: string): number {
  const days = Number(stored);

  return Number.isInteger(days) && days > 0 ? days : DEFAULT_COMMENT_DAYS;
}

/** The comment author's GitHub id when the comment may start the line, else the refusal; whether they may write is asked after. */
export function commentAuthorOf(
  comment: IssueCommentFacts | null,
  issue: number,
  rule: CommentRule,
): number | Refusal {
  if (comment === null || comment.issue !== issue) {
    return refuse(
      "comment_not_found",
      "GitHub has no comment of that id on the issue the issue_url names.",
    );
  }

  return unchangedRecentRefusal(comment, rule) ?? personOf(comment);
}

function unchangedRecentRefusal(
  comment: IssueCommentFacts,
  { maxAgeDays, now }: CommentRule,
): Refusal | null {
  if (comment.edited) {
    return refuse(
      "comment_edited",
      "The comment was edited after it was written, so it may not say what its author wrote.",
    );
  }
  const ageMs = now.getTime() - Date.parse(comment.createdAt);

  return ageMs <= maxAgeDays * DAY_MS
    ? null
    : refuse("comment_stale", `The comment is older than ${maxAgeDays} days.`);
}

function personOf(comment: IssueCommentFacts): number | Refusal {
  if (comment.authorIsBot || comment.authorId === null) {
    return refuse(
      "starter_below_write",
      "The comment was not written by a person Lore can check access for.",
    );
  }

  return comment.authorId;
}

/** A start from a comment is taken only for a line the organisation pack supplies, never for a line Lore runs as its own; a start that names no comment is not asked. */
export async function commentLineRefusal(
  packLines: () => Promise<ReadonlySet<string>>,
  lineId: string,
  comment: StartingComment | null,
): Promise<Refusal | null> {
  if (!comment || (await packLines()).has(lineId)) {
    return null;
  }

  return refuse(
    "line_not_allowed",
    "A start from a comment is taken only for a line the organisation pack supplies.",
  );
}

/** What Lore writes on the issue when a comment started a run, so its author and everyone watching sees it. */
export function commentStartNotice(
  runId: string,
  line: string,
  commentUrl: string,
): string {
  return `Lore started run \`${runId}\` of line \`${line}\` as the author of ${commentUrl}.`;
}

export interface CommentReadDeps {
  commentOf(repo: string, commentId: number): Promise<IssueCommentFacts | null>;
  commentDays: number;
  now(): Date;
}

export interface CommentNoticeDeps {
  notice(repo: string, issue: number, body: string): Promise<void>;
}

/** The comment's author when the comment may start the line; a failed read is thrown as GitHub being unavailable. */
export async function commentStarterOf(
  deps: CommentReadDeps,
  { repo, issue }: AskedStart,
  commentId: number,
): Promise<number | Refusal> {
  return commentAuthorOf(
    await fromGithub(deps.commentOf(repo, commentId)),
    issue,
    { maxAgeDays: deps.commentDays, now: deps.now() },
  );
}

/** Best effort: the run has started and been recorded, so a notice GitHub refuses is logged, not answered. A joined run was started by someone else, and gets none. */
export async function noticeCommentStart(
  deps: Pick<CommentNoticeDeps, "notice">,
  { repo, issue, comment }: AskedStart,
  line: string,
  started: StartedRun,
): Promise<void> {
  if (!comment || started.joined) {
    return;
  }
  await deps
    .notice(repo, issue, commentStartNotice(started.run.id, line, comment.url))
    .catch((error: unknown) => {
      console.error(
        `[line-start] run ${started.run.id} started, but its notice on ${repo}#${issue} could not be written`,
        error,
      );
    });
}
