import type { EnsureLoreWebhookResult } from "../webhook/webhook-ensure.js";
import type { CiAuthMode } from "../ci-auth-mode.js";

export type ReconcileAnswer = {
  webhook: "moved" | "pending" | "failed";
  ci_auth: "kept" | "set" | "failed";
  errors: string[];
};

export type ReconcileDeps = {
  readRow: () => Promise<{
    webhook_moved: boolean;
    ci_auth_mode: string | null;
    last_error?: string | null;
  } | null>;
  ensureWebhook: () => Promise<EnsureLoreWebhookResult>;
  setVariable: (name: string, value: string) => Promise<void>;
  mode: () => CiAuthMode;
  recordMode: (mode: CiAuthMode) => Promise<void>;
  recordError: (error: string | null) => Promise<void>;
};

type Step<T> = { state: T; errors: string[] };

/** Moves one repository: the webhook step and the LORE_CI_AUTH step are independent, and each is skipped once its row says it is done (FR-243, FR-251, FR-449). Null when the repository has no row. */
export async function reconcileRepo(
  deps: ReconcileDeps,
): Promise<ReconcileAnswer | null> {
  const row = await deps.readRow();

  if (!row) {
    return null;
  }
  const webhook = row.webhook_moved
    ? WEBHOOK_MOVED
    : await ensureWebhookStep(deps);
  const ci = await ciAuthStep(deps, row.ci_auth_mode);
  const errors = [...webhook.errors, ...ci.errors];

  await recordLastError(deps, row.last_error ?? null, errors);

  return { webhook: webhook.state, ci_auth: ci.state, errors };
}

/** FR-368: the error of the last failed step stays on the row until a later pass replaces or clears it; a clean row is never written. */
async function recordLastError(
  deps: ReconcileDeps,
  recorded: string | null,
  errors: string[],
): Promise<void> {
  const next = errors.length > 0 ? errors.join("; ") : null;

  if (next === null && ownedByStations(recorded)) {
    return;
  }

  if (next !== recorded) {
    await deps.recordError(next);
  }
}

const STATIONS_STEPS = ["workflow: ", "token: ", "secret: "];

/** The workflow, token and secret-deletion steps run in the stations sweep, not here, so a clean pass here proves nothing about their errors. */
function ownedByStations(recorded: string | null): boolean {
  return (
    recorded !== null &&
    STATIONS_STEPS.some((prefix) => recorded.startsWith(prefix))
  );
}

const WEBHOOK_MOVED: Step<ReconcileAnswer["webhook"]> = {
  state: "moved",
  errors: [],
};

async function ensureWebhookStep(
  deps: ReconcileDeps,
): Promise<Step<ReconcileAnswer["webhook"]>> {
  const result = await deps.ensureWebhook();

  if (result.ok) {
    return { state: "pending", errors: [] };
  }
  const detail = result.detail ? ` (${result.detail})` : "";

  return { state: "failed", errors: [`webhook: ${result.reason}${detail}`] };
}

async function ciAuthStep(
  deps: ReconcileDeps,
  recorded: string | null,
): Promise<Step<ReconcileAnswer["ci_auth"]>> {
  if (recorded !== null) {
    return { state: "kept", errors: [] };
  }

  try {
    const mode = deps.mode();

    await deps.setVariable("LORE_CI_AUTH", mode);
    await deps.recordMode(mode);

    return { state: "set", errors: [] };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    return { state: "failed", errors: [`LORE_CI_AUTH: ${message}`] };
  }
}
