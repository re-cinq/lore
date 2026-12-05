// A pull request that is opened or pushed to gets its repository's pack checked: lore-api reads `.lore/` at the pull request's head and writes the `lore/pack` check run. This service only asks.
import { z } from "zod";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { EventHandler } from "@re-cinq/lore-shared/project/events/drain-loop.js";
import type { LoreApiAnswer } from "../outbound/lore-api-client.js";

export const REPO_PACK_CHECK_EVENTS: readonly string[] = [
  "github.pull_request.opened",
  "github.pull_request.synchronize",
  "github.pull_request.reopened",
];

export interface RepoPackCheckDeps {
  /** Posts to lore-api's `POST /api/repos/{owner}/{repo}/pack/check` and answers what it said, in one line. */
  check(repo: string, pullNumber: number): Promise<string>;
}

export function repoPackCheckHandlers(
  deps: RepoPackCheckDeps,
): Map<string, EventHandler> {
  return new Map(
    REPO_PACK_CHECK_EVENTS.map((event) => [event, onPullRequest(deps)]),
  );
}

function onPullRequest(deps: RepoPackCheckDeps): EventHandler {
  return async (params) => {
    const { repo, pr_number: pullNumber } = params as {
      repo?: string;
      pr_number?: unknown;
    };

    if (!repo || !isPullNumber(pullNumber)) {
      return;
    }

    console.log(
      `[stations] pack check of ${repo}#${String(pullNumber)}: ${await deps.check(repo, pullNumber)}`,
    );
  };
}

function isPullNumber(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > 0;
}

const CheckResultSchema = z.object({
  status: z.string(),
  refused: z.array(z.unknown()),
});

/** What the handler logs of lore-api's answer. A 5xx or a 429 throws, so the delivery is tried again; another refusal would be refused again, and is only logged. */
export function repoPackCheckLine(answer: LoreApiAnswer): string {
  const refusal = `HTTP ${String(answer.status)} ${answer.body.slice(0, 300)}`;

  enforceTrue(answer.status < 500 && answer.status !== 429, Error, refusal);

  if (answer.status !== 200) {
    return refusal;
  }
  const result = CheckResultSchema.safeParse(parsedJson(answer.body));

  enforceTrue(
    result.success,
    Error,
    `200 with an unreadable answer: ${answer.body.slice(0, 300)}`,
  );

  const { status, refused } = result.data;

  return `${status}, ${String(refused.length)} refused`;
}

function parsedJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
