// The "Lore is reviewing" announcement, written as a keyed section of the PR's single Lore-owned summary comment.
import type { StartedRun } from "@re-cinq/floor-client";
import type { PullRef } from "../../outbound/project/pulls/pull-requests-port.js";
import {
  publishReviewProgress,
  type ReviewProgress,
  type ReviewProgressProject,
} from "./review-progress.js";
import { REVIEW_HELP } from "./review-summary.js";

interface AnnouncementDeps {
  pulls: ReviewProgressProject["pulls"] & {
    comment(prNumber: number, body: string): Promise<unknown>;
  };
  issues: Partial<ReviewProgressProject["issues"]>;
  uiUrl?: string;
  loreAppLogin?: string;
}

export async function announceReview(
  deps: AnnouncementDeps,
  pr: PullRef,
  run: StartedRun["run"],
): Promise<void> {
  const { pulls, issues, uiUrl, loreAppLogin } = deps;
  const body = `Lore is reviewing this PR — ${runLink(run.id, uiUrl)}.\n\n${REVIEW_HELP}`;

  if (!loreAppLogin || !pr.headSha || !hasCommentApi(issues)) {
    await pulls.comment(pr.number, body);

    return;
  }
  await publishReviewProgress(
    { pulls, issues },
    progressOf(
      { prNumber: pr.number, headSha: pr.headSha, appLogin: loreAppLogin },
      run,
      body,
    ),
  );
}

function progressOf(
  {
    prNumber,
    headSha,
    appLogin,
  }: Pick<ReviewProgress, "prNumber" | "headSha" | "appLogin">,
  run: StartedRun["run"],
  body: string,
): ReviewProgress {
  return {
    prNumber,
    headSha,
    appLogin,
    runId: run.id,
    startedAt: Date.parse(run.createdAt),
    stage: 0,
    body,
    section: "announcement",
  };
}

function hasCommentApi(
  issues: Partial<ReviewProgressProject["issues"]>,
): issues is ReviewProgressProject["issues"] {
  return Boolean(issues.listComments && issues.comment && issues.updateComment);
}

function runLink(runId: string, uiUrl?: string): string {
  return uiUrl
    ? `[${runId}](${uiUrl.replace(/\/+$/, "")}/assembly-runs/${runId})`
    : runId;
}
