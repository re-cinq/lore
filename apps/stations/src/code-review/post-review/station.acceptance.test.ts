import { expect, it } from "vitest";
import type { Brief, Tools } from "@re-cinq/floor-station";
import type { CheckRunInput } from "@re-cinq/lore-shared/project/lib/github-port.js";
import type { IssueComment } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { REVIEW_PROGRESS_MARKER } from "@re-cinq/lore-shared/review/review-progress.js";
import { reviewProgressHandle } from "../story-review/station.js";
import { postReviewHandle } from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const HEAD_SHA = "a".repeat(40);
const PR_URL = "https://github.com/re-cinq/lore/pull/412";

const story = JSON.stringify({
  status: "complete",
  story: [{ text: "A locked item keeps its name.", tests: [] }],
});
const matches = JSON.stringify({
  status: "complete",
  summary: "It does.",
  gaps: [],
});
const changesRequestedOutput = [
  "Looked at the diff.",
  "```REVIEW_FINDINGS",
  JSON.stringify({
    verdict: "changes_requested",
    findings: [
      { path: "src/a.ts", line: 12, label: "issue", subject: "null deref" },
    ],
  }),
  "```",
  "REVIEW_RESULT:CHANGES_REQUESTED:null deref",
].join("\n");

it("routes the FR5.1 plain-comment fallback through the single Lore-owned summary comment while preserving existing sections", async () => {
  let nextId = 1;
  const comments: IssueComment[] = [];
  const checks: CheckRunInput[] = [];
  const issues = {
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
  const pulls = {
    async createReview() {
      throw new Error("Validation Failed");
    },
    comment: issues.comment,
    async getDiff() {
      return "";
    },
    async get() {
      return {
        repo: "re-cinq/lore",
        number: 412,
        title: "Fix",
        branch: "fix/branch",
        state: "open" as const,
        labels: [],
        url: PR_URL,
        headSha: HEAD_SHA,
        baseBranch: "main",
        author: "gedaiu",
      };
    },
    async getBranchRule() {
      return {
        requiredApprovals: 0,
        codeOwnersReview: false,
        requiredChecks: [],
      };
    },
    async resolveReviewThread() {},
    async listReviews() {
      return [];
    },
    listIssueComments: issues.listComments,
  };
  const project = {
    pulls,
    issues,
    async upsertCheckRun(input: CheckRunInput) {
      checks.push(input);
    },
  };

  await reviewProgressHandle({
    async visit() {
      return {
        lineId: "code-review",
        nodeId: "finalize",
        runId: "run-7",
        repo: "github.com/re-cinq/lore",
        startedAt: 1000,
      };
    },
    async appLogin() {
      return "lore[bot]";
    },
    async project() {
      return project;
    },
    async serialize(
      _repo: string,
      _prNumber: number,
      publish: () => Promise<void>,
    ) {
      await publish();
    },
  })(
    {
      visitId: "visit-finalize",
      ...runCoordinates,
      runId: "run-7",
      iteration: 1,
      needs: {
        pr_url: PR_URL,
        revision: HEAD_SHA,
        story: "blob://story",
        implementation_check: "blob://impl",
        issue_check: "blob://issue",
      },
    },
    {
      signal: new AbortController().signal,
      async read(name: string) {
        return Buffer.from(name === "story" ? story : matches);
      },
      async produce() {},
      async modelCall() {},
      start: () => Promise.reject(new Error("unexpected start")),
    },
  );

  const postDeps = {
    async project() {
      return project;
    },
    async reviewModel() {
      return undefined;
    },
    async reviewerFor() {
      return undefined;
    },
    async appLogin() {
      return "lore[bot]";
    },
  };
  const postBrief: Brief = {
    visitId: "visit-post",
    ...runCoordinates,
    runId: "run-7",
    iteration: 1,
    needs: {
      pr_url: PR_URL,
      head_sha: HEAD_SHA,
      review_run: "run-7",
      review_output: "blob://review",
    },
  };
  const postTools: Tools = {
    signal: new AbortController().signal,
    async read() {
      return Buffer.from(changesRequestedOutput);
    },
    async produce() {},
    async modelCall() {},
    start: () => Promise.reject(new Error("unexpected start")),
  };

  const report = await postReviewHandle(postDeps)(postBrief, postTools);

  expect({
    outcome: report.outcome,
    count: comments.length,
    startsWithMarker: comments[0]?.body.startsWith(REVIEW_PROGRESS_MARKER),
    hasStory: comments[0]?.body.includes("A locked item keeps its name."),
    hasFallbackFinding: comments[0]?.body.includes("null deref"),
    checkConclusion: checks[0]?.conclusion,
  }).toEqual({
    outcome: "success",
    count: 1,
    startsWithMarker: true,
    hasStory: true,
    hasFallbackFinding: true,
    checkConclusion: "neutral",
  });
});
