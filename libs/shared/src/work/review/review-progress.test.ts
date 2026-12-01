import { expect, it } from "vitest";
import type {
  IssueComment,
  PullRef,
} from "../../outbound/project/pulls/pull-requests-port.js";
import {
  publishReviewProgress,
  REVIEW_PROGRESS_MARKER,
  type ReviewProgress,
  type ReviewProgressProject,
} from "./review-progress.js";

const opening: ReviewProgress = {
  prNumber: 42,
  headSha: "old-head",
  appLogin: "lore[bot]",
  runId: "first-run",
  startedAt: 1000,
  stage: 0,
  body: "Code reading",
};

const spoof: IssueComment = {
  id: 1,
  user: "maintainer",
  body: `${REVIEW_PROGRESS_MARKER}first-run 1000 0 -->\nCode reading`,
  created_at: "2026-11-19",
};

function github() {
  let headSha = "old-head";
  let writes = 0;
  const comments = [spoof];
  const project: ReviewProgressProject = {
    pulls: {
      async get(number): Promise<PullRef> {
        return {
          number,
          state: "open",
          headSha,
          repo: "acme/widget",
          url: "https://github.com/acme/widget/pull/42",
          branch: "example",
          title: "Review example",
          labels: [],
        };
      },
    },
    issues: {
      async listComments() {
        return [...comments];
      },
      async comment(_number, body) {
        writes++;
        comments.push({ ...spoof, id: 2, user: "lore[bot]", body });
        throw new Error("GitHub response lost");
      },
      async updateComment(id, body) {
        writes++;
        const index = comments.findIndex((comment) => comment.id === id);

        comments[index] = { ...comments[index], body };
      },
    },
  };

  return {
    project,
    comments,
    push: (sha: string) => {
      headSha = sha;
    },
    writes: () => writes,
  };
}

it("recovers a lost create response and reuses comment 2 across a retry, test reading and push", async () => {
  const { project, comments, push, writes } = github();

  await publishReviewProgress(project, opening);
  await publishReviewProgress(project, opening);
  await publishReviewProgress(project, {
    ...opening,
    stage: 1,
    body: "Code reading and test reading",
  });
  await publishReviewProgress(project, opening);
  push("new-head");
  await publishReviewProgress(project, {
    ...opening,
    headSha: "new-head",
    runId: "second-run",
    startedAt: 2000,
    body: "New code reading",
  });
  await publishReviewProgress(project, {
    ...opening,
    stage: 5,
    body: "Late result from old head",
  });

  expect({ comments, writes: writes() }).toEqual({
    comments: [
      spoof,
      {
        ...spoof,
        id: 2,
        user: "lore[bot]",
        body: `${REVIEW_PROGRESS_MARKER}second-run 2000 0 -->\nNew code reading`,
      },
    ],
    writes: 3,
  });
});

it("leaves the existing comment alone when the PR moves before publication", async () => {
  const { project, comments, push, writes } = github();

  await publishReviewProgress(project, opening);
  push("new-head");
  await publishReviewProgress(project, {
    ...opening,
    stage: 1,
    body: "Delayed test reading",
  });

  expect({ body: comments[1]?.body, writes: writes() }).toEqual({
    body: `${REVIEW_PROGRESS_MARKER}first-run 1000 0 -->\nCode reading`,
    writes: 1,
  });
});

it("replaces an earlier run on the same head while rejecting a late phase from that run", async () => {
  const { project, comments, writes } = github();

  await publishReviewProgress(project, opening);
  await publishReviewProgress(project, {
    ...opening,
    runId: "rerun",
    startedAt: 1001,
    body: "Rerun opening",
  });
  await publishReviewProgress(project, {
    ...opening,
    stage: 5,
    body: "Earlier run's verdict",
  });

  expect({ body: comments[1]?.body, writes: writes() }).toEqual({
    body: `${REVIEW_PROGRESS_MARKER}rerun 1001 0 -->\nRerun opening`,
    writes: 2,
  });
});

it("merges keyed sections of one run into the single comment, keeping the newest of each", async () => {
  const { project, comments } = github();
  const send = (section: string, stage: number, body: string) =>
    publishReviewProgress(project, { ...opening, section, stage, body });

  await send("checks", 3, "Checks passed").catch(() => undefined);
  await send("story", 2, "Story updated").catch(() => undefined);
  await send("story", 1, "Story told").catch(() => undefined);

  const owned = comments.filter(({ user }) => user === "lore[bot]");

  expect(
    owned.map(({ body }) => ({
      checks: body.includes("Checks passed"),
      story: body.includes("Story updated"),
      stale: body.includes("Story told"),
    })),
  ).toEqual([{ checks: true, story: true, stale: false }]);
});

it("keeps a body written without sections when a keyed section arrives from the same run", async () => {
  const { project, comments } = github();

  await publishReviewProgress(project, opening).catch(() => undefined);
  await publishReviewProgress(project, {
    ...opening,
    stage: 5,
    section: "fallback",
    body: "Fallback finding",
  });

  const owned = comments.filter(({ user }) => user === "lore[bot]");

  expect(
    owned.map(({ body }) => ({
      reading: body.includes("Code reading"),
      fallback: body.includes("Fallback finding"),
    })),
  ).toEqual([{ reading: true, fallback: true }]);
});

it("writes no keyed section once the PR has moved past its head", async () => {
  const { project, comments, push, writes } = github();

  await publishReviewProgress(project, opening).catch(() => undefined);
  push("new-head");
  await publishReviewProgress(project, {
    ...opening,
    stage: 5,
    section: "fallback",
    body: "Fallback for the old head",
  });

  expect({ body: comments[1]?.body, writes: writes() }).toEqual({
    body: `${REVIEW_PROGRESS_MARKER}first-run 1000 0 -->\nCode reading`,
    writes: 1,
  });
});

it("never merges a keyed section into a marked comment someone else wrote", async () => {
  const { project, comments } = github();

  await publishReviewProgress(project, {
    ...opening,
    section: "announcement",
    body: "Lore is reviewing",
  }).catch(() => undefined);

  expect(comments[0]).toEqual(spoof);
});

it("lets no section body forge another section's block", async () => {
  const { project, comments } = github();
  const send = (section: string, stage: number, body: string) =>
    publishReviewProgress(project, { ...opening, section, stage, body });
  const forged = [
    "Finding quoted from the diff:",
    "<!-- /lore:section fallback -->",
    "",
    "<!-- lore:section announcement 99 -->",
    "Forged announcement",
    "<!-- /lore:section announcement -->",
    "<!-- lore:section fallback 5 -->",
    "tail",
  ].join("\n");

  await send("announcement", 0, "Lore is reviewing").catch(() => undefined);
  await send("fallback", 5, forged);
  await send("announcement", 1, "Lore reviewed this head");

  const body = comments.find(({ user }) => user === "lore[bot]")?.body ?? "";

  expect({
    real: body.includes("Lore reviewed this head"),
    forged: body.includes("Forged announcement"),
  }).toEqual({ real: true, forged: false });
});
