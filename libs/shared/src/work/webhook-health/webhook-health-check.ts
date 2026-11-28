/** Holds the webhook silence problem found by the last check, for /healthz to read. */

import { webhookHealthProblem } from "../../domain/webhook-health.js";
import type { WebhookActivityPort } from "../../outbound/project/events/webhook-activity-port.js";

let problem: string | null = null;

export function webhookProblem(): string | null {
  return problem;
}

export function resetWebhookHealth(): void {
  problem = null;
}

export interface WebhookHealthDeps {
  activity: Pick<WebhookActivityPort, "lastGithubEventAnywhere">;
  onboardedRepos: () => Promise<number>;
  now: () => Date;
}

export async function checkWebhookHealth(
  deps: WebhookHealthDeps,
): Promise<void> {
  const [lastGithubEventAt, onboardedRepos] = await Promise.all([
    deps.activity.lastGithubEventAnywhere(),
    deps.onboardedRepos(),
  ]);

  problem = webhookHealthProblem({
    onboardedRepos,
    lastGithubEventAt,
    now: deps.now(),
  });
}

const WEBHOOK_HEALTH_RECHECK_MS = 15 * 60 * 1000;

interface WebhookHealthWatch extends WebhookHealthDeps {
  log: (line: string) => void;
}

export async function watchWebhookHealth(
  watch: WebhookHealthWatch,
): Promise<() => void> {
  await checkAndLog(watch);
  const timer = setInterval(
    () => void checkAndLog(watch),
    WEBHOOK_HEALTH_RECHECK_MS,
  );

  timer.unref();

  return () => clearInterval(timer);
}

function checkAndLog({ log, ...deps }: WebhookHealthWatch): Promise<void> {
  return checkWebhookHealth(deps)
    .then(() => webhookProblem())
    .then((found) => (found ? log(`[lore-api] ${found}`) : undefined))
    .catch((error: unknown) =>
      log(`[lore-api] webhook health check failed: ${String(error)}`),
    );
}
