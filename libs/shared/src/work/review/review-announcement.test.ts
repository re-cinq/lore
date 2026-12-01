import { expect, it } from "vitest";
import type { RunView } from "@re-cinq/floor-client";
import type {
  IssueComment,
  PullRef,
} from "../../outbound/project/pulls/pull-requests-port.js";
import { announceReview } from "./review-announcement.js";

const PR_URL = "https://github.com/re-cinq/lore/pull/412";

const run: RunView = {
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

const announced: PullRef = {
  repo: "re-cinq/lore",
  number: 412,
  title: "Fix the login",
  branch: "fix/login",
  state: "open",
  labels: [],
  url: PR_URL,
  author: "gedaiu",
  headSha: "sha-announced",
};

function github(current: Pick<PullRef, "state" | "headSha">) {
  const comments: IssueComment[] = [];
  const plain: string[] = [];
  const deps = {
    pulls: {
      async get() {
        return { ...announced, ...current };
      },
      async comment(_number: number, body: string) {
        plain.push(body);
      },
    },
    issues: {
      async listComments() {
        return [...comments];
      },
      async comment(_number: number, body: string) {
        comments.push({
          id: comments.length + 1,
          user: "lore[bot]",
          body,
          created_at: "2026-11-20T10:00:00.000Z",
        });
      },
      async updateComment() {},
    },
    uiUrl: "https://lore.test",
    loreAppLogin: "lore[bot]",
  };

  return { deps, comments, plain };
}

it("announces nothing when the pull request moved past the head the review started on", async () => {
  const { deps, comments, plain } = github({
    state: "open",
    headSha: "sha-pushed-since",
  });

  await announceReview(deps, announced, run);

  expect({ summary: comments.length, plain: plain.length }).toEqual({
    summary: 0,
    plain: 0,
  });
});

it("announces nothing on a pull request closed before the announcement", async () => {
  const { deps, comments, plain } = github({
    state: "closed",
    headSha: "sha-announced",
  });

  await announceReview(deps, announced, run);

  expect({ summary: comments.length, plain: plain.length }).toEqual({
    summary: 0,
    plain: 0,
  });
});
