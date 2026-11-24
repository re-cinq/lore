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
  fetch?: typeof fetch;
}

// Every failure before the wait ends leaves all database rows untouched.
export async function runUpgradeCleanup(
  input: UpgradeCleanupInput,
): Promise<void> {
  const doFetch = input.fetch ?? kubeFetch;

  await scaleToZero(doFetch, input);
  await waitForZeroPods(doFetch, input);
  await input.pool.query(
    `UPDATE pipeline.api_tokens SET revoked_at = now()
     WHERE revoked_at IS NULL AND github_id IS NULL
       AND kind IN ('user', 'service')`,
  );
}

async function scaleToZero(
  doFetch: typeof fetch,
  input: UpgradeCleanupInput,
): Promise<void> {
  const path = `/apis/apps/v1/namespaces/${encodeURIComponent(input.namespace)}/deployments/${encodeURIComponent(input.deploymentName)}/scale`;
  const res = await doFetch(`${input.kubernetesApiUrl}${path}`, {
    method: "PATCH",
    headers: kubeHeaders(input, {
      "content-type": "application/merge-patch+json",
    }),
    body: JSON.stringify({ spec: { replicas: 0 } }),
  });

  enforceTrue(
    res.ok,
    Error,
    `scaling ${input.deploymentName} to zero failed with ${res.status}`,
  );
}

async function waitForZeroPods(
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

  return (body.items as unknown[]).length;
}

function kubeHeaders(
  input: UpgradeCleanupInput,
  extra: Record<string, string> = {},
): Record<string, string> {
  return { authorization: `Bearer ${input.kubernetesToken}`, ...extra };
}
