import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryGithubInstallations } from "@re-cinq/lore-shared/project/github-installations/github-installations-memory.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { buildServer } from "../../../app/build-server.js";

const INSTALLED_AT = new Date("2026-11-25T10:00:00.000Z");
const FLOOR_TOKEN = "floor-shared-token";
const FLOOR_URL = "http://floor.test";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

describe("POST /api/floor/git-credential required runId and visitId (FR-048)", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    process.env.FLOOR_GIT_CREDENTIAL_TOKEN = FLOOR_TOKEN;
    process.env.FLOOR_API_URL = FLOOR_URL;
    process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
    process.env.GITHUB_APP_ID = "12345";
    process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
    process.env.GITHUB_APP_INSTALLATION_ID = "42";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("refuses POST /api/floor/git-credential with 400 and mints nothing when runId or visitId is omitted or empty, while minting when both are present", async () => {
    const harness = await createHarness();
    const missingRun = await postCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      visitId: "visit-1",
    });
    const emptyRun = await postCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "",
      visitId: "visit-1",
    });
    const missingVisit = await postCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-1",
    });
    const emptyVisit = await postCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-1",
      visitId: "",
    });
    const valid = await postCredential(harness.server, {
      repoUrl: "https://github.com/acme/app",
      access: "write",
      runId: "run-1",
      visitId: "visit-1",
    });

    expect({
      missingRunStatus: missingRun.statusCode,
      emptyRunStatus: emptyRun.statusCode,
      missingVisitStatus: missingVisit.statusCode,
      emptyVisitStatus: emptyVisit.statusCode,
      validStatus: valid.statusCode,
      validBody: valid.result,
      mintCount: harness.mintedTokens.length,
      auditCount: harness.auditedMints.length,
    }).toEqual({
      missingRunStatus: 400,
      emptyRunStatus: 400,
      missingVisitStatus: 400,
      emptyVisitStatus: 400,
      validStatus: 200,
      validBody: { username: "x-access-token", password: "ghs_inst_42" },
      mintCount: 1,
      auditCount: 1,
    });
  });

  it("refuses POST /api/floor/git-credential with 400 and mints nothing when runId or visitId is not a string", async () => {
    const harness = await createHarness();
    const base = { repoUrl: "https://github.com/acme/app", access: "write" };
    const statuses = {
      numericRun: (
        await postCredential(harness.server, {
          ...base,
          runId: 1,
          visitId: "visit-1",
        })
      ).statusCode,
      arrayRun: (
        await postCredential(harness.server, {
          ...base,
          runId: ["run-1"],
          visitId: "visit-1",
        })
      ).statusCode,
      nullVisit: (
        await postCredential(harness.server, {
          ...base,
          runId: "run-1",
          visitId: null,
        })
      ).statusCode,
      objectVisit: (
        await postCredential(harness.server, {
          ...base,
          runId: "run-1",
          visitId: { id: "visit-1" },
        })
      ).statusCode,
    };

    expect({
      statuses,
      mintCount: harness.mintedTokens.length,
      auditCount: harness.auditedMints.length,
    }).toEqual({
      statuses: {
        numericRun: 400,
        arrayRun: 400,
        nullVisit: 400,
        objectVisit: 400,
      },
      mintCount: 0,
      auditCount: 0,
    });
  });
});

function postCredential(
  server: ReturnType<typeof buildServer>,
  payload: Record<string, unknown>,
) {
  return server.inject({
    method: "POST",
    url: "/api/floor/git-credential",
    headers: { authorization: `Bearer ${FLOOR_TOKEN}` },
    payload,
  });
}

async function createHarness() {
  const installations = new InMemoryGithubInstallations(() => INSTALLED_AT);

  await installations.upsert({
    installationId: "42",
    accountLogin: "acme",
    accountType: "Organization",
    repositorySelection: "all",
    suspendedAt: null,
  });

  const mintedTokens: string[] = [];
  const auditedMints: string[] = [];
  const pool = createPool(installations, auditedMints);

  globalThis.fetch = createFetch(mintedTokens);

  return {
    server: buildServer(() => pool as never),
    mintedTokens,
    auditedMints,
  };
}

function createPool(
  installations: InMemoryGithubInstallations,
  auditedMints: string[],
) {
  const pool = makePool();

  pool.query.mockImplementation((rawSql: string, params: unknown[] = []) =>
    queryFakePool(installations, auditedMints, String(rawSql), params),
  );

  return pool;
}

async function queryFakePool(
  installations: InMemoryGithubInstallations,
  auditedMints: string[],
  sql: string,
  params: unknown[],
) {
  const firstParam = firstSqlParam(params);
  const routes: Array<
    [
      string,
      () =>
        | Promise<{ rows: unknown[]; rowCount: number }>
        | { rows: unknown[]; rowCount: number },
    ]
  > = [
    [
      "lore.github_installations",
      () => queryInstallation(installations, firstParam),
    ],
    ["lore.run_starts", () => queryRunStart(firstParam)],
    ["lore.repos", () => queryRepo(firstParam)],
    ["pipeline.audit_log", () => recordAuditMint(auditedMints, firstParam)],
  ];
  const matched = routes.find(([table]) => sql.includes(table));

  if (!matched) {
    return { rows: [], rowCount: 0 };
  }

  return matched[1]();
}

function firstSqlParam(params: unknown[]): string {
  return String(params[0] ?? "");
}

async function queryInstallation(
  installations: InMemoryGithubInstallations,
  accountLogin: string,
) {
  const row = await installations.findByAccount(accountLogin);

  if (!row) {
    return { rows: [], rowCount: 0 };
  }

  return { rows: [row], rowCount: 1 };
}

function queryRunStart(runId: string) {
  if (runId !== "run-1") {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [
      {
        run_id: "run-1",
        start_kind: "schedule",
        actor_github_id: null,
        github_repo_id: "2002",
        created_at: INSTALLED_AT,
      },
    ],
    rowCount: 1,
  };
}

function queryRepo(repo: string) {
  if (repo.toLowerCase() !== "acme/app") {
    return { rows: [], rowCount: 0 };
  }

  return {
    rows: [{ found: 1, github_id: "2002", id_count: 1, settings: null }],
    rowCount: 1,
  };
}

function recordAuditMint(auditedMints: string[], runId: string) {
  auditedMints.push(runId);

  return { rows: [], rowCount: 1 };
}

function createFetch(mintedTokens: string[]): typeof fetch {
  return async (input, init) => {
    const req = await readFetchRequest(input, init);
    const url = new URL(req.url);

    if (url.origin === FLOOR_URL) {
      return handleFloor(url, req.method);
    }

    if (url.hostname === "api.github.com") {
      return handleGithub(url, req.method, req.bodyText, mintedTokens);
    }

    return new Response("not found", { status: 404 });
  };
}

async function readFetchRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  const source = input instanceof Request ? input.clone() : input;
  const request = new Request(source, init);

  return {
    url: request.url,
    method: request.method.toUpperCase(),
    bodyText: await request.text(),
  };
}

function handleFloor(url: URL, method: string): Response {
  if (method === "GET" && url.pathname === "/assembly-runs/run-1") {
    return jsonResponse({
      run: {
        id: "run-1",
        lineId: "code-review",
        lineHash: "h1",
        repo: "github.com/acme/app",
        subjectKey: null,
        startItems: {},
        outcome: null,
        reason: null,
        createdAt: "2026-11-25T10:00:00.000Z",
        finishedAt: null,
      },
      bag: {},
    });
  }

  if (method === "GET" && url.pathname === "/station-runs/visit-1") {
    return jsonResponse({
      id: "visit-1",
      runId: "run-1",
      nodeId: "review",
      iteration: 1,
      stationHash: null,
      agentDefinitionHash: null,
      brief: { needs: {}, writes: [], prompt: "" },
      report: null,
      worker: null,
      requestedBy: null,
      branch: null,
      deadline: null,
      openedAt: "2026-11-25T10:00:00.000Z",
      finishedAt: null,
      resumedFrom: null,
      agentSettings: null,
      cost: null,
    });
  }

  return jsonResponse({ title: "Not Found", status: 404 }, 404);
}

function handleGithub(
  url: URL,
  method: string,
  bodyText: string,
  mintedTokens: string[],
): Response {
  if (
    method === "POST" &&
    /\/app\/installations\/\d+\/access_tokens/.test(url.pathname)
  ) {
    return handleAccessTokenMint(bodyText, mintedTokens);
  }

  if (method === "GET" && url.pathname === "/repos/acme/app") {
    return jsonResponse({
      id: 2002,
      name: "app",
      full_name: "acme/app",
      owner: { id: 2001, login: "acme" },
      default_branch: "main",
    });
  }

  return jsonResponse({ message: "Not Found" }, 404);
}

function handleAccessTokenMint(
  bodyText: string,
  mintedTokens: string[],
): Response {
  const body = bodyText
    ? (JSON.parse(bodyText) as { permissions?: Record<string, string> })
    : {};

  if (body.permissions) {
    mintedTokens.push("ghs_inst_42");
  }

  return jsonResponse(
    { token: "ghs_inst_42", expires_at: "2099-01-01T00:00:00Z" },
    201,
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
