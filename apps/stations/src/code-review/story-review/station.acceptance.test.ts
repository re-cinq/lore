import { expect, it } from "vitest";
import type { Brief, Tools } from "@re-cinq/floor-station";
import type { IssueComment } from "@re-cinq/lore-shared/project/pulls/pull-requests-port.js";
import { REVIEW_PROGRESS_MARKER } from "@re-cinq/lore-shared/review/review-progress.js";
import { reviewProgressHandle } from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const HEAD_SHA = "a".repeat(40);
const PR_URL = "https://github.com/re-cinq/lore/pull/412";

const story = JSON.stringify({
  status: "complete",
  story: [{ text: "A locked item keeps its name.", tests: [] }],
});

it("includes the assembly-line run link in the hosted summary comment", async () => {
  const comments: IssueComment[] = [];
  const previousUiUrl = process.env.LORE_UI_URL;

  process.env.LORE_UI_URL = "https://lore.test";

  try {
    const deps = {
      async visit() {
        return {
          lineId: "code-review",
          nodeId: "publish-story",
          runId: "run-7",
          repo: "github.com/re-cinq/lore",
          startedAt: 1000,
        };
      },
      async appLogin() {
        return "lore[bot]";
      },
      uiUrl: "https://lore.test",
      async project() {
        return {
          pulls: {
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
              };
            },
          },
          issues: {
            async listComments() {
              return [...comments];
            },
            async comment(_number: number, body: string) {
              comments.push({
                id: 1,
                user: "lore[bot]",
                body,
                created_at: "2026-11-20T10:00:00.000Z",
              });
            },
            async updateComment(id: number, body: string) {
              const index = comments.findIndex((comment) => comment.id === id);

              comments[index] = { ...comments[index], body };
            },
          },
        };
      },
      async serialize(
        _repo: string,
        _prNumber: number,
        publish: () => Promise<void>,
      ) {
        await publish();
      },
    };
    const brief: Brief = {
      visitId: "visit-7",
      ...runCoordinates,
      runId: "run-7",
      iteration: 1,
      needs: {
        pr_url: PR_URL,
        revision: HEAD_SHA,
        story: "blob://story",
      },
    };
    const tools: Tools = {
      signal: new AbortController().signal,
      async read() {
        return Buffer.from(story);
      },
      async produce() {},
      async modelCall() {},
      start: () => Promise.reject(new Error("unexpected start")),
    };

    const report = await reviewProgressHandle(deps)(brief, tools);

    expect({
      outcome: report.outcome,
      count: comments.length,
      startsWithMarker: comments[0]?.body.startsWith(REVIEW_PROGRESS_MARKER),
      hasRunLink: comments[0]?.body.includes(
        "https://lore.test/assembly-runs/run-7",
      ),
    }).toEqual({
      outcome: "success",
      count: 1,
      startsWithMarker: true,
      hasRunLink: true,
    });
  } finally {
    if (previousUiUrl === undefined) {
      delete process.env.LORE_UI_URL;
    }

    if (previousUiUrl !== undefined) {
      process.env.LORE_UI_URL = previousUiUrl;
    }
  }
});
