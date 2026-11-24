import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { runRollbackCleanup } from "./rollback-cleanup.js";
import { runUpgradeCleanup } from "./upgrade-cleanup.js";

describe("runRollbackCleanup refusals (FR-063, FR-336)", () => {
  it("fails and touches no database row when scaling lore-api to zero is refused", async () => {
    const { pool, queries } = recordingPool();
    const failure = await rollback(pool, {
      scale: () => new Response("forbidden", { status: 403 }),
      pods: noPods,
    });

    expect({ failed: failure !== "", queries }).toEqual({
      failed: true,
      queries: [],
    });
  });

  it("fails and touches no database row when the pod list answers with something that is not JSON", async () => {
    const { pool, queries } = recordingPool();
    const failure = await rollback(pool, {
      scale: okScale,
      pods: () => new Response("<html>gateway</html>", { status: 200 }),
    });

    expect({ failed: failure !== "", queries }).toEqual({
      failed: true,
      queries: [],
    });
  });

  it("fails and touches no database row when the pod list answers 200 without an items list", async () => {
    const { pool, queries } = recordingPool();
    const failure = await rollback(pool, {
      scale: okScale,
      pods: () =>
        new Response(JSON.stringify({ kind: "Status", status: "Failure" }), {
          status: 200,
        }),
    });

    expect({ failed: failure !== "", queries }).toEqual({
      failed: true,
      queries: [],
    });
  });

  it("rolls back and never commits when a cleanup statement fails part way", async () => {
    const { pool, queries } = recordingPool(
      /DELETE FROM pipeline\.user_session_tokens/,
    );
    const failure = await rollback(pool, { scale: okScale, pods: noPods });

    expect({
      failed: failure !== "",
      committed: queries.includes("COMMIT"),
      rolledBack: queries.at(-1),
    }).toEqual({ failed: true, committed: false, rolledBack: "ROLLBACK" });
  });

  it("fails and touches no database row when the pod list request errors before any answer", async () => {
    const { pool, queries } = recordingPool();
    const failure = await rollback(pool, {
      scale: okScale,
      pods: () => {
        throw new TypeError("fetch failed: ECONNRESET");
      },
    });

    expect({ failure, queries }).toEqual({
      failure: "fetch failed: ECONNRESET",
      queries: [],
    });
  });
});

describe("runUpgradeCleanup refusals sharing the pod check", () => {
  it("fails and revokes nothing when the pod list answers 200 without an items list", async () => {
    const { pool, queries } = recordingPool();
    const failure = await runUpgradeCleanup({
      pool,
      kubernetesApiUrl: "http://kube",
      kubernetesToken: "t",
      namespace: "lore-api",
      deploymentName: "lore-api",
      waitTimeoutMs: 30,
      pollIntervalMs: 5,
      fetch: kubeFetch({
        scale: okScale,
        pods: () =>
          new Response(JSON.stringify({ kind: "Status" }), { status: 200 }),
      }),
    }).then(
      () => "",
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );

    expect({ failure, queries }).toEqual({
      failure: "listing lore-api pods returned no items list",
      queries: [
        "SELECT version FROM lore.schema_migrations WHERE version = $1",
      ],
    });
  });
});

describe("cleanup CLI defaults", () => {
  it("targets the lore-api deployment in the lore-api namespace unless overridden", async () => {
    vi.resetModules();
    vi.stubEnv("LORE_DB_HOST", "localhost");
    vi.stubEnv("LORE_DB_PORT", "5432");
    vi.stubEnv("LORE_DB_NAME", "lore");
    vi.stubEnv("LORE_DB_USER", "lore");
    vi.stubEnv("LORE_NAMESPACE", "");
    vi.stubEnv("LORE_DEPLOYMENT_NAME", "");
    delete process.env.LORE_NAMESPACE;
    delete process.env.LORE_DEPLOYMENT_NAME;
    vi.doMock("node:fs", () => ({ readFileSync: () => "kube-token\n" }));
    vi.doMock("pg", () => ({
      default: {
        Pool: class {
          end() {
            return Promise.resolve();
          }
        },
      },
    }));

    try {
      const { runCleanupCli } = await import("./cleanup-cli.js");
      let defaults:
        | { namespace: string; deploymentName: string; kubernetesToken: string }
        | undefined;

      await runCleanupCli((input) => {
        defaults = {
          namespace: input.namespace,
          deploymentName: input.deploymentName,
          kubernetesToken: input.kubernetesToken,
        };

        return Promise.resolve();
      });

      expect(defaults).toEqual({
        namespace: "lore-api",
        deploymentName: "lore-api",
        kubernetesToken: "kube-token",
      });

      process.env.LORE_NAMESPACE = "custom-ns";
      process.env.LORE_DEPLOYMENT_NAME = "custom-api";
      let overridden: { namespace: string; deploymentName: string } | undefined;

      await runCleanupCli((input) => {
        overridden = {
          namespace: input.namespace,
          deploymentName: input.deploymentName,
        };

        return Promise.resolve();
      });

      expect(overridden).toEqual({
        namespace: "custom-ns",
        deploymentName: "custom-api",
      });
    } finally {
      vi.doUnmock("node:fs");
      vi.doUnmock("pg");
      vi.unstubAllEnvs();
    }
  });
});

interface KubeAnswers {
  scale: () => Response;
  pods: () => Response;
}

const okScale = (): Response => new Response("{}", { status: 200 });

const noPods = (): Response =>
  new Response(JSON.stringify({ items: [] }), { status: 200 });

async function rollback(pool: Pool, answers: KubeAnswers): Promise<string> {
  try {
    await runRollbackCleanup({
      pool,
      kubernetesApiUrl: "http://kube",
      kubernetesToken: "t",
      namespace: "lore-api",
      deploymentName: "lore-api",
      waitTimeoutMs: 30,
      pollIntervalMs: 5,
      fetch: kubeFetch(answers),
    });

    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function kubeFetch(answers: KubeAnswers): typeof fetch {
  return (async (_url: string, init?: RequestInit) =>
    init?.method === "PATCH"
      ? answers.scale()
      : answers.pods()) as unknown as typeof fetch;
}

function recordingPool(failOn?: RegExp): { pool: Pool; queries: string[] } {
  const queries: string[] = [];
  const client = {
    query: (sql: string) => {
      queries.push(sql.trim());

      if (failOn?.test(sql)) {
        return Promise.reject(new Error("connection lost"));
      }

      return Promise.resolve({ rows: [], rowCount: 0 });
    },
    release: () => undefined,
  };
  const pool = {
    connect: () => {
      queries.push("CONNECT");

      return Promise.resolve(client);
    },
    query: client.query,
  } as unknown as Pool;

  return { pool, queries };
}
