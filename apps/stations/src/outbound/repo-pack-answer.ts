import type { z } from "zod";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { LoreApiAnswer } from "./lore-api-client.js";

/** What a handler logs of lore-api's answer about a repository's pack. A 5xx or a 429 throws, so the delivery is tried again; another refusal would be refused again, and is only logged. */
export function repoPackAnswerLine<Result>(
  answer: LoreApiAnswer,
  schema: z.ZodType<Result>,
  describe: (result: Result) => string,
): string {
  const refusal = `HTTP ${String(answer.status)} ${answer.body.slice(0, 300)}`;

  enforceTrue(answer.status < 500 && answer.status !== 429, Error, refusal);

  if (answer.status !== 200) {
    return refusal;
  }
  const result = schema.safeParse(parsedJson(answer.body));

  enforceTrue(
    result.success,
    Error,
    `200 with an unreadable answer: ${answer.body.slice(0, 300)}`,
  );

  return describe(result.data);
}

export function parsedJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
