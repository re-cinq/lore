// Pure: what the check after an onboarding pull request merges says about the repository's webhook, GitHub's round trip to Lore, and its first ingest.

export type CheckStatus = "passed" | "failed" | "waiting";

export interface ValidationCheck {
  status: CheckStatus;
  detail: string;
}

export interface IngestStart {
  started: string[];
  gaps: { step: string; error: string }[];
}

/** What the validation stores: the ingestion check is judged when read, from the repository's last ingest. */
export interface StoredValidation {
  at: string;
  webhook: ValidationCheck;
  roundTrip: ValidationCheck;
  ingest: IngestStart;
}

export interface OnboardingValidation {
  at: string;
  webhook: ValidationCheck;
  roundTrip: ValidationCheck;
  ingestion: ValidationCheck;
}

export type WebhookEnsured =
  | { ok: true; hookId: number; created: boolean }
  | { ok: false; reason: string; detail?: string };

export interface PingDelivery {
  statusCode: number;
  status: string;
}

const FIRST_INGEST_DEADLINE_HOURS = 2;
const MS_PER_HOUR = 3_600_000;
const HTTP_OK_FIRST = 200;
const HTTP_OK_LAST = 299;

export function webhookCheck(ensured: WebhookEnsured): ValidationCheck {
  if (!ensured.ok) {
    return failed(
      `The webhook could not be set: ${ensured.reason}${ensured.detail ? ` (${ensured.detail})` : ""}`,
    );
  }

  return passed(
    `Lore's webhook ${ensured.created ? "was created" : "is in place"} (hook ${ensured.hookId})`,
  );
}

export function roundTripCheck(
  delivery: PingDelivery | null,
  host: string,
): ValidationCheck {
  if (!delivery) {
    return failed(
      `GitHub cannot reach ${host}: no delivery of the ping appeared within a minute`,
    );
  }

  if (
    delivery.statusCode < HTTP_OK_FIRST ||
    delivery.statusCode > HTTP_OK_LAST
  ) {
    return failed(`GitHub cannot reach ${host}: ${delivery.status}`);
  }

  return passed(
    `GitHub delivered the ping to ${host} (HTTP ${delivery.statusCode})`,
  );
}

export function validationOf(
  stored: StoredValidation,
  lastIngestedAt: Date | null,
  now: Date,
): OnboardingValidation {
  return {
    at: stored.at,
    webhook: stored.webhook,
    roundTrip: stored.roundTrip,
    ingestion: ingestionCheck(stored, lastIngestedAt, now),
  };
}

// Counts only an ingest that stored a record after the validation began: lore-api stamps `last_ingested_at` only when a posted file landed.
function ingestionCheck(
  { at, ingest }: StoredValidation,
  lastIngestedAt: Date | null,
  now: Date,
): ValidationCheck {
  const since = new Date(at);

  if (lastIngestedAt && lastIngestedAt >= since) {
    return passed(
      `The first ingest stored records at ${lastIngestedAt.toISOString()}`,
    );
  }

  return unstoredCheck(ingest, since, now);
}

function unstoredCheck(
  ingest: IngestStart,
  since: Date,
  now: Date,
): ValidationCheck {
  if (ingest.started.length === 0) {
    return failed(`The first ingest was not started: ${gapsText(ingest)}`);
  }

  if (isOverdue(since, now)) {
    return failed(
      `No ingest stored a record within ${FIRST_INGEST_DEADLINE_HOURS} hours of onboarding: look at the runs of ${ingest.started.join(", ")} on the default branch`,
    );
  }

  return {
    status: "waiting",
    detail: `Waiting for ${ingest.started.join(", ")} to store their first records`,
  };
}

function isOverdue(since: Date, now: Date): boolean {
  return (
    now.getTime() - since.getTime() > FIRST_INGEST_DEADLINE_HOURS * MS_PER_HOUR
  );
}

function gapsText({ gaps }: IngestStart): string {
  const lines = gaps.map((gap) => `${gap.step}: ${gap.error}`);

  return lines.join("; ");
}

function passed(detail: string): ValidationCheck {
  return { status: "passed", detail };
}

function failed(detail: string): ValidationCheck {
  return { status: "failed", detail };
}
