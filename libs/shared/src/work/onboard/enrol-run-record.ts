// What the enrolment of an onboarding run leaves behind for a person to check afterwards (#4341): two audit rows naming who started the run, and, for a first onboarding, the reason no pull request is opened when the repository's CI could not reach Lore.

import { errorMessage } from "../../lib/error-classify.js";
import type { AuditLogEntry } from "../../outbound/project/audit/audit-port.js";
import type { CallbackSteps, StepResult } from "./onboard-ingest-callback.js";

/** The run an enrolment belongs to, as the starter check answered it. */
export interface EnrolRun {
  runId: string;
  /** `person:<GitHub id>`, `event:<GitHub id>` or `schedule`. */
  startedBy: string;
  githubRepoId: number;
}

export interface EnrolledRun {
  repo: string;
  taskId: string;
  first: boolean;
  run: EnrolRun;
}

/** Whether lore-api set the repository's webhook, with its reason when it did not. */
export interface WebhookAnswer {
  ok: boolean;
  reason?: string;
  /** lore-api answered 404: the pod asked is of a build without the route, which happens while an upgrade or a rollback is in progress. */
  routeMissing?: true;
}

export type EnrolSteps = CallbackSteps & { webhook: StepResult };

export const WEBHOOK_NOT_TRIED: StepResult = { tried: false, succeeded: false };

/** Written after the starter check and before the first write to GitHub. */
export function enrolStartedEntry(enrolled: EnrolledRun): AuditLogEntry {
  return entryOf("onboard_enrol_started", enrolled, {});
}

/** Written at the end of every run: what was tried and what GitHub confirmed. */
export function enrolFinishedEntry(
  enrolled: EnrolledRun,
  steps: EnrolSteps,
): AuditLogEntry {
  return entryOf("onboard_enrol_finished", enrolled, {
    ci_auth_mode: steps.ciAuthMode,
    tried: flags(steps, "tried"),
    succeeded: flags(steps, "succeeded"),
  });
}

function entryOf(
  eventType: string,
  { repo, taskId, first, run }: EnrolledRun,
  more: Record<string, unknown>,
): AuditLogEntry {
  return {
    event_type: eventType,
    task_id: taskId,
    repo,
    actor: run.startedBy,
    payload: {
      run_id: run.runId,
      started_by: run.startedBy,
      github_repo_id: run.githubRepoId,
      first_onboarding: first,
      ...more,
    },
  };
}

function flags(
  steps: EnrolSteps,
  field: keyof StepResult,
): Record<string, boolean> {
  return {
    webhook: steps.webhook[field],
    ingest_url_variable: steps.ingestUrl[field],
    ci_auth_variable: steps.ciAuth[field],
    ingest_token_secret: steps.secret[field],
  };
}

/** The webhook's outcome as a step and, when it was not set, the line a person reads under "Needs attention". A request that failed is reported like an answer that said no. */
export async function askedWebhook(ask: () => Promise<WebhookAnswer>): Promise<{
  step: StepResult;
  failure: string | null;
  routeMissing: boolean;
}> {
  const answer = await ask().catch((err: unknown): WebhookAnswer => ({
    ok: false,
    reason: errorMessage(err),
  }));

  return {
    step: { tried: true, succeeded: answer.ok },
    routeMissing: answer.routeMissing === true,
    failure: answer.ok
      ? null
      : `the repository's webhook could not be set: ${answer.reason ?? "lore-api gave no reason"}`,
  };
}

/** Why a first onboarding opens no pull request, or undefined when its CI can reach Lore: `LORE_INGEST_URL` set, `LORE_CI_AUTH` set to the install's mode, and on an install in token mode the secret confirmed. */
export function unreachableCi(
  repo: string,
  steps: CallbackSteps,
): string | undefined {
  const missing = [
    steps.ingestUrl.succeeded
      ? null
      : "the `LORE_INGEST_URL` variable was not set",
    steps.ciAuth.succeeded
      ? null
      : "the `LORE_CI_AUTH` variable was not set to the install's mode",
    secretConfirmed(steps)
      ? null
      : "the `LORE_INGEST_TOKEN` secret was not confirmed",
  ].filter((gap) => gap !== null);

  return missing.length === 0
    ? undefined
    : `no pull request is opened for ${repo}, because its CI could not reach Lore: ${missing.join(", ")}`;
}

/** An install in identity mode has no secret to confirm; a mode lore-api never answered is already reported as the missing `LORE_CI_AUTH`. */
function secretConfirmed(steps: CallbackSteps): boolean {
  return steps.ciAuthMode !== "token" || steps.secret.succeeded;
}
