import { expect, it } from "vitest";
import type {
  IssueComment,
  PullRef,
} from "../../outbound/project/pulls/pull-requests-port.js";
import {
  publishReviewProgress,
  type ReviewProgress,
  type ReviewProgressProject,
} from "./review-progress.js";

const opening: ReviewProgress = {
  prNumber: 42,
  headSha: "the-head",
  appLogin: "lore[bot]",
  runId: "first-run",
  startedAt: 1000,
  stage: 0,
  body: "Code reading",
};

type PullRead = () => Promise<Pick<PullRef, "state" | "headSha"> | null>;

const openOnHead: PullRead = async () => ({
  state: "open",
  headSha: "the-head",
});

function github(read: PullRead = openOnHead) {
  let writes = 0;
  const comments: IssueComment[] = [];
  const project: ReviewProgressProject = {
    pulls: { get: read },
    issues: {
      async listComments() {
        return [...comments];
      },
      async comment(_number, body) {
        writes++;
        comments.push({
          id: comments.length + 1,
          user: "lore[bot]",
          body,
          created_at: "2026-11-20",
        });
      },
      async updateComment(id, body) {
        writes++;
        const index = comments.findIndex((comment) => comment.id === id);

        comments[index] = { ...comments[index], body };
      },
    },
  };

  return { project, comments, writes: () => writes };
}

it("drops a keyed section from an earlier run once a newer run owns the comment on the same head", async () => {
  const { project, comments, writes } = github();

  await publishReviewProgress(project, {
    ...opening,
    runId: "second-run",
    startedAt: 2000,
    section: "announcement",
    body: "Second run reviewing",
  });
  await publishReviewProgress(project, {
    ...opening,
    stage: 5,
    section: "fallback",
    body: "Late fallback from the first run",
  });

  expect({
    count: comments.length,
    newer: comments[0]?.body.includes("Second run reviewing"),
    stale: comments[0]?.body.includes("Late fallback from the first run"),
    writes: writes(),
  }).toEqual({ count: 1, newer: true, stale: false, writes: 1 });
});

it("writes no keyed section when the pull request read fails", async () => {
  const { project, writes } = github(async () => {
    throw new Error("GitHub 502");
  });

  await expect(
    publishReviewProgress(project, {
      ...opening,
      section: "fallback",
      body: "Fallback finding",
    }),
  ).rejects.toThrow("GitHub 502");
  expect(writes()).toBe(0);
});

it("writes no keyed section when the pull request cannot be found", async () => {
  const { project, writes } = github(async () => null);

  await publishReviewProgress(project, {
    ...opening,
    section: "fallback",
    body: "Fallback finding",
  });

  expect(writes()).toBe(0);
});
