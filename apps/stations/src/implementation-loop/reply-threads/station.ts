// Answers the review threads the loop's agent wrote replies for, resolving the ones it says are settled.

import {
  defineStation,
  type Handle,
  type RunningStation,
} from "@re-cinq/floor-station";
import { parseGitRef } from "@re-cinq/lore-shared/floor/floor-items.js";
import { errorMessage } from "@re-cinq/lore-shared/lib/error-classify.js";
import { projectFor } from "../../outbound/project-boot.js";
import { openPullOn } from "../open-pull-on-branch.js";

export interface ReplyThreadsDeps {
  openPullNumber(repo: string, branch: string): Promise<number | undefined>;
  lastCommentIds(
    repo: string,
    number: number,
  ): Promise<ReadonlyMap<string, number>>;
  reply(
    repo: string,
    number: number,
    commentId: number,
    body: string,
  ): Promise<void>;
  resolve(repo: string, threadId: string): Promise<void>;
}

interface ThreadAnswer {
  threadId: string;
  commentId: number;
  lastCommentId: number;
  reply: string;
  resolve: boolean;
}

const productionDeps: ReplyThreadsDeps = {
  openPullNumber: async (repo, branch) =>
    (await openPullOn((await projectFor(repo)).pulls, branch))?.number,
  lastCommentIds: async (repo, number) => {
    const { pulls } = await projectFor(repo);
    const threads = await pulls.listReviewThreads(number);

    return new Map(
      threads.flatMap((thread) => {
        const id = lastCommentIdOf(thread.comments);

        return id === undefined || id === null ? [] : [[thread.id, id]];
      }),
    );
  },
  reply: async (repo, number, commentId, body) =>
    (await projectFor(repo)).pulls.replyToReviewComment(
      number,
      commentId,
      body,
    ),
  resolve: async (repo, threadId) =>
    (await projectFor(repo)).pulls.resolveReviewThread(threadId),
};

export function replyThreadsHandle(deps: ReplyThreadsDeps): Handle {
  return async ({ needs }) => {
    const { repo, branch } = parseGitRef(needs.target);

    try {
      const replies: unknown = JSON.parse(needs.thread_replies);

      if (!Array.isArray(replies)) {
        return { outcome: "failed", error: "thread_replies is not an array" };
      }

      const answers = (replies as Record<string, unknown>[]).map(
        parseThreadAnswer,
      );

      return await postReplies(deps, repo, branch, answers);
    } catch (err) {
      return { outcome: "failed", error: errorMessage(err) };
    }
  };
}

// The agent's `thread_replies` JSON speaks snake_case; this is the only place that knows.
function parseThreadAnswer(entry: Record<string, unknown>): ThreadAnswer {
  return {
    threadId: entry.thread_id as string,
    commentId: entry.comment_id as number,
    lastCommentId: entry.last_comment_id as number,
    reply: entry.reply as string,
    resolve: entry.resolve as boolean,
  };
}

async function postReplies(
  deps: ReplyThreadsDeps,
  repo: string,
  branch: string,
  answers: ThreadAnswer[],
): ReturnType<Handle> {
  const number = await deps.openPullNumber(repo, branch);

  if (number === undefined) {
    return { outcome: "failed", error: `no open pull request on ${branch}` };
  }

  const lastCommentIds = await deps.lastCommentIds(repo, number);
  const unchanged = answers.filter(
    (answer) => lastCommentIds.get(answer.threadId) === answer.lastCommentId,
  );

  for (const answer of unchanged) {
    await answerThread(deps, repo, number, answer);
  }

  return { outcome: "success" };
}

async function answerThread(
  deps: ReplyThreadsDeps,
  repo: string,
  number: number,
  answer: ThreadAnswer,
): Promise<void> {
  await deps.reply(repo, number, answer.commentId, answer.reply);

  if (answer.resolve) {
    await deps.resolve(repo, answer.threadId);
  }
}

function lastCommentIdOf(
  comments: readonly { databaseId: number | null }[],
): number | null | undefined {
  return comments.at(-1)?.databaseId;
}

export function startReplyThreadsStation(): RunningStation {
  return defineStation(
    "loop-reply-threads",
    replyThreadsHandle(productionDeps),
  );
}
