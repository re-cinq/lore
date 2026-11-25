import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerInjectOptions } from "@hapi/hapi";
import {
  AUTH,
  LEGACY_TOKEN,
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { buildServer } from "../../app/build-server.js";

vi.mock("../../work/spec-trace/ingest.js", () => ({
  ingestFiles: vi.fn(async () => ({ results: [] })),
}));

import { ingestFiles } from "../../work/spec-trace/ingest.js";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SPEC = { path: "specs/a/spec.md", content: "# A\n\n- **FR-1**: x.\n" };
const ONBOARDED = ["acme/app"];
const REFUSED = { status: 404, code: "repo_not_onboarded" };
const SERVED = { status: 200, code: null };
const UTOPIA_ENV = {
  UTOPIA_API_URL: "https://utopia.example",
  UTOPIA_TOKEN: "utopia-write-token",
  UTOPIA_WORKSPACE_ID: "ws-1",
};

const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;

describe("ingest routes serve only a repository Lore has onboarded", () => {
  useRateLimitSafeClock();
  beforeEach(() => {
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    delete process.env.LORE_DGRAPH_HTTP;
  });
  afterEach(() => {
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
    vi.clearAllMocks();
    setPool(null as never);
  });

  it("answers 404 with code repo_not_onboarded to the shared admin token on every ingest route for a repository Lore has not onboarded, before it writes anything or calls Utopia", async () => {
    Object.assign(process.env, UTOPIA_ENV);
    const fetched = recordFetches();
    const { server, sqlCalls } = serverWithOnboarded(ONBOARDED);

    const statuses = await probeIngestRoutes(server, "e2e-other/unknown-repo");

    expect({
      statuses,
      writes: sqlCalls.filter(isWrite),
      fetched,
      ingested: vi.mocked(ingestFiles).mock.calls.length,
    }).toEqual({
      statuses: {
        legacyIngest: REFUSED,
        deltaIngest: REFUSED,
        ingestState: REFUSED,
      },
      writes: [],
      fetched: [],
      ingested: 0,
    });
  });

  it("serves the shared admin token on every ingest route for an onboarded repository as before", async () => {
    const { server } = serverWithOnboarded(ONBOARDED);

    expect(await probeIngestRoutes(server, "ACME/App")).toEqual({
      legacyIngest: SERVED,
      deltaIngest: SERVED,
      ingestState: SERVED,
    });
  });
});

function serverWithOnboarded(onboarded: string[]) {
  const pool = makePool();
  const sqlCalls: string[] = [];

  pool.__client.query.mockImplementation(
    async (sql: string, params: string[]) => ({
      rows:
        sql.includes("AS onboarded") &&
        onboarded.includes(params[0].toLowerCase())
          ? [{ onboarded: 1 }]
          : [],
    }),
  );
  pool.query.mockImplementation(async (sql: string) => {
    sqlCalls.push(sql);

    return { rows: ingestStateRowsFor(sql) };
  });
  setPool(pool as never);

  return { server: buildServer(() => pool as never), sqlCalls };
}

function ingestStateRowsFor(sql: string): Array<Record<string, unknown>> {
  if (!sql.includes("pipeline.ingest_state")) {
    return [];
  }

  return [{ commit_sha: sql.includes("INSERT") ? SHA_B : SHA_A }];
}

function isWrite(sql: string): boolean {
  return (
    /\b(INSERT|UPDATE|DELETE)\b/i.test(sql) &&
    !sql.includes("lore.shared_token_uses")
  );
}

function recordFetches(): string[] {
  const fetched: string[] = [];

  globalThis.fetch = (async (input: string | URL | Request) => {
    fetched.push(String(input));

    return new Response("{}", { status: 500 });
  }) as typeof fetch;

  return fetched;
}

async function probeIngestRoutes(
  server: ReturnType<typeof buildServer>,
  repo: string,
) {
  const [owner, name] = repo.split("/");
  const inject = (options: ServerInjectOptions) =>
    server.inject({ headers: AUTH, ...options }).then((res) => ({
      status: res.statusCode,
      code: (res.result as { code?: string } | null)?.code ?? null,
    }));

  return {
    legacyIngest: await inject({
      method: "POST",
      url: "/api/ingest",
      payload: { repo, files: [] },
    }),
    deltaIngest: await inject({
      method: "POST",
      url: `/api/repos/${owner}/${name}/ingest`,
      payload: {
        kind: "specs",
        commit: SHA_B,
        base_commit: SHA_A,
        files: [SPEC],
      },
    }),
    ingestState: await inject({
      method: "GET",
      url: `/api/repos/${owner}/${name}/ingest-state?kind=specs`,
    }),
  };
}
