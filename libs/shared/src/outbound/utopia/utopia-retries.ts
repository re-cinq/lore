// When a call to Utopia is sent again: once after a 429 or 5xx, and, for a push, after a wait that ran out with no answer.

import { enforceTrue } from "../../lib/enforce.js";

/** Utopia was busy rather than refusing what it was sent. */
export function busyStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/** How often a push that timed out is sent again. */
const TIMEOUT_RETRIES = 2;

export interface RetryPolicy {
  /** The wait before the one retry a 429 or 5xx gets, and before a timed-out push is sent again; doubled before it is sent a third time. */
  delayMs: number;
  /** A push lands the same however often it is sent, so one that got no answer in time is sent again; a call that creates something is not. */
  repeatable: boolean;
}

/** What is still left to retry: the timeouts of a repeatable call and the one 429 or 5xx, counted apart, so either can come first. */
interface RetriesLeft {
  timeouts: number;
  timeoutWaitMs: number;
  busy: number;
}

/** The answer of `call`, sent again once when it was a 429 or 5xx; a repeatable call that timed out is sent again too, twice at most, before its timeout is thrown, whether or not a 429 or 5xx came before it. */
export function answeredWithRetries<Answer extends { status: number }>(
  call: () => Promise<Answer>,
  policy: RetryPolicy,
): Promise<Answer> {
  return attempt(call, policy, {
    timeouts: policy.repeatable ? TIMEOUT_RETRIES : 0,
    timeoutWaitMs: policy.delayMs,
    busy: 1,
  });
}

async function attempt<Answer extends { status: number }>(
  call: () => Promise<Answer>,
  policy: RetryPolicy,
  left: RetriesLeft,
): Promise<Answer> {
  const answer = await answerOrTimeout(call, left);

  if (answer === "timed out") {
    return retryAfter(left.timeoutWaitMs, () =>
      attempt(call, policy, afterTimeout(left)),
    );
  }

  if (left.busy === 0 || !busyStatus(answer.status)) {
    return answer;
  }

  return retryAfter(policy.delayMs, () =>
    attempt(call, policy, { ...left, busy: left.busy - 1 }),
  );
}

function afterTimeout(left: RetriesLeft): RetriesLeft {
  return {
    ...left,
    timeouts: left.timeouts - 1,
    timeoutWaitMs: left.timeoutWaitMs * 2,
  };
}

/** The answer, or "timed out" when the call timed out with a retry left for that; any other failure is thrown. */
async function answerOrTimeout<Answer>(
  call: () => Promise<Answer>,
  left: RetriesLeft,
): Promise<Answer | "timed out"> {
  try {
    return await call();
  } catch (error) {
    enforceTrue(left.timeouts > 0 && timedOut(error), () => error as Error, "");

    return "timed out";
  }
}

/** What `AbortSignal.timeout` aborts a fetch with. */
function timedOut(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

async function retryAfter<Answer>(
  delayMs: number,
  again: () => Promise<Answer>,
): Promise<Answer> {
  await new Promise((resolve) => setTimeout(resolve, delayMs));

  return again();
}
