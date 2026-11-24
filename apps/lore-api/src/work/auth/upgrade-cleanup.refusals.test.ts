import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { runUpgradeCleanup } from "./upgrade-cleanup.js";

type KubeAnswer = () => Promise<Response>;

function kubeFetch(answers: {
  scale: KubeAnswer;
  pods: KubeAnswer;
}): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "PATCH") {
      return answers.scale();
    }

    if (new URL(url).pathname.endsWith("/pods")) {
      return answers.pods();
    }

    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
}

function json(status: number, body: unknown): KubeAnswer {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
}

const scaled = json(200, { kind: "Scale", spec: { replicas: 0 } });

async function outcome(fetchImpl: typeof fetch) {
  const { pool, writes } = recordingPool();
  let rejected = false;

  try {
    await runUpgradeCleanup({
      pool,
      kubernetesApiUrl: "http://kube.invalid",
      kubernetesToken: "kube-sa-token",
      namespace: "lore-api",
      deploymentName: "lore-api",
      waitTimeoutMs: 50,
      pollIntervalMs: 5,
      fetch: fetchImpl,
    });
  } catch {
    rejected = true;
  }

  return { rejected, dbWrites: writes.length };
}

describe("runUpgradeCleanup refuses to revoke when Kubernetes does not confirm zero pods", () => {
  it("fails and writes nothing when Kubernetes refuses the scale-to-zero patch", async () => {
    const result = await outcome(
      kubeFetch({
        scale: json(403, { kind: "Status", status: "Failure", code: 403 }),
        pods: json(200, { kind: "PodList", items: [] }),
      }),
    );

    expect(result).toEqual({ rejected: true, dbWrites: 0 });
  });

  it("fails and writes nothing when the Kubernetes API cannot be reached", async () => {
    const result = await outcome(
      kubeFetch({
        scale: () => Promise.reject(new TypeError("fetch failed")),
        pods: () => Promise.reject(new TypeError("fetch failed")),
      }),
    );

    expect(result).toEqual({ rejected: true, dbWrites: 0 });
  });

  it("fails and writes nothing when the pod list answer is not a JSON document", async () => {
    const result = await outcome(
      kubeFetch({
        scale: scaled,
        pods: () =>
          Promise.resolve(
            new Response("<html>gateway</html>", { status: 200 }),
          ),
      }),
    );

    expect(result).toEqual({ rejected: true, dbWrites: 0 });
  });

  it("fails and writes nothing when the pod list answer carries no items list", async () => {
    const result = await outcome(
      kubeFetch({
        scale: scaled,
        pods: json(200, { kind: "Status", status: "Success" }),
      }),
    );

    expect(result).toEqual({ rejected: true, dbWrites: 0 });
  });
});

function recordingPool(): { pool: Pool; writes: string[] } {
  const writes: string[] = [];
  const pool = {
    query: (sql: string) => {
      if (!/^\s*SELECT/i.test(sql)) {
        writes.push(sql);
      }

      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  } as unknown as Pool;

  return { pool, writes };
}
