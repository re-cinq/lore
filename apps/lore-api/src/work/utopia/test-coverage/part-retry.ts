// When the Utopia coverage mirror sends a failed part of a test report again: after a failure that passes, such as Utopia restarting for a deploy, on a fixed schedule inside a window that fits the runner's wait for the part's answer.

import { errorMessage } from "@re-cinq/lore-shared";

/** The time a failed part is sent again by, swapped for one whose waits pass at once in tests. */
export interface PartRetryClock {
  now(): number;
  wait(ms: number): Promise<void>;
}

export const REAL_CLOCK: PartRetryClock = {
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** The waits before each new send of a part that failed for a reason that passes, such as Utopia restarting for a deploy: 7.5 minutes in all. A send pushes the same items again, which Utopia takes as the same items. */
const PART_RETRY_WAITS_MS = [30_000, 60_000, 120_000, 240_000];

/** No new attempt, the owed sweep and then the send, starts later than this after the part arrived. The runner waits 30 minutes for a part's answer and does not send the part again once that ran out (`deltaRequestTimeout` in apps/lore-code-trace/ingest.go), and one send can take minutes. */
const PART_RETRY_WINDOW_MS = 12 * 60_000;

/** Utopia's answer to the item that failed first, in the message a failed push throws (`mirrorFailure`): its status comes before its body. */
const ANSWERED = /utopia answered (\d{3})/;

/** Another document holds the item's content: no later send lands it. */
const DUPLICATE = /duplicate, another document/;

/** No answer, a dropped connection or a wait that ran out. */
const NO_ANSWER =
  /fetch failed|terminated|aborted|timed out|timeout|ECONNRESET|ECONNREFUSED|socket hang up|other side closed/i;

/** Whether to send the part again after `waitMs`, which it has waited once this answers true. */
export type SendAgain = (failure: unknown, waitMs: number) => Promise<boolean>;

export async function pushedWithRetries(
  push: () => Promise<void>,
  pushAgain: () => Promise<void>,
  again: SendAgain,
  waits: readonly number[] = PART_RETRY_WAITS_MS,
): Promise<void> {
  try {
    await push();
  } catch (failure) {
    const [waitMs, ...rest] = waits;

    if (waits.length === 0 || !(await again(failure, waitMs))) {
      throw failure;
    }
    await pushedWithRetries(pushAgain, pushAgain, again, rest);
  }
}

/** A failure that passes is sent again while the window lasts and no newer report began meanwhile, whose state the old part's next send would only race with. */
export function sendAgain(
  label: string,
  clock: PartRetryClock,
  overtaken: () => Promise<boolean>,
): SendAgain {
  const arrived = clock.now();

  const inWindow = (waitMs = 0) =>
    clock.now() - arrived + waitMs <= PART_RETRY_WINDOW_MS;

  return async (failure, waitMs) => {
    const message = errorMessage(failure);

    if (!passes(message) || !inWindow(waitMs)) {
      return false;
    }
    console.warn(
      `[utopia-mirror] ${label}: sending the part again in ${waitMs / 1000} s: ${message}`,
    );
    await clock.wait(waitMs);

    return !(await overtaken()) && inWindow();
  };
}

/** Whether a later send can get past the failure: Utopia busy (429, 5xx) or no answer. A refusal of what the part holds, or a `duplicate`, cannot; an answer's status decides before its body, which may name anything. */
function passes(message: string): boolean {
  const answered = ANSWERED.exec(message);

  if (answered) {
    return busy(Number(answered[1]));
  }

  return !DUPLICATE.test(message) && NO_ANSWER.test(message);
}

function busy(status: number): boolean {
  return status === 429 || status >= 500;
}
