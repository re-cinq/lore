import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import type { Pool } from "pg";

// Captured at load so a later stub of globalThis.fetch cannot intercept Kubernetes calls.
const kubeFetch: typeof fetch = globalThis.fetch.bind(globalThis);

export interface UpgradeCleanupInput {
  pool: Pool;
  kubernetesApiUrl: string;
  kubernetesToken: string;
  namespace: string;
  deploymentName: string;
  waitTimeoutMs: number;
  pollIntervalMs: number;
  /** How long a first install waits for the migrations to make the tables; the wait for pods when left out. */
  schemaWaitMs?: number;
  fetch?: typeof fetch;
  /** One line for the job's log; nothing is said when left out. */
  log?: (line: string) => void;
}

const CLEANUP_DONE_VERSION = "step3/upgrade-cleanup";

// Every failure before the wait ends leaves all database rows untouched.
export async function runUpgradeCleanup(
  input: UpgradeCleanupInput,
): Promise<void> {
  const doFetch = input.fetch ?? kubeFetch;

  if (await cleanupDone(doFetch, input)) {
    return;
  }
  const deployment = await scaleToZero(doFetch, input);

  await waitForZeroPods(doFetch, input);

  if (deployment === "scaled") {
    await revokeAndRecord(input.pool);

    return;
  }
  input.log?.(
    `no Deployment ${input.deploymentName} in ${input.namespace}: a first install, there is nothing to stop`,
  );
  await recordFirstInstall(input);
}

/** True when the cleanup is recorded. Tables that are not there are a first install's only: with a Deployment in place the database's refusal stands, before anything is stopped. */
async function cleanupDone(
  doFetch: typeof fetch,
  input: UpgradeCleanupInput,
): Promise<boolean> {
  const ledger = await ledgerState(input.pool);

  if (typeof ledger === "string") {
    return ledger === "done";
  }

  if (await deploymentExists(doFetch, input)) {
    throw ledger.refusal;
  }

  return false;
}

// One statement, so a revoke that fails records no marker and the next upgrade cleans up again.
async function revokeAndRecord(pool: Pool): Promise<void> {
  await pool.query(
    `WITH revoked AS (
       UPDATE pipeline.api_tokens SET revoked_at = now()
       WHERE revoked_at IS NULL AND github_id IS NULL
         AND kind IN ('user', 'service')
     )
     INSERT INTO lore.schema_migrations (version) VALUES ($1)`,
    [CLEANUP_DONE_VERSION],
  );
}

/** A first install has no session to end, but it records the cleanup all the same: the next sync then finds the Deployment this release made and must not stop it. Under Argo CD the migrations run beside this job, so the tables may not be there yet: it waits for them, and when they do not come it leaves the record to the next run. */
async function recordFirstInstall(input: UpgradeCleanupInput): Promise<void> {
  const deadline = Date.now() + (input.schemaWaitMs ?? input.waitTimeoutMs);

  while (!(await recorded(input.pool))) {
    if (Date.now() >= deadline) {
      input.log?.(
        "the database tables were not there in time: the cleanup runs at the next upgrade or sync",
      );

      return;
    }
    await new Promise((resolve) => setTimeout(resolve, input.pollIntervalMs));
  }
}

/** True once the record is written; false while the migrations have not made the tables; any other refusal of the database is thrown. */
async function recorded(pool: Pool): Promise<boolean> {
  try {
    await revokeAndRecord(pool);

    return true;
  } catch (err) {
    if (beforeMigrations(err)) {
      return false;
    }
    throw err;
  }
}

/** Postgres says a schema, a table or a column is not there: what a database looks like before or while its migrations run. */
const BEFORE_MIGRATIONS = new Set(["3F000", "42P01", "42703"]);

function beforeMigrations(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;

  return typeof code === "string" && BEFORE_MIGRATIONS.has(code);
}

/** Whether the cleanup is recorded: `done`, `open`, or the database's refusal when its tables are not there, which only a first install may have. */
async function ledgerState(
  pool: Pool,
): Promise<"done" | "open" | { refusal: unknown }> {
  try {
    const { rows } = await pool.query(
      "SELECT version FROM lore.schema_migrations WHERE version = $1",
      [CLEANUP_DONE_VERSION],
    );

    return rows.length > 0 ? "done" : "open";
  } catch (err) {
    if (beforeMigrations(err)) {
      return { refusal: err };
    }
    throw err;
  }
}

/** Reads the Deployment and changes nothing: false only on a 404. An answer that is neither is a failure. */
async function deploymentExists(
  doFetch: typeof fetch,
  input: UpgradeCleanupInput,
): Promise<boolean> {
  const res = await doFetch(
    `${input.kubernetesApiUrl}${deploymentPath(input)}`,
    { headers: kubeHeaders(input) },
  );

  enforceTrue(
    res.ok || res.status === 404,
    Error,
    `reading ${input.deploymentName} failed with ${res.status}`,
  );

  return res.ok;
}

/** Stops the Deployment, or answers `absent` when there is none (404): nothing to stop. Any other refusal is a failure. */
export async function scaleToZero(
  doFetch: typeof fetch,
  input: UpgradeCleanupInput,
): Promise<"scaled" | "absent"> {
  const res = await patchReplicasToZero(doFetch, input);

  if (res.status === 404) {
    return "absent";
  }

  enforceTrue(
    res.ok,
    Error,
    `scaling ${input.deploymentName} to zero failed with ${res.status}`,
  );

  return "scaled";
}

function patchReplicasToZero(
  doFetch: typeof fetch,
  input: UpgradeCleanupInput,
): Promise<Response> {
  return doFetch(`${input.kubernetesApiUrl}${deploymentPath(input)}/scale`, {
    method: "PATCH",
    headers: kubeHeaders(input, {
      "content-type": "application/merge-patch+json",
    }),
    body: JSON.stringify({ spec: { replicas: 0 } }),
  });
}

function deploymentPath(input: UpgradeCleanupInput): string {
  return `/apis/apps/v1/namespaces/${encodeURIComponent(input.namespace)}/deployments/${encodeURIComponent(input.deploymentName)}`;
}

export async function waitForZeroPods(
  doFetch: typeof fetch,
  input: UpgradeCleanupInput,
): Promise<void> {
  const deadline = Date.now() + input.waitTimeoutMs;

  for (;;) {
    const running = await countPods(doFetch, input);

    if (running === 0) {
      return;
    }

    enforceTrue(
      Date.now() < deadline,
      Error,
      `timeout: ${running} lore-api pod(s) still running; no session or token was changed`,
    );
    await new Promise((resolve) => setTimeout(resolve, input.pollIntervalMs));
  }
}

async function countPods(
  doFetch: typeof fetch,
  input: UpgradeCleanupInput,
): Promise<number> {
  const url = `${input.kubernetesApiUrl}/api/v1/namespaces/${encodeURIComponent(input.namespace)}/pods?labelSelector=${encodeURIComponent("app=lore-api")}`;
  const res = await doFetch(url, { headers: kubeHeaders(input) });

  enforceTrue(res.ok, Error, `listing lore-api pods failed with ${res.status}`);
  const body = (await res.json()) as { items?: unknown };

  enforceTrue(
    Array.isArray(body.items),
    Error,
    "listing lore-api pods returned no items list",
  );

  return body.items.length;
}

function kubeHeaders(
  input: UpgradeCleanupInput,
  extra: Record<string, string> = {},
): Record<string, string> {
  return { authorization: `Bearer ${input.kubernetesToken}`, ...extra };
}
