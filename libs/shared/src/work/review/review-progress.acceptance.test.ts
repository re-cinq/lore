import { FloorRuns } from "../../outbound/project/runs/runs.js";
import { expect, it } from "vitest";
import type { RunView } from "@re-cinq/floor-client";
import type {
  IssueComment,
  PullRef,
} from "../../outbound/project/pulls/pull-requests-port.js";
import { recordedFloor } from "../../outbound/floor/recorded-floor.js";
import { startReview, type ReviewStartDeps } from "./floor-review-start.js";
import {
  publishReviewProgress,
  REVIEW_PROGRESS_MARKER,
  type ReviewProgressProject,
} from "./review-progress.js";

const PR_URL = "https://github.com/re-cinq/lore/pull/412";
const STARTED_AT = Date.parse("2026-11-20T10:00:00.000Z");

function github(headSha = "head-1") {
  let nextId = 1;
  const comments: IssueComment[] = [];
  const pull: PullRef = {
    repo: "re-cinq/lore",
    number: 412,
    title: "Fix the login",
    branch: "fix/login",
    state: "open",
    labels: [],
    url: PR_URL,
    author: "gedaiu",
    draft: false,
    headSha,
    body: "",
  };
  const issues = {
    async get() {
      return null;
    },
    async listComments() {
      return [...comments];
    },
    async comment(_number: number, body: string) {
      comments.push({
        id: nextId++,
        user: "lore[bot]",
        body,
        created_at: "2026-11-20T10:00:00.000Z",
      });
    },
    async updateComment(id: number, body: string) {
      const index = comments.findIndex((comment) => comment.id === id);

      comments[index] = { ...comments[index], body };
    },
  };
  const project: ReviewProgressProject = {
    pulls: {
      async get() {
        return pull;
      },
    },
    issues,
  };

  return { comments, pull, issues, project };
}

it("preserves and merges keyed sections on the same head even when lower-stage updates arrive later", async () => {
  const { comments, project } = github();
  const base = {
    prNumber: 412,
    headSha: "head-1",
    appLogin: "lore[bot]",
    runId: "run-1",
    startedAt: STARTED_AT,
  };
  const checks = {
    ...base,
    stage: 3,
    section: "checks",
    body: "Checks passed",
  };
  const story = { ...base, stage: 1, section: "story", body: "Story told" };
  const storyNext = {
    ...base,
    stage: 2,
    section: "story",
    body: "Story updated",
  };
  const fallback = {
    ...base,
    stage: 5,
    section: "fallback",
    body: "Fallback findings",
  };

  await publishReviewProgress(project, checks);
  await publishReviewProgress(project, story);
  await publishReviewProgress(project, storyNext);
  await publishReviewProgress(project, fallback);

  expect({
    count: comments.length,
    hasChecks: comments[0]?.body.includes("Checks passed"),
    hasUpdatedStory: comments[0]?.body.includes("Story updated"),
    hasOldStory: comments[0]?.body.includes("Story told"),
    hasFallback: comments[0]?.body.includes("Fallback findings"),
  }).toEqual({
    count: 1,
    hasChecks: true,
    hasUpdatedStory: true,
    hasOldStory: false,
    hasFallback: true,
  });
});

it("routes startReview announcement through the single Lore-owned summary comment and merges with story progress", async () => {
  const { comments, pull, issues, project } = github("sha-new");
  const runView: RunView = {
    id: "run-1",
    lineId: "code-review",
    lineHash: "hash",
    repo: "github.com/re-cinq/lore",
    subjectKey: `pr_url:${PR_URL}`,
    startItems: {},
    outcome: null,
    reason: null,
    createdAt: "2026-11-20T10:00:00.000Z",
    finishedAt: null,
  };
  const recorded = recordedFloor((request) =>
    request.path.startsWith("/assembly-runs?")
      ? { items: [], nextCursor: null }
      : { run: runView, joined: false },
  );
  const pulls = {
    get: async () => pull,
    comment: issues.comment,
    listCommits: async () => [],
    listReviews: async () => [],
    listComments: async () => [],
    listReviewThreads: async () => [],
    listChecks: async () => [],
    netChange: async () => null,
  };
  const deps: ReviewStartDeps = {
    floor: recorded.floor,
    runs: new FloorRuns("re-cinq/lore", recorded.floor),
    pulls,
    issues,
    checks: { upsertCheckRun: async () => {} },
    uiUrl: "https://lore.test",
    loreAppLogin: "lore[bot]",
  };

  const storyProgress = {
    prNumber: 412,
    headSha: "sha-new",
    appLogin: "lore[bot]",
    runId: "run-1",
    startedAt: STARTED_AT,
    stage: 1,
    body: "Story summary for sha-new",
    section: "story",
  };

  await startReview(deps, {
    repo: "re-cinq/lore",
    prNumber: 412,
    autoReview: true,
  });
  await publishReviewProgress(project, storyProgress);

  expect({
    count: comments.length,
    startsWithMarker: comments[0]?.body.startsWith(REVIEW_PROGRESS_MARKER),
    hasRunLink: comments[0]?.body.includes(
      "https://lore.test/assembly-runs/run-1",
    ),
    hasStory: comments[0]?.body.includes("Story summary for sha-new"),
  }).toEqual({
    count: 1,
    startsWithMarker: true,
    hasRunLink: true,
    hasStory: true,
  });
});
