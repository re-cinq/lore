import { describe, expect, it } from "vitest";
import type { Tools } from "@re-cinq/floor-station";
import { replyThreadsHandle } from "./station.js";
import { runCoordinates } from "../../test-helpers/brief.fixtures.js";

const TOOLS: Tools = {
  read: () => Promise.resolve(Buffer.from("")),
  produce: () => Promise.resolve(),
  modelCall: () => Promise.resolve(),
  start: () => Promise.reject(new Error("unexpected start")),
  signal: new AbortController().signal,
};

const BRANCH = "lore/implementation-loop/issue-77";

function brief(threadReplies: string) {
  return {
    visitId: "visit-reply-threads",
    ...runCoordinates,
    iteration: 1,
    needs: {
      target: `https://github.com/re-cinq/lore-security@${BRANCH}`,
      thread_replies: threadReplies,
    },
  };
}

describe("loop-reply-threads", () => {
  it("answers thread PRRT_9 and resolves it, and answers PRRT_10 without resolving it, on pull request 12, reading its review threads once", async () => {
    const calls: (string | number)[][] = [];
    const handle = replyThreadsHandle({
      openPullNumber: () => Promise.resolve(12),
      lastCommentIds: (_repo, number) => {
        calls.push(["read threads", number]);

        return Promise.resolve(
          new Map([
            ["PRRT_9", 41],
            ["PRRT_10", 52],
          ]),
        );
      },
      reply: (_repo, number, commentId, body) => {
        calls.push(["reply", number, commentId, body]);

        return Promise.resolve();
      },
      resolve: (_repo, threadId) => {
        calls.push(["resolve", threadId]);

        return Promise.resolve();
      },
    });
    const threadReplies = JSON.stringify([
      {
        thread_id: "PRRT_9",
        comment_id: 41,
        last_comment_id: 41,
        reply: "Renamed to totalCost in abc123.",
        resolve: true,
      },
      {
        thread_id: "PRRT_10",
        comment_id: 52,
        last_comment_id: 52,
        reply: "It returns 0 for an empty cart, so no guard is needed.",
        resolve: false,
      },
    ]);

    expect({
      report: await handle(brief(threadReplies), TOOLS),
      calls,
    }).toEqual({
      report: { outcome: "success" },
      calls: [
        ["read threads", 12],
        ["reply", 12, 41, "Renamed to totalCost in abc123."],
        ["resolve", "PRRT_9"],
        [
          "reply",
          12,
          52,
          "It returns 0 for an empty cart, so no guard is needed.",
        ],
      ],
    });
  });

  it("answers PRRT_9 but leaves PRRT_10 alone because alice commented again after the fix read it", async () => {
    const calls: (string | number)[][] = [];
    const handle = replyThreadsHandle({
      openPullNumber: () => Promise.resolve(12),
      lastCommentIds: () =>
        Promise.resolve(
          new Map([
            ["PRRT_9", 41],
            ["PRRT_10", 77],
          ]),
        ),
      reply: (_repo, number, commentId, body) => {
        calls.push(["reply", number, commentId, body]);

        return Promise.resolve();
      },
      resolve: (_repo, threadId) => {
        calls.push(["resolve", threadId]);

        return Promise.resolve();
      },
    });
    const threadReplies = JSON.stringify([
      {
        thread_id: "PRRT_9",
        comment_id: 41,
        last_comment_id: 41,
        reply: "Renamed to totalCost in abc123.",
        resolve: true,
      },
      {
        thread_id: "PRRT_10",
        comment_id: 52,
        last_comment_id: 52,
        reply: "It returns 0 for an empty cart, so no guard is needed.",
        resolve: true,
      },
    ]);

    expect({
      report: await handle(brief(threadReplies), TOOLS),
      calls,
    }).toEqual({
      report: { outcome: "success" },
      calls: [
        ["reply", 12, 41, "Renamed to totalCost in abc123."],
        ["resolve", "PRRT_9"],
      ],
    });
  });
});
