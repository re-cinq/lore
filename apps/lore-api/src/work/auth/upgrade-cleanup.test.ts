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

    expect({
      calls,
      writes: queries.filter((sql) => !/^\s*SELECT/i.test(sql)).length,
    }).toEqual({
      calls: [
        'PATCH /apis/apps/v1/namespaces/ns/deployments/lore-api/scale application/merge-patch+json {"spec":{"replicas":0}}',
        "GET /api/v1/namespaces/ns/pods  ",
      ],
      writes: 1,
    });
  });
});

describe("runUpgradeCleanup on a later upgrade", () => {
  it("makes no Kubernetes call and revokes nothing when lore.schema_migrations already holds step3/upgrade-cleanup", async () => {
    const calls: string[] = [];
    const ledger = ledgerPool(["0130_tokens.sql", "step3/upgrade-cleanup"]);

    await runUpgradeCleanup(cleanupInput(ledger.pool, recordingFetch(calls)));

    expect({ calls, writes: ledger.writes() }).toEqual({
      calls: [],
      writes: [],
    });
  });

  it("records step3/upgrade-cleanup with the revoke so a second upgrade scales nothing", async () => {
    const firstCalls: string[] = [];
    const secondCalls: string[] = [];
    const ledger = ledgerPool(["0130_tokens.sql"]);

    await runUpgradeCleanup(
      cleanupInput(ledger.pool, recordingFetch(firstCalls)),
    );
    await runUpgradeCleanup(
      cleanupInput(ledger.pool, recordingFetch(secondCalls)),
    );

    expect({
      firstCalls: firstCalls.length,
      secondCalls,
      revokes: ledger.revokes(),
      versions: ledger.versions,
    }).toEqual({
      firstCalls: 2,
      secondCalls: [],
      revokes: 1,
      versions: ["0130_tokens.sql", "step3/upgrade-cleanup"],
    });
  });

  it("records no step3/upgrade-cleanup when the pod wait times out so the next upgrade cleans up again", async () => {
    const ledger = ledgerPool([]);
    const stillRunning = (async () =>
      new Response(JSON.stringify({ items: [{}] }), {
        status: 200,
      })) as unknown as typeof fetch;
    const secondCalls: string[] = [];

    await expect(
      runUpgradeCleanup(cleanupInput(ledger.pool, stillRunning)),
    ).rejects.toThrow(/timeout/);
    await runUpgradeCleanup(
      cleanupInput(ledger.pool, recordingFetch(secondCalls)),
    );

    expect({
      secondCalls: secondCalls.length,
      revokes: ledger.revokes(),
      versions: ledger.versions,
    }).toEqual({
      secondCalls: 2,
      revokes: 1,
      versions: ["step3/upgrade-cleanup"],
    });
  });
});

function cleanupInput(pool: Pool, fetchImpl: typeof fetch) {
  return {
    pool,
    kubernetesApiUrl: "http://kube",
    kubernetesToken: "t",
    namespace: "ns",
    deploymentName: "lore-api",
    waitTimeoutMs: 20,
    pollIntervalMs: 5,
    fetch: fetchImpl,
  };
}

function ledgerPool(initialVersions: string[]) {
  const versions = [...initialVersions];
  const statements: string[] = [];
  const failure = { message: "" };
  const pool = {
    query: (sql: string, params: unknown[] = []) => {
      statements.push(sql);
      const version = String(params[0]);

      if (/^\s*SELECT/i.test(sql)) {
        const rows = versions.includes(version) ? [{ version }] : [];

        return Promise.resolve({ rows, rowCount: rows.length });
      }

      if (failure.message) {
        return Promise.reject(new Error(failure.message));
      }

      if (sql.includes("INSERT INTO lore.schema_migrations")) {
        versions.push(version);
      }

      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  } as unknown as Pool;

  const writes = () => statements.filter((sql) => !/^\s*SELECT/i.test(sql));

  return {
    pool,
    versions,
    writes,
    failWritesWith: (message: string) => {
      failure.message = message;
    },
    revokes: () =>
      statements.filter((sql) => sql.includes("UPDATE pipeline.api_tokens"))
        .length,
  };
}

describe("runUpgradeCleanup when the revoke fails", () => {
  it("leaves no step3/upgrade-cleanup after a revoke failed and records it with the revoke in one statement on the next upgrade", async () => {
    const ledger = ledgerPool([]);

    ledger.failWritesWith("revoke failed");
    await expect(
      runUpgradeCleanup(cleanupInput(ledger.pool, recordingFetch([]))),
    ).rejects.toThrow(new Error("revoke failed"));
    const versionsAfterFailure = [...ledger.versions];

    ledger.failWritesWith("");
    await runUpgradeCleanup(cleanupInput(ledger.pool, recordingFetch([])));

    expect({
      versionsAfterFailure,
      versions: ledger.versions,
      revokeAndMarkerStatements: ledger
        .writes()
        .slice(1)
        .map(
          (sql) =>
            sql.includes("UPDATE pipeline.api_tokens") &&
            sql.includes("INSERT INTO lore.schema_migrations"),
        ),
    }).toEqual({
      versionsAfterFailure: [],
      versions: ["step3/upgrade-cleanup"],
      revokeAndMarkerStatements: [true],
    });
  });
});
