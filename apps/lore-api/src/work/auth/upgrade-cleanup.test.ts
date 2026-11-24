import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { runUpgradeCleanup } from "./upgrade-cleanup.js";

function recordingFetch(calls: string[]): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push(describeCall(url, init));

    return new Response(JSON.stringify({ items: [] }), { status: 200 });
  }) as unknown as typeof fetch;
}

function describeCall(url: string, init: RequestInit = {}): string {
  const headers = new Headers(init.headers);

  return [
    init.method ?? "GET",
    new URL(url).pathname,
    headers.get("content-type") ?? "",
    String(init.body ?? ""),
  ].join(" ");
}

describe("runUpgradeCleanup", () => {
  it("scales the lore-api deployment to zero with a merge patch before polling pods", async () => {
    const calls: string[] = [];
    const queries: string[] = [];
    const pool = {
      query: (sql: string) => {
        queries.push(sql);

        return Promise.resolve({ rows: [], rowCount: 0 });
      },
    } as unknown as Pool;

    await runUpgradeCleanup({
      pool,
      kubernetesApiUrl: "http://kube",
      kubernetesToken: "t",
      namespace: "ns",
      deploymentName: "lore-api",
      waitTimeoutMs: 100,
      pollIntervalMs: 5,
      fetch: recordingFetch(calls),
    });

    expect({ calls, writes: queries.length }).toEqual({
      calls: [
        'PATCH /apis/apps/v1/namespaces/ns/deployments/lore-api/scale application/merge-patch+json {"spec":{"replicas":0}}',
        "GET /api/v1/namespaces/ns/pods  ",
      ],
      writes: 1,
    });
  });
});
