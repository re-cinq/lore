import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { runRollbackCleanup } from "./rollback-cleanup.js";
import {
  runUpgradeCleanup,
  type UpgradeCleanupInput,
} from "./upgrade-cleanup.js";

const MARKER = "step3/upgrade-cleanup";

interface Kube {
  scale: number;
  pods?: unknown[];
}

function kube(answers: Kube, calls: string[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";

    calls.push(`${method} ${new URL(url).pathname}`);

    if (method === "PATCH" || !new URL(url).pathname.endsWith("/pods")) {
      return new Response("{}", { status: answers.scale });
    }

    return new Response(JSON.stringify({ items: answers.pods ?? [] }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
}

interface DatabaseOptions {
  missingFor?: number;
  missingCode?: string;
  failWith?: string;
}

function database(options: DatabaseOptions = {}) {
  const versions: string[] = [];
  const writes: string[] = [];
  const asked = { times: 0 };
  let tablesMissingFor = options.missingFor ?? 0;
  const write = (sql: string, version: string) => {
    if (options.failWith) {
      return Promise.reject(pgError(options.failWith, "refused"));
    }
    writes.push(sql);
    versions.push(version);

    return Promise.resolve({ rows: [], rowCount: 0 });
  };
  const pool = {
    query: (sql: string, params: unknown[] = []) => {
      asked.times += 1;

      if (tablesMissingFor > 0) {
        tablesMissingFor -= 1;

        return Promise.reject(
          pgError(options.missingCode ?? "42P01", "relation does not exist"),
        );
      }
      const version = String(params[0]);

      if (!/^\s*SELECT/i.test(sql)) {
        return write(sql, version);
      }
      const rows = versions.includes(version) ? [{}] : [];

      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as Pool;

  return { pool, versions, writes, asked };
}

function pgError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function input(
  pool: Pool,
  fetchImpl: typeof fetch,
  log: string[] = [],
): UpgradeCleanupInput {
  return {
    pool,
    kubernetesApiUrl: "http://kube",
    kubernetesToken: "t",
    namespace: "lore-api",
    deploymentName: "lore-api",
    waitTimeoutMs: 30,
    schemaWaitMs: 40,
    pollIntervalMs: 5,
    fetch: fetchImpl,
    log: (line) => log.push(line),
  };
}

describe("runUpgradeCleanup on a first install, where no lore-api Deployment exists yet", () => {
  it("succeeds when the scale answers 404, says it is a first install, and records step3/upgrade-cleanup", async () => {
    const db = database();
    const log: string[] = [];

    await runUpgradeCleanup(input(db.pool, kube({ scale: 404 }), log));

    expect({ log, versions: db.versions, writes: db.writes.length }).toEqual({
      log: [
        "no Deployment lore-api in lore-api: a first install, there is nothing to stop",
      ],
      versions: [MARKER],
      writes: 1,
    });
  });

  it("leaves the next sync nothing to do: with the Deployment there it makes no Kubernetes call", async () => {
    const db = database();
    const secondCalls: string[] = [];

    await runUpgradeCleanup(input(db.pool, kube({ scale: 404 })));
    await runUpgradeCleanup(input(db.pool, kube({ scale: 200 }, secondCalls)));

    expect({ secondCalls, writes: db.writes.length }).toEqual({
      secondCalls: [],
      writes: 1,
    });
  });

  it("waits for the migrations when the tables are not there yet, then records step3/upgrade-cleanup", async () => {
    const db = database({ missingFor: 3 });

    await runUpgradeCleanup(input(db.pool, kube({ scale: 404 })));

    expect(db.versions).toEqual([MARKER]);
  });

  it("succeeds without the record when the tables never appear, and says the cleanup runs at the next sync", async () => {
    const db = database({ missingFor: 1_000_000 });
    const log: string[] = [];

    await runUpgradeCleanup(input(db.pool, kube({ scale: 404 }), log));

    expect({ last: log.at(-1), versions: db.versions }).toEqual({
      last: "the database tables were not there in time: the cleanup runs at the next upgrade or sync",
      versions: [],
    });
  });

  it("fails and writes nothing when a lore-api pod is still running although the Deployment is gone", async () => {
    const db = database();

    await expect(
      runUpgradeCleanup(input(db.pool, kube({ scale: 404, pods: [{}] }))),
    ).rejects.toThrow(/timeout/);
    expect(db.writes).toEqual([]);
  });

  it("fails when the database refuses the record for another reason than a missing table", async () => {
    const db = database({ failWith: "42501" });

    await expect(
      runUpgradeCleanup(input(db.pool, kube({ scale: 404 }))),
    ).rejects.toThrow("refused");
  });
});

describe("runUpgradeCleanup when the Deployment exists", () => {
  it.each([403, 500])(
    "fails and writes nothing when the scale answers %s",
    async (status) => {
      const db = database();

      await expect(
        runUpgradeCleanup(input(db.pool, kube({ scale: status }))),
      ).rejects.toThrow(`scaling lore-api to zero failed with ${status}`);
      expect(db.writes).toEqual([]);
    },
  );

  it("fails on missing tables before it stops anything: only the Deployment is read", async () => {
    const db = database({ missingFor: 1_000_000 });
    const calls: string[] = [];

    await expect(
      runUpgradeCleanup(input(db.pool, kube({ scale: 200 }, calls))),
    ).rejects.toThrow("relation does not exist");
    expect(calls).toEqual([
      "GET /apis/apps/v1/namespaces/lore-api/deployments/lore-api",
    ]);
  });

  it("fails and stops nothing when its tables are missing and the Deployment cannot be read", async () => {
    const db = database({ missingFor: 1_000_000 });
    const calls: string[] = [];

    await expect(
      runUpgradeCleanup(input(db.pool, kube({ scale: 500 }, calls))),
    ).rejects.toThrow("reading lore-api failed with 500");
    expect(calls.filter((call) => call.startsWith("PATCH"))).toEqual([]);
  });

  it("scales, waits and records as before, and says nothing about a first install", async () => {
    const db = database();
    const log: string[] = [];
    const calls: string[] = [];

    await runUpgradeCleanup(input(db.pool, kube({ scale: 200 }, calls), log));

    expect({ log, calls: calls.length, versions: db.versions }).toEqual({
      log: [],
      calls: 2,
      versions: [MARKER],
    });
  });
});

describe("runRollbackCleanup when no lore-api Deployment exists", () => {
  it("has nothing to stop on a 404, checks that no pod runs, and clears the state", async () => {
    const statements: string[] = [];
    const log: string[] = [];
    const pool = {
      connect: () =>
        Promise.resolve({
          query: (sql: string) => {
            statements.push(sql.split(" ")[0]);

            return Promise.resolve({ rows: [], rowCount: 0 });
          },
          release: () => undefined,
        }),
    } as unknown as Pool;
    const calls: string[] = [];

    await runRollbackCleanup(input(pool, kube({ scale: 404 }, calls), log));

    expect({ statements, calls: calls.length, log }).toEqual({
      statements: ["BEGIN", "UPDATE", "UPDATE", "DELETE", "COMMIT"],
      calls: 2,
      log: ["no Deployment lore-api in lore-api: there is nothing to stop"],
    });
  });

  it("still fails on a 500 and touches no row", async () => {
    const db = database();

    await expect(
      runRollbackCleanup(input(db.pool, kube({ scale: 500 }))),
    ).rejects.toThrow("scaling lore-api to zero failed with 500");
    expect(db.writes).toEqual([]);
  });
});

describe("runUpgradeCleanup on a first install whose database is not migrated yet", () => {
  it.each(["3F000", "42703"])(
    "waits and then records step3/upgrade-cleanup when the database answers %s",
    async (code) => {
      const db = database({ missingFor: 3, missingCode: code });

      await runUpgradeCleanup(input(db.pool, kube({ scale: 404 })));

      expect(db.versions).toEqual([MARKER]);
    },
  );

  it("fails without a Kubernetes call when the first read of the record is refused with a code that is not a missing table", async () => {
    const db = database({ missingFor: 1, missingCode: "08006" });
    const calls: string[] = [];

    await expect(
      runUpgradeCleanup(input(db.pool, kube({ scale: 404 }, calls))),
    ).rejects.toThrow("relation does not exist");
    expect(calls).toEqual([]);
  });

  it("gives up on the tables after waitTimeoutMs when no schemaWaitMs is set: with a wait of zero it asks the database twice", async () => {
    const db = database({ missingFor: 1_000_000 });
    const log: string[] = [];
    const { schemaWaitMs: _unset, ...withoutSchemaWait } = input(
      db.pool,
      kube({ scale: 404 }),
      log,
    );

    await runUpgradeCleanup({ ...withoutSchemaWait, waitTimeoutMs: 0 });

    expect({ asked: db.asked.times, last: log.at(-1) }).toEqual({
      asked: 2,
      last: "the database tables were not there in time: the cleanup runs at the next upgrade or sync",
    });
  });

  it("keeps waiting for the tables past a short schemaWaitMs-free run only as long as waitTimeoutMs allows", async () => {
    const db = database({ missingFor: 4 });
    const { schemaWaitMs: _unset, ...withoutSchemaWait } = input(
      db.pool,
      kube({ scale: 404 }),
    );

    await runUpgradeCleanup({ ...withoutSchemaWait, waitTimeoutMs: 2_000 });

    expect(db.versions).toEqual([MARKER]);
  });
});
