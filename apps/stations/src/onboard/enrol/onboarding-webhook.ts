// A first onboarding's webhook (#4341): the request that queued it set none, so the enrol station asks lore-api, with the stations' own token, to set it as the App. lore-api stores the repository's own signing secret before it changes anything on GitHub.

import type { WebhookAnswer } from "@re-cinq/lore-shared/onboard/enrol-run-record.js";
import { z } from "zod";
import {
  loreApiTarget,
  postOnboardingWebhook,
  type LoreApiAnswer,
  type LoreApiTarget,
} from "../../outbound/lore-api-client.js";

const ONE_MINUTE_MS = 60_000;
const NOT_FOUND = 404;

export interface OnboardingWebhookDeps {
  target: LoreApiTarget | null;
  post(
    target: LoreApiTarget,
    repo: string,
    githubRepo?: string,
  ): Promise<LoreApiAnswer>;
}

const ANSWER = z.object({
  ok: z.boolean(),
  reason: z.string().optional(),
  detail: z.string().optional(),
});

/** `repo` is the name the repository's row holds, whose own secret signs the hook; `githubRepo` the name GitHub gives it now, on which lore-api writes the hook. */
export async function askOnboardingWebhook(
  repo: string,
  deps: OnboardingWebhookDeps = productionDeps(),
  githubRepo?: string,
): Promise<WebhookAnswer> {
  if (!deps.target) {
    return failedWith(
      "LORE_API_URL is not set, so lore-api could not be asked",
    );
  }
  const answer = await deps.post(deps.target, repo, githubRepo);

  return answer.status === 200 ? read(answer.body) : refused(answer.status);
}

function productionDeps(): OnboardingWebhookDeps {
  const target = loreApiTarget();

  return {
    target: target && { ...target, timeoutMs: ONE_MINUTE_MS },
    post: postOnboardingWebhook,
  };
}

/** A 404 is a pod without the route; any other status is a refusal a person reads. */
function refused(status: number): WebhookAnswer {
  const answer = failedWith(`lore-api answered ${status}`);

  return status === NOT_FOUND ? { ...answer, routeMissing: true } : answer;
}

function failedWith(reason: string): WebhookAnswer {
  return { ok: false, reason };
}

function read(body: string): WebhookAnswer {
  const parsed = ANSWER.safeParse(parsedJson(body));

  if (!parsed.success) {
    return failedWith("lore-api's answer could not be read");
  }
  const { ok, reason, detail } = parsed.data;

  return ok
    ? { ok: true }
    : failedWith([reason, detail].filter(Boolean).join(": "));
}

function parsedJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
