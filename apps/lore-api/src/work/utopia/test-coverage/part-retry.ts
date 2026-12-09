// When a part of a test report the Utopia mirror owes is sent again: after a failure that passes, such as Utopia restarting for a deploy or down for an hour, with a growing wait, for as long as a day after CI sent it.

import { errorMessage } from "@re-cinq/lore-shared";

/** The waits before each new send of a part that failed for a reason that passes; the last one repeats. A send pushes the same items again, which Utopia takes as the same items. */
const PART_RETRY_WAITS_S = [30, 60, 120, 240, 480, 600];

/** A part still failing a day after CI sent it is given up: the next report sends its tests anew. */
export const PART_OWED_FOR_MS = 24 * 60 * 60_000;

/** Utopia's answer to the item that failed first, in the message a failed push throws (`mirrorFailure`): its status comes before its body. */
const ANSWERED = /utopia answered (\d{3})/;

/** Another document holds the item's content: no later send lands it. */
const DUPLICATE = /duplicate, another document/;

/** No answer, a dropped connection or a wait that ran out. */
const NO_ANSWER =
  /fetch failed|terminated|aborted|timed out|timeout|ECONNRESET|ECONNREFUSED|socket hang up|other side closed/i;

/** Postgres lost the connection, was shut down or restarted, ran out of connections, or rolled back a serialization conflict or deadlock (SQLSTATE class 08, 57P01-57P03, 53300, 40001, 40P01): the ledger write that failed lands on a later send. */
const DATABASE_GONE = /^(08...|57P0[123]|53300|40001|40P01)$/;

/** Why a send failed, as the retry counter names it. */
export type FailureClass =
  "no_answer" | "busy" | "database" | "refused" | "duplicate" | "other";

export function failureClass(failure: unknown): FailureClass {
  if (DATABASE_GONE.test(sqlState(failure))) {
    return "database";
  }
  const message = errorMessage(failure);
  const answered = ANSWERED.exec(message);

  if (answered) {
    return busy(Number(answered[1])) ? "busy" : "refused";
  }

  if (DUPLICATE.test(message)) {
    return "duplicate";
  }

  return NO_ANSWER.test(message) ? "no_answer" : "other";
}

/** Whether a later send can get past the failure, Utopia busy (429, 5xx), no answer or Postgres gone for a moment, while the part is not yet a day old. A refusal of what the part holds, or a `duplicate`, cannot; an answer's status decides before its body, which may name anything. */
export function owedAgain(
  failure: unknown,
  arrivedAt: number,
  now: number,
): boolean {
  return passesLater(failure) && now - arrivedAt < PART_OWED_FOR_MS;
}

/** Whether a later send can get past the failure, however old the part: Utopia busy, no answer or Postgres gone for a moment. */
export function passesLater(failure: unknown): boolean {
  return ["no_answer", "busy", "database"].includes(failureClass(failure));
}

/** The wait before the next send of a part taken `attempts` times. */
export function retryWaitSeconds(attempts: number): number {
  const at = Math.min(Math.max(attempts, 1), PART_RETRY_WAITS_S.length) - 1;

  return PART_RETRY_WAITS_S[at];
}

function busy(status: number): boolean {
  return status === 429 || status >= 500;
}

function sqlState(failure: unknown): string {
  const code = (failure as { code?: unknown } | null | undefined)?.code;

  return typeof code === "string" ? code : "";
}
