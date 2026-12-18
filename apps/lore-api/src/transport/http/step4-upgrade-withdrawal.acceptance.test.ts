import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import { useMirrorOwner } from "@re-cinq/lore-shared/floor/floor-client.js";
import {
  LEGACY_TOKEN,
  makePool,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../app/build-server.js";

interface RepoFixture {
  id: string;
  full_name: string;
  github_id: string;
  webhook_moved: boolean;
  workflow_moved: boolean;
}

interface RecordedUse {
  id: number;
  used_at: Date;
  caller: string | null;
  github_repo_id: number | null;
}

interface Install {
  repos: RepoFixture[];
  uses: RecordedUse[];
}

type Rows = { rows: Array<Record<string, unknown>>; rowCount?: number };
type Server = ReturnType<typeof buildServer>;

const ADMIN_TOKEN = "step4-admin-own-token";
const CUSTOM_WORKFLOW = "acme-custom-ingest/1.0";
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_0 = new Date("2026-11-01T00:00:00.000Z");
const dayAt = (day: number) => new Date(DAY_0.getTime() + day * DAY_MS);
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;
const ISSUER = "https://token.actions.githubusercontent.com";
const API_URL = "https://lore-api.example";
const OIDC_KEYS = generateKeyPairSync("rsa", { modulusLength: 2048 });
const OIDC_JWK = {
  ...OIDC_KEYS.publicKey.export({ format: "jwk" }),
  kid: "k1",
  alg: "RS256",
  use: "sig",
};

const MOVED: RepoFixture = {
  id: "repo-moved",
  full_name: "acme/moved",
  github_id: "101",
  webhook_moved: true,
  workflow_moved: true,
};
const CUSTOM: RepoFixture = {
  id: "repo-custom",
  full_name: "acme/custom",
  github_id: "202",
  webhook_moved: false,
  workflow_moved: false,
};

describe("Upgrade, withdrawal and a caller that has not moved (User Story 2)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: DAY_0, toFake: ["Date"] });
    process.env.LORE_INGEST_TOKEN = LEGACY_TOKEN;
    process.env.LORE_CACHE_ENABLED = "false";
    delete process.env.LORE_DGRAPH_HTTP;
    delete process.env.LORE_UTOPIA_URL;
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...ORIGINAL_ENV };
    globalThis.fetch = ORIGINAL_FETCH;
    setPool(null as never);
    useMirrorOwner(null);
  });

  it("accepts the shared token for a moved and an unmoved repository until the withdrawal, shows the unmoved repository and its use in the move report, and reports the token ready 30 days after that use while the repository is still unmoved", async () => {
    const { server } = serveInstall();
    const callStatuses = await atDay(20, () => sharedTokenCalls(server));
    const day30 = await atDay(30, () => reportAndReadiness(server));
    const day50 = await atDay(50, () => reportAndReadiness(server));

    expect({ callStatuses, day30, readyOnDay50: day50.readiness }).toEqual({
      callStatuses: [200, 200],
      day30: {
        report: {
          repositories: [moveRow(CUSTOM, dayAt(20)), moveRow(MOVED, dayAt(20))],
        },
        readiness: readiness({ ready: false, withdrawn: false }),
      },
      readyOnDay50: readiness({ ready: true, withdrawn: false }),
    });
  });

  it("refuses a workflow that still sends the withdrawn shared token with 401 on the route it was accepted on, records no use for it, reports the token withdrawn, and still serves an administrator's own token", async () => {
    const { server, install } = serveInstall();
    const before = await atDay(20, () => customWorkflowCalls(server, install));

    delete process.env.LORE_INGEST_TOKEN;

    const after = await atDay(50, () => customWorkflowCalls(server, install));
    const own = await ingestStateOf(server, CUSTOM, ADMIN_TOKEN);
    const report = await reportAndReadiness(server);

    expect({
      before,
      after,
      ownTokenStatus: own.statusCode,
      readiness: report.readiness,
    }).toEqual({
      before: { ingestState: 200, legacyIngest: 200, usesRecorded: 2 },
      after: { ingestState: 401, legacyIngest: 401, usesRecorded: 2 },
      ownTokenStatus: 200,
      readiness: readiness({ ready: true, withdrawn: true }),
    });
  });

  it("still ingests a workflow that moved to the identity token when the shared token is configured, as after a rollback to the first Step 4 release, and records no use of the shared token", async () => {
    installOidcFetch();
    process.env.LORE_API_URL = API_URL;
    const { server, install } = serveInstall();
    const token = signIdentityToken(MOVED);
    const headers = {
      authorization: `Bearer ${token}`,
      "user-agent": CUSTOM_WORKFLOW,
    };

    const state = await server.inject({
      method: "GET",
      url: `/api/repos/${MOVED.full_name}/ingest-state?kind=specs`,
      headers,
    });
    const ingest = await server.inject({
      method: "POST",
      url: "/api/ingest",
      headers,
      payload: { repo: MOVED.full_name, files: [] },
    });

    expect({
      state: state.statusCode,
      ingest: ingest.statusCode,
      usesRecorded: install.uses.length,
    }).toEqual({ state: 200, ingest: 200, usesRecorded: 0 });
  });
});

function installOidcFetch(): void {
  const oidcDocuments: Record<string, unknown> = {
    [`${ISSUER}/.well-known/openid-configuration`]: {
      jwks_uri: `${ISSUER}/.well-known/jwks`,
    },
    [`${ISSUER}/.well-known/jwks`]: { keys: [OIDC_JWK] },
  };

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = oidcDocuments[url];

    return body
      ? new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      : new Response("not found", { status: 404 });
  }) as typeof fetch;
}

function signIdentityToken(repo: RepoFixture): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims = {
    iss: ISSUER,
    aud: API_URL,
    sub: `repo:${repo.full_name}:ref:refs/heads/main`,
    repository: repo.full_name,
    repository_id: repo.github_id,
    repository_owner: repo.full_name.split("/")[0],
    repository_owner_id: "42",
    ref: "refs/heads/main",
    ref_type: "branch",
    event_name: "push",
    repository_visibility: "private",
    workflow: "Lore Ingest",
    workflow_ref: `${repo.full_name}/.github/workflows/lore.yml@refs/heads/main`,
    job_workflow_ref: `${repo.full_name}/.github/workflows/lore.yml@refs/heads/main`,
    iat: nowSec - 30,
    nbf: nowSec - 30,
    exp: nowSec + 300,
  };
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "RS256", typ: "JWT", kid: "k1" })}.${encode(claims)}`;
  const signature = createSign("RSA-SHA256")
    .update(input)
    .sign(OIDC_KEYS.privateKey)
    .toString("base64url");

  return `${input}.${signature}`;
}

async function atDay<T>(day: number, act: () => Promise<T>): Promise<T> {
  vi.setSystemTime(dayAt(day));

  return act();
}

async function sharedTokenCalls(server: Server): Promise<number[]> {
  const moved = await ingestStateOf(server, MOVED, LEGACY_TOKEN);
  const custom = await ingestStateOf(server, CUSTOM, LEGACY_TOKEN);

  return [moved.statusCode, custom.statusCode];
}

async function customWorkflowCalls(server: Server, install: Install) {
  const ingestState = await ingestStateOf(server, CUSTOM, LEGACY_TOKEN);
  const legacyIngest = await server.inject({
    method: "POST",
    url: "/api/ingest",
    headers: bearer(LEGACY_TOKEN),
    payload: { repo: CUSTOM.full_name, files: [] },
  });

  return {
    ingestState: ingestState.statusCode,
    legacyIngest: legacyIngest.statusCode,
    usesRecorded: install.uses.length,
  };
}

async function reportAndReadiness(server: Server) {
  const report = await asAdmin(server, "/api/admin/repository-moves");
  const ready = await asAdmin(server, "/api/shared-token/readiness");

  return { report: report.result, readiness: ready.result };
}

function readiness(state: { ready: boolean; withdrawn: boolean }) {
  return {
    ready: state.ready,
    ready_at: dayAt(50).toISOString(),
    window_started_at: DAY_0.toISOString(),
    last_use_at: dayAt(20).toISOString(),
    withdrawn: state.withdrawn,
    quiet_days: 30,
  };
}

function moveRow(repo: RepoFixture, lastUse: Date) {
  return {
    github_repo_id: Number(repo.github_id),
    full_name: repo.full_name,
    webhook_moved: repo.webhook_moved,
    workflow_moved: repo.workflow_moved,
    token_moved: false,
    last_shared_token_use_at: lastUse.toISOString(),
    last_error: null,
  };
}

function bearer(token: string) {
  return { authorization: `Bearer ${token}`, "user-agent": CUSTOM_WORKFLOW };
}

function ingestStateOf(server: Server, repo: RepoFixture, token: string) {
  return server.inject({
    method: "GET",
    url: `/api/repos/${repo.full_name}/ingest-state?kind=specs`,
    headers: bearer(token),
  });
}

function asAdmin(server: Server, url: string) {
  return server.inject({ method: "GET", url, headers: bearer(ADMIN_TOKEN) });
}

function serveInstall() {
  const install: Install = { repos: [MOVED, CUSTOM], uses: [] };
  const pool = makePool();
  const answer = (rawSql: unknown, params: unknown[] = []) =>
    Promise.resolve(routeSql(install, String(rawSql), params));

  pool.query.mockImplementation(answer);
  pool.__client.query.mockImplementation(answer);
  setPool(pool as never);

  return { server: buildServer(() => pool as never), install };
}

function routeSql(install: Install, sql: string, params: unknown[]): Rows {
  return (
    tokenRows(sql, params) ??
    useRows(install, sql, params) ??
    reportRows(install, sql) ??
    repoRows(install.repos, sql, params) ?? {
      rows: /count\(\*\)/i.test(sql) ? [{ c: 0 }] : [],
    }
  );
}

function tokenRows(sql: string, params: unknown[]): Rows | null {
  if (!sql.includes("UPDATE pipeline.api_tokens SET last_used")) {
    return null;
  }
  const adminHash = createHash("sha256").update(ADMIN_TOKEN).digest("hex");

  return { rows: params[0] === adminHash ? [ADMIN_TOKEN_ROW] : [] };
}

const ADMIN_TOKEN_ROW = {
  id: "tok-admin",
  scopes: ["admin", "read", "write"],
  kind: "service",
  login: null,
  displayName: null,
  avatarUrl: null,
  repos: [],
  github_repo_ids: null,
  github_id: null,
  githubRepoId: null,
  membership_checked_at: null,
  reposRefreshedAt: null,
  encryptedTokens: null,
  startedAt: DAY_0,
  expiresAt: null,
};

function useRows(
  install: Install,
  sql: string,
  params: unknown[],
): Rows | null {
  if (/insert\s+into\s+lore\.shared_token_uses\b/i.test(sql)) {
    return insertUse(install, params);
  }

  return /update\s+lore\.shared_token_uses\b/i.test(sql)
    ? attributeUse(install, params)
    : null;
}

function insertUse(install: Install, [usedAt, caller]: unknown[]): Rows {
  const id = install.uses.length + 1;

  install.uses.push({
    id,
    used_at: usedAt as Date,
    caller: typeof caller === "string" ? caller : null,
    github_repo_id: null,
  });

  return { rows: [{ id }], rowCount: 1 };
}

function attributeUse(install: Install, [repoId, useId]: unknown[]): Rows {
  const uses = install.uses.filter((entry) => entry.id === Number(useId));

  for (const use of uses) {
    use.github_repo_id = Number(repoId);
  }

  return { rows: [], rowCount: uses.length };
}

function reportRows(install: Install, sql: string): Rows | null {
  if (/from\s+lore\.shared_token_window\b/i.test(sql)) {
    return {
      rows: [{ started_at: DAY_0, last_use_at: lastUse(install.uses) }],
    };
  }

  if (!sql.includes('"lastSharedTokenUseAt"')) {
    return null;
  }
  const byName = [...install.repos].sort((a, b) =>
    a.full_name.localeCompare(b.full_name),
  );

  return {
    rows: byName.map((repo) => ({
      githubId: repo.github_id,
      fullName: repo.full_name,
      webhookMoved: repo.webhook_moved,
      workflowMoved: repo.workflow_moved,
      tokenMoved: false,
      lastError: null,
      lastSharedTokenUseAt: lastUse(
        install.uses.filter(
          (use) => String(use.github_repo_id) === repo.github_id,
        ),
      ),
    })),
  };
}

function repoRows(
  repos: RepoFixture[],
  sql: string,
  params: unknown[],
): Rows | null {
  if (!/lore\.repos\b/i.test(sql)) {
    return null;
  }
  const needles = params.map((param) => String(param).toLowerCase());
  const matched = repos.filter((repo) =>
    [repo.full_name, repo.github_id, repo.id].some((field) =>
      needles.includes(field.toLowerCase()),
    ),
  );

  if (sql.includes("id_count")) {
    return {
      rows: matched.map((repo) => ({ github_id: repo.github_id, id_count: 1 })),
    };
  }

  if (sql.includes("AS onboarded")) {
    return { rows: matched.map(() => ({ onboarded: 1 })) };
  }

  return { rows: matched.map(storedRepo) };
}

function storedRepo(repo: RepoFixture): Record<string, unknown> {
  const [owner, name] = repo.full_name.split("/");

  return {
    ...repo,
    owner,
    name,
    owner_id: "42",
    default_branch: "main",
    team: "org_shared",
    settings: {},
    last_ingested_at: null,
    fullName: repo.full_name,
    githubId: repo.github_id,
    ownerId: "42",
    defaultBranch: "main",
  };
}

function lastUse(uses: RecordedUse[]): Date | null {
  return uses.reduce<Date | null>(
    (latest, use) => (latest && latest > use.used_at ? latest : use.used_at),
    null,
  );
}
