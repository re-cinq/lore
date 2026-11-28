// The check after an onboarding pull request merges: the webhook is set, GitHub's ping reaches Lore, and the first ingest was started.
import {
  roundTripCheck,
  webhookCheck,
  type IngestStart,
  type PingDelivery,
  type StoredValidation,
  type ValidationCheck,
  type WebhookEnsured,
} from "@re-cinq/lore-shared";

export interface OnboardingValidationDeps {
  host: string;
  now(): Date;
  /** Creates or repairs the repository's hook and asks GitHub to ping it. */
  ensureWebhook(): Promise<WebhookEnsured>;
  /** The delivery of a ping sent to the hook at or after `since`, or null when none appeared in time. */
  pingDelivery(hookId: number, since: Date): Promise<PingDelivery | null>;
}

const NOT_TRIED: ValidationCheck = {
  status: "failed",
  detail: "Not tried: the webhook is not in place",
};

export async function validateOnboarding(
  deps: OnboardingValidationDeps,
  ingest: IngestStart,
): Promise<StoredValidation> {
  const at = deps.now();
  const ensured = await deps.ensureWebhook();
  const roundTrip = ensured.ok
    ? roundTripCheck(await deps.pingDelivery(ensured.hookId, at), deps.host)
    : NOT_TRIED;

  return {
    at: at.toISOString(),
    webhook: webhookCheck(ensured),
    roundTrip,
    ingest,
  };
}
