import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { upgradedStations } from "../work/repo/stations-ready.fixtures.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPool } from "@re-cinq/lore-server-core/platform/db.js";
import {
  makePool,
  useRateLimitSafeClock,
} from "@re-cinq/lore-server-core/test-helpers/http-mock.js";
import { useMirrorOwner } from "@re-cinq/lore-shared/floor/floor-client.js";
import { backfillRepoIdentities } from "../work/repo/repo-identity-backfill.js";
import { buildServer } from "./build-server.js";

const API_URL = "https://lore-api.example";
const UI_URL = "https://lore.example";
const FLOOR_URL = "https://floor.example.com";
const GITHUB_ORG = "acme";
const INSTALLATION_ID = "42";
const FLOOR_SECRET = "floor-secret-token-at-least-32-chars";
const USER_ACCESS_TOKEN = "gho_user_access_token";
const USER_REFRESH_TOKEN = "ghr_user_refresh_token";
const ENCRYPTION_KEY = randomBytes(32).toString("base64");
const { privateKey: APP_PRIVATE_KEY_OBJ } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const APP_PRIVATE_KEY = APP_PRIVATE_KEY_OBJ.export({
  type: "pkcs8",
  format: "pem",
}).toString();
const { publicKey: SECRET_PUB_KEY_OBJ } = generateKeyPairSync("x25519");
const REPO_SECRET_PUBLIC_KEY = Buffer.from(
  SECRET_PUB_KEY_OBJ.export({ type: "spki", format: "der" }).subarray(-32),
).toString("base64");
const FIXED_NOW = new Date("2026-11-23T10:00:00Z");
const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;

interface RepoRecord {
  id: string;
  owner: string;
  name: string;
  full_name: string;
  team: string | null;
  onboarded_at: Date;
  last_ingested_at: Date | null;
  onboarding_pr_url: string | null;
  onboarding_pr_merged: boolean;
  settings: Record<string, unknown>;
  outcome_stats: Record<string, unknown>;
  github_id: string | null;
  owner_id: string | null;
  default_branch: string;
}

interface GithubRepoFixture {
  id: number;
  name: string;
  full_name: string;
  owner: { id: number; login: string };
  default_branch: string;
}

interface HarnessState {
  repos: RepoRecord[];
  apiTokens: Array<Record<string, unknown>>;
  sessionTokens: Array<Record<string, unknown>>;
  handoffs: Map<string, Record<string, unknown>>;
  githubReposByName: Map<string, GithubRepoFixture>;
  userInstallationRepos: GithubRepoFixture[];
  mintedInstallTokens: string[];
  ingestStateQueries: number;
}

describe("Numeric repository identity enforcement", () => {
  useRateLimitSafeClock();

  beforeEach(() => {
    configureTestEnv();
    useMirrorOwner(async () => null);
  });

  afterEach(() => {
    setPool(null as never);
    process.env = { ...originalEnv };
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("refuses person session access and floor git credentials when a different repository takes another's prior full_name", async () => {
    const harness = createHarness({
      repos: [
        repoRow("acme", "archived", "1001", "2001"),
        repoRow("acme", "app", "2002", "2001"),
        repoRow("acme", "renamed-target", "3003", "2001"),
      ],
      githubRepos: [
        githubRepo(1001, "acme", "archived", 2001),
        githubRepo(2002, "acme", "app", 2001),
        githubRepo(4004, "acme", "renamed-target", 2001),
      ],
      userInstallationRepos: [githubRepo(1001, "acme", "app", 2001)],
      ciTokens: [{ token: "ci_token_1001", githubRepoId: "1001" }],
    });

    const adaToken = await signIn(harness.server);
    const adaReadApp = await harness.server.inject({
      method: "GET",
      url: "/api/repos/acme/app/ingest-state?kind=specs",
      headers: { authorization: `Bearer ${adaToken}` },
    });
    const adaRepoList = await harness.server.inject({
      method: "GET",
      url: "/api/repos",
      headers: { authorization: `Bearer ${adaToken}` },
    });
    const listedNames = (
      (adaRepoList.result as { repos?: Array<{ full_name: string }> })?.repos ??
      []
    ).map((r) => r.full_name);
    const floorCred = await requestFloorCredential(
      harness.server,
      "https://github.com/acme/renamed-target",
    );
    const ciIngest = await harness.server.inject({
      method: "POST",
      url: "/api/repos/acme/app/ingest",
      headers: { authorization: "Bearer ci_token_1001" },
      payload: minimalDelta(),
    });

    expect({
      adaReadStatus: adaReadApp.statusCode,
      repoListStatus: adaRepoList.statusCode,
      listsNewApp: listedNames.includes("acme/app"),
      floorStatus: floorCred.statusCode,
      floorBody: floorCred.result,
      ciIngestStatus: ciIngest.statusCode,
      ingestStateQueries: harness.state.ingestStateQueries,
    }).toEqual({
      adaReadStatus: 403,
      repoListStatus: 200,
      listsNewApp: false,
      floorStatus: 403,
      floorBody: { error: "repo-identity-unresolved" },
      ciIngestStatus: 403,
      ingestStateQueries: 0,
    });
  });

  it("records github_id and owner_id on lore.repos when onboarding a repository", async () => {
    const harness = createHarness({
      repos: [],
      githubRepos: [githubRepo(3003, "acme", "fresh-repo", 4004)],
      userInstallationRepos: [githubRepo(3003, "acme", "fresh-repo", 4004)],
      serviceTokens: [{ token: "svc_admin_token", scopes: ["admin"] }],
    });

    const res = await harness.server.inject({
      method: "POST",
      url: "/api/onboard",
      headers: { authorization: "Bearer svc_admin_token" },
      payload: { repo: "acme/fresh-repo" },
    });
    const stored = harness.state.repos.find(
      (r) => r.full_name === "acme/fresh-repo",
    );

    expect({
      status: res.statusCode,
      githubId: stored?.github_id ?? null,
      ownerId: stored?.owner_id ?? null,
    }).toEqual({
      status: 200,
      githubId: "3003",
      ownerId: "4004",
    });
  });

  it("refuses every caller when a repository row has no github_id until an operator resolves it", async () => {
    const unfound = repoRow("acme", "unfound", null, null);
    const harness = createHarness({
      repos: [unfound],
      githubRepos: [githubRepo(7777, "acme", "unfound", 2001)],
      userInstallationRepos: [githubRepo(7777, "acme", "unfound", 2001)],
      serviceTokens: [{ token: "svc_admin_token", scopes: ["admin"] }],
    });

    const adaToken = await signIn(harness.server);
    const before = await probeCallers(harness, adaToken, "acme/unfound");

    unfound.github_id = "7777";
    unfound.owner_id = "2001";
    const after = await probeCallers(harness, adaToken, "acme/unfound");

    expect({ before, after }).toEqual({
      before: {
        personRefused: true,
        serviceRefused: true,
        floorRefused: true,
        ingestQueries: 0,
        mintedTokens: 0,
      },
      after: {
        personRefused: false,
        serviceRefused: false,
        floorRefused: false,
        ingestQueries: 2,
        mintedTokens: 1,
      },
    });
  });

  it("refuses every caller when a repository row shares its github_id with another row until an operator resolves it", async () => {
    const dupA = repoRow("acme", "dup-a", "5555", "2001");
    const dupB = repoRow("acme", "dup-b", "5555", "2001");
    const harness = createHarness({
      repos: [dupA, dupB],
      githubRepos: [
        githubRepo(5555, "acme", "dup-a", 2001),
        githubRepo(5556, "acme", "dup-b", 2001),
      ],
      userInstallationRepos: [githubRepo(5555, "acme", "dup-a", 2001)],
      serviceTokens: [{ token: "svc_admin_token", scopes: ["admin"] }],
      ciTokens: [{ token: "ci_dup_token", githubRepoId: "5555" }],
    });

    const adaToken = await signIn(harness.server);
    const before = await probeCallers(harness, adaToken, "acme/dup-a");
    const ciBefore = await harness.server.inject({
      method: "POST",
      url: "/api/repos/acme/dup-a/ingest",
      headers: { authorization: "Bearer ci_dup_token" },
      payload: minimalDelta(),
    });

    dupB.github_id = "5556";
    const after = await probeCallers(harness, adaToken, "acme/dup-a");

    expect({
      before,
      ciRefusedBefore: isClientRefusal(ciBefore.statusCode),
      after,
    }).toEqual({
      before: {
        personRefused: true,
        serviceRefused: true,
        floorRefused: true,
        ingestQueries: 0,
        mintedTokens: 0,
      },
      ciRefusedBefore: true,
      after: {
        personRefused: false,
        serviceRefused: false,
        floorRefused: false,
        ingestQueries: 2,
        mintedTokens: 1,
      },
    });
  });

  it("fills github_id and owner_id through the App installation for rows without them, leaving refused a row GitHub does not answer for or whose id another row holds", async () => {
    const harness = createHarness({
      repos: [
        repoRow("acme", "legacy", null, null),
        repoRow("acme", "gone", null, null),
        repoRow("acme", "old-name", null, null),
        repoRow("acme", "kept", "1234", "2001"),
      ],
      githubRepos: [
        githubRepo(8888, "acme", "legacy", 2001),
        githubRepo(1234, "acme", "old-name", 2001),
        githubRepo(1234, "acme", "kept", 2001),
      ],
      userInstallationRepos: [],
      serviceTokens: [{ token: "svc_admin_token", scopes: ["admin"] }],
    });

    const unresolved = await backfillRepoIdentities(harness.pool as never);
    const serviceStatus = async (repo: string) =>
      (
        await harness.server.inject({
          method: "GET",
          url: `/api/repos/${repo}/ingest-state?kind=specs`,
          headers: { authorization: "Bearer svc_admin_token" },
        })
      ).statusCode;

    expect({
      unresolved,
      identities: harness.state.repos.map((r) => [
        r.full_name,
        r.github_id,
        r.owner_id,
      ]),
      legacyStatus: await serviceStatus("acme/legacy"),
      goneStatus: await serviceStatus("acme/gone"),
    }).toEqual({
      unresolved: ["acme/gone", "acme/old-name"],
      identities: [
        ["acme/legacy", "8888", "2001"],
        ["acme/gone", null, null],
        ["acme/old-name", null, null],
        ["acme/kept", "1234", "2001"],
      ],
      legacyStatus: 200,
      goneStatus: 403,
    });
  });

  it("lets a person open an installation repository Lore has not onboarded yet, by its name", async () => {
    const harness = createHarness({
      repos: [repoRow("acme", "app", "2002", "2001")],
      githubRepos: [
        githubRepo(2002, "acme", "app", 2001),
        githubRepo(9009, "acme", "not-yet", 2001),
      ],
      userInstallationRepos: [
        githubRepo(2002, "acme", "app", 2001),
        githubRepo(9009, "acme", "not-yet", 2001),
      ],
    });

    const adaToken = await signIn(harness.server);
    const access = async (repo: string) =>
      (
        await harness.server.inject({
          method: "GET",
          url: `/api/auth/access?repo=${encodeURIComponent(repo)}`,
          headers: { authorization: `Bearer ${adaToken}` },
        })
      ).result;

    expect({
      app: await access("acme/app"),
      awaitingOnboarding: await access("acme/not-yet"),
    }).toEqual({
      app: { allowed: true },
      awaitingOnboarding: { allowed: true },
    });
  });

  it("refuses a floor git credential for a repository the App installation gets no answer for", async () => {
    const harness = createHarness({
      repos: [repoRow("acme", "hidden", "6006", "2001")],
      githubRepos: [],
      userInstallationRepos: [],
    });

    const floorCred = await requestFloorCredential(
      harness.server,
      "https://github.com/acme/hidden",
    );

    expect(floorCred.statusCode).toEqual(403);
  });

  it("refuses onboarding with 409 when another row holds the repository's GitHub id, or its row records a different one", async () => {
    const harness = createHarness({
      repos: [
        repoRow("acme", "app", "2002", "2001"),
        repoRow("acme", "moved", "5005", "2001"),
      ],
      githubRepos: [
        githubRepo(2002, "acme", "app-renamed", 2001),
        githubRepo(6006, "acme", "moved", 2001),
      ],
      userInstallationRepos: [],
      serviceTokens: [{ token: "svc_admin_token", scopes: ["admin"] }],
    });
    const onboard = async (repo: string) =>
      (
        await harness.server.inject({
          method: "POST",
          url: "/api/onboard",
          headers: { authorization: "Bearer svc_admin_token" },
          payload: { repo, reonboard: true },
        })
      ).statusCode;

    expect({
      takesAnotherRowsId: await onboard("acme/app-renamed"),
      rowRecordsAnotherId: await onboard("acme/moved"),
      identities: harness.state.repos.map((r) => [r.full_name, r.github_id]),
    }).toEqual({
      takesAnotherRowsId: 409,
      rowRecordsAnotherId: 409,
      identities: [
        ["acme/app", "2002"],
        ["acme/moved", "5005"],
      ],
    });
  });
});

async function probeCallers(
  harness: { server: ReturnType<typeof buildServer>; state: HarnessState },
  adaToken: string,
  repo: string,
) {
  const queriesStart = harness.state.ingestStateQueries;
  const mintsStart = harness.state.mintedInstallTokens.length;
  const person = await harness.server.inject({
    method: "GET",
    url: `/api/repos/${repo}/ingest-state?kind=specs`,
    headers: { authorization: `Bearer ${adaToken}` },
  });
  const service = await harness.server.inject({
    method: "GET",
    url: `/api/repos/${repo}/ingest-state?kind=specs`,
    headers: { authorization: "Bearer svc_admin_token" },
  });
  const floor = await requestFloorCredential(
    harness.server,
    `https://github.com/${repo}`,
  );

  return {
    personRefused: isClientRefusal(person.statusCode),
    serviceRefused: isClientRefusal(service.statusCode),
    floorRefused: isClientRefusal(floor.statusCode),
    ingestQueries: harness.state.ingestStateQueries - queriesStart,
    mintedTokens: harness.state.mintedInstallTokens.length - mintsStart,
  };
}

function isClientRefusal(status: number): boolean {
  return status === 401 || status === 403 || status === 409;
}

function minimalDelta() {
  return {
    kind: "specs",
    commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    base_commit: null,
    files: [],
  };
}

function requestFloorCredential(
  server: ReturnType<typeof buildServer>,
  repoUrl: string,
) {
  return server.inject({
    method: "POST",
    url: "/api/floor/git-credential",
    headers: { authorization: `Bearer ${FLOOR_SECRET}` },
    payload: { repoUrl, access: "write", runId: "run-1", visitId: "visit-1" },
  });
}

async function signIn(server: ReturnType<typeof buildServer>): Promise<string> {
  const loginRes = await server.inject({
    method: "GET",
    url: `/api/auth/login?return=${encodeURIComponent(`${UI_URL}/inbox`)}`,
  });
  const authUrl = new URL(String(loginRes.headers.location));
  const state = authUrl.searchParams.get("state") ?? "";
  const callbackRes = await server.inject({
    method: "GET",
    url: `/api/auth/callback?code=gh-code&state=${encodeURIComponent(state)}`,
  });
  const redirectUrl = new URL(String(callbackRes.headers.location));
  const code = redirectUrl.searchParams.get("code") ?? "";
  const redeemRes = await server.inject({
    method: "POST",
    url: "/api/auth/redeem",
    payload: { code },
  });

  return (redeemRes.result as { token: string }).token;
}

function configureTestEnv(): void {
  delete process.env.LORE_INGEST_TOKEN;
  process.env.LORE_API_URL = API_URL;
  process.env.LORE_INGEST_URL = API_URL;
  process.env.LORE_UI_URL = UI_URL;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.FLOOR_GIT_CREDENTIAL_TOKEN = FLOOR_SECRET;
  process.env.LORE_WEBHOOK_URL = `${FLOOR_URL}/webhooks/github`;
  process.env.LORE_WEBHOOK_SECRET = "webhook-secret";
  process.env.GITHUB_ORG = GITHUB_ORG;
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = APP_PRIVATE_KEY;
  process.env.GITHUB_APP_INSTALLATION_ID = INSTALLATION_ID;
  process.env.GITHUB_APP_CLIENT_ID = "Iv1.testclient";
  process.env.GITHUB_APP_CLIENT_SECRET = "app-client-secret";
  process.env.LORE_USER_TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
}

function repoRow(
  owner: string,
  name: string,
  githubId: string | null,
  ownerId: string | null,
): RepoRecord {
  return {
    id: randomUUID(),
    owner,
    name,
    full_name: `${owner}/${name}`,
    team: null,
    onboarded_at: FIXED_NOW,
    last_ingested_at: null,
    onboarding_pr_url: `https://github.com/${owner}/${name}/pull/1`,
    onboarding_pr_merged: true,
    settings: {},
    outcome_stats: {},
    github_id: githubId,
    owner_id: ownerId,
    default_branch: "main",
  };
}

function githubRepo(
  id: number,
  owner: string,
  name: string,
  ownerId: number,
): GithubRepoFixture {
  return {
    id,
    name,
    full_name: `${owner}/${name}`,
    owner: { id: ownerId, login: owner },
    default_branch: "main",
  };
}

interface HarnessSeed {
  repos: RepoRecord[];
  githubRepos: GithubRepoFixture[];
  userInstallationRepos: GithubRepoFixture[];
  serviceTokens?: Array<{ token: string; scopes: string[] }>;
  ciTokens?: Array<{ token: string; githubRepoId: string }>;
}

function createHarness(seed: HarnessSeed) {
  const apiTokens = buildSeedTokens(seed);
  const state: HarnessState = {
    repos: seed.repos,
    apiTokens,
    sessionTokens: [],
    handoffs: new Map(),
    githubReposByName: new Map(
      seed.githubRepos.map((r) => [r.full_name.toLowerCase(), r]),
    ),
    userInstallationRepos: seed.userInstallationRepos,
    mintedInstallTokens: [],
    ingestStateQueries: 0,
  };
  const pool = createFakePool(state);

  setPool(pool as never);
  globalThis.fetch = createFetchStub(state);

  return { server: buildServer(() => pool as never), state, pool };
}

function buildSeedTokens(seed: HarnessSeed): Array<Record<string, unknown>> {
  const svc = (seed.serviceTokens ?? []).map((entry) => ({
    id: randomUUID(),
    name: "service-test",
    token_hash: sha256(entry.token),
    scopes: entry.scopes,
    kind: "service",
    login: null,
    display_name: null,
    avatar_url: null,
    repos: [],
    github_id: null,
    github_repo_id: null,
    generation: null,
    created_at: FIXED_NOW,
    expires_at: null,
    revoked_at: null,
    repos_refreshed_at: FIXED_NOW,
  }));
  const ci = (seed.ciTokens ?? []).map((entry) => ({
    id: randomUUID(),
    name: "ci-test",
    token_hash: sha256(entry.token),
    scopes: [],
    kind: "ci",
    login: null,
    display_name: null,
    avatar_url: null,
    repos: [],
    github_id: null,
    github_repo_id: entry.githubRepoId,
    generation: null,
    created_at: FIXED_NOW,
    expires_at: null,
    revoked_at: null,
    repos_refreshed_at: FIXED_NOW,
  }));

  return [...svc, ...ci];
}

function sha256(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function createFetchStub(state: HarnessState): typeof fetch {
  return async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    const method = requestMethodOf(input, init);

    return routeStubFetch(state, url, method);
  };
}

function requestMethodOf(
  input: string | URL | Request,
  init: RequestInit | undefined,
): string {
  const fallback = input instanceof Request ? input.method : "GET";

  return (init?.method ?? fallback).toUpperCase();
}

function routeStubFetch(
  state: HarnessState,
  url: URL,
  method: string,
): Response {
  if (url.hostname === "github.com") {
    return handleGithubOAuthFetch(url.pathname);
  }

  if (url.hostname === "api.github.com") {
    return handleGithubFetch(state, url, method);
  }

  if (url.hostname === "floor.example.com") {
    return handleFloorFetch(url.pathname);
  }

  return new Response("not found", { status: 404 });
}

function handleGithubOAuthFetch(pathname: string): Response {
  if (pathname !== "/login/oauth/access_token") {
    return new Response("not found", { status: 404 });
  }

  return jsonResponse({
    access_token: USER_ACCESS_TOKEN,
    token_type: "bearer",
    expires_in: 28_800,
    refresh_token: USER_REFRESH_TOKEN,
    refresh_token_expires_in: 15_811_200,
  });
}

function handleGithubFetch(
  state: HarnessState,
  url: URL,
  method: string,
): Response {
  if (url.pathname === "/user") {
    return jsonResponse({
      id: 7,
      login: "ada",
      name: "Ada",
      avatar_url: "https://avatars.example/ada.png",
    });
  }

  if (
    url.pathname === `/orgs/${GITHUB_ORG}/memberships/ada` ||
    url.pathname === `/user/memberships/orgs/${GITHUB_ORG}`
  ) {
    return jsonResponse({ state: "active", role: "member" });
  }

  if (url.pathname === `/user/installations/${INSTALLATION_ID}/repositories`) {
    return jsonResponse({
      total_count: state.userInstallationRepos.length,
      repositories: state.userInstallationRepos,
    });
  }

  return handleGithubAppAndRepoFetch(state, url.pathname, method);
}

function handleGithubAppAndRepoFetch(
  state: HarnessState,
  rawPathname: string,
  method: string,
): Response {
  const pathname = decodeURIComponent(rawPathname);
  const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
    pathname,
  );

  if (tokenMatch && method === "POST") {
    state.mintedInstallTokens.push(tokenMatch[1]);

    return jsonResponse(
      {
        token: `ghs_inst_${tokenMatch[1]}_${state.mintedInstallTokens.length}`,
        expires_at: "2099-01-01T00:00:00Z",
      },
      201,
    );
  }

  const repoMatch = /^\/repos\/([^/]+\/[^/]+)$/.exec(pathname);

  if (repoMatch && method === "GET") {
    const found = state.githubReposByName.get(repoMatch[1].toLowerCase());

    return found
      ? jsonResponse(found)
      : jsonResponse({ message: "Not Found" }, 404);
  }

  return handleGithubOnboardWrites(pathname, method);
}

const GITHUB_ONBOARD_ROUTES: Array<{
  pattern: RegExp;
  method?: string;
  reply: () => Response;
}> = [
  {
    pattern: /^\/repos\/[^/]+\/[^/]+\/git\/ref\/heads\/main$/,
    reply: () => jsonResponse({ object: { sha: "abc123" } }),
  },
  {
    pattern: /^\/repos\/[^/]+\/[^/]+\/git\/refs$/,
    method: "POST",
    reply: () => jsonResponse({ ref: "refs/heads/lore/onboard/task-1" }, 201),
  },
  {
    pattern: /^\/repos\/[^/]+\/[^/]+\/actions\/secrets\/public-key$/,
    reply: () => jsonResponse({ key_id: "key-1", key: REPO_SECRET_PUBLIC_KEY }),
  },
  {
    pattern: /^\/repos\/[^/]+\/[^/]+\/actions\/secrets\/[^/]+$/,
    reply: () => new Response(null, { status: 204 }),
  },
  {
    pattern: /^\/repos\/[^/]+\/[^/]+\/actions\/variables$/,
    method: "POST",
    reply: () => new Response(null, { status: 201 }),
  },
  {
    pattern: /^\/repos\/[^/]+\/[^/]+\/hooks$/,
    method: "GET",
    reply: () => jsonResponse([]),
  },
  {
    pattern: /^\/repos\/[^/]+\/[^/]+\/hooks$/,
    method: "POST",
    reply: () => jsonResponse({ id: 77, active: true }, 201),
  },
  {
    pattern: /^\/repos\/[^/]+\/[^/]+\/hooks\/\d+\/pings$/,
    reply: () => new Response(null, { status: 204 }),
  },
];

function handleGithubOnboardWrites(pathname: string, method: string): Response {
  const matched = GITHUB_ONBOARD_ROUTES.find(
    (entry) =>
      entry.pattern.test(pathname) &&
      (!entry.method || entry.method === method),
  );

  return matched ? matched.reply() : new Response("not found", { status: 404 });
}

function handleFloorFetch(pathname: string): Response {
  if (pathname === "/blobs") {
    return jsonResponse({ hash: `sha256-${"a".repeat(64)}` }, 201);
  }

  if (pathname === "/assembly-lines/onboard/start") {
    return jsonResponse({ run: { id: "run-1" } }, 201);
  }

  if (pathname === "/assembly-runs/run-1") {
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

  if (pathname === "/station-runs/visit-1") {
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

  return new Response("not found", { status: 404 });
}

function createFakePool(state: HarnessState) {
  const pool = makePool();
  const run = async (rawSql: string, params: unknown[] = []) => {
    const result = executeSql(state, String(rawSql), params);

    return { ...result, rowCount: result.rows.length };
  };

  pool.connect.mockImplementation(async () => ({
    query: run,
    release: vi.fn(),
  }));
  pool.query.mockImplementation(run);

  return pool;
}

const SQL_ROUTES: Array<{
  matches: (sql: string, trimmed: string) => boolean;
  run: (
    state: HarnessState,
    sql: string,
    params: unknown[],
  ) => { rows: Array<Record<string, unknown>> };
}> = [
  {
    matches: (sql) => upgradedStations(sql) !== null,
    run: (_state, sql) => upgradedStations(sql) ?? { rows: [] },
  },
  {
    matches: (_sql, trimmed) =>
      trimmed === "BEGIN" || trimmed === "COMMIT" || trimmed === "ROLLBACK",
    run: () => ({ rows: [] }),
  },
  {
    matches: (sql) => sql.includes("lore.login_handoffs"),
    run: (state, sql, params) => handleHandoffSql(state, sql, params),
  },
  {
    matches: (sql, trimmed) =>
      sql.includes("pipeline.user_session_tokens") &&
      !trimmed.startsWith("UPDATE pipeline.api_tokens"),
    run: (state, sql, params) => handleSessionTokensSql(state, sql, params),
  },
  {
    matches: (sql) => sql.includes("pipeline.api_tokens"),
    run: (state, sql, params) => handleApiTokensSql(state, sql, params),
  },
  {
    matches: (sql) => sql.includes("pipeline.ingest_state"),
    run: (state) => {
      state.ingestStateQueries += 1;

      return { rows: [] };
    },
  },
  {
    matches: (sql) => sql.includes("lore.run_starts"),
    run: (state) => ({
      rows: [
        {
          start_kind: "schedule",
          actor_github_id: null,
          github_repo_id:
            state.repos.find((r) => r.github_id)?.github_id ?? "1",
        },
      ],
    }),
  },
  {
    matches: (_sql, trimmed) => trimmed.startsWith("UPDATE lore.repos"),
    run: (state, _sql, params) => recordRepoIdentity(state, params),
  },
  {
    matches: (sql) => sql.includes("lore.repos"),
    run: (state, sql, params) => handleReposSql(state, sql, params),
  },
  {
    matches: (sql) => sql.includes("pipeline.tasks"),
    run: (_state, sql) => handleTasksSql(sql),
  },
];

function executeSql(
  state: HarnessState,
  sql: string,
  params: unknown[],
): { rows: Array<Record<string, unknown>> } {
  const trimmed = sql.trim();
  const handler = SQL_ROUTES.find((entry) => entry.matches(sql, trimmed));

  return handler ? handler.run(state, sql, params) : { rows: [] };
}

function handleHandoffSql(state: HarnessState, sql: string, params: unknown[]) {
  if (sql.includes("INSERT INTO lore.login_handoffs")) {
    const cols = insertColumnsOf(sql, "lore.login_handoffs");
    const row = mapColumns(cols, params);

    state.handoffs.set(String(row.code_hash), row);

    return { rows: [] };
  }
  const row = state.handoffs.get(String(params[0]));

  if (!row || row.phase !== String(params[1])) {
    return { rows: [] };
  }
  state.handoffs.delete(String(params[0]));

  return {
    rows: [
      {
        returnUrl: row.return_url,
        grant: JSON.parse(String(row.grant_json)),
        encryptedTokens: row.encrypted_tokens,
        generation: row.generation ?? null,
        accessTokenExpiresAt: row.access_token_expires_at,
        refreshTokenExpiresAt: row.refresh_token_expires_at,
      },
    ],
  };
}

function handleSessionTokensSql(
  state: HarnessState,
  sql: string,
  params: unknown[],
) {
  if (sql.includes("INSERT INTO pipeline.user_session_tokens")) {
    const cols = insertColumnsOf(sql, "pipeline.user_session_tokens");

    state.sessionTokens.push(mapColumns(cols, params));

    return { rows: [] };
  }
  const row = state.sessionTokens.find((entry) => entry.token_id === params[0]);

  return {
    rows: row
      ? [
          {
            token_id: row.token_id,
            tokenId: row.token_id,
            encrypted_tokens: row.encrypted_tokens,
            encryptedTokens: row.encrypted_tokens,
            accessTokenExpiresAt: row.access_token_expires_at,
          },
        ]
      : [],
  };
}

function handleApiTokensSql(
  state: HarnessState,
  sql: string,
  params: unknown[],
) {
  if (!sql.includes("INSERT INTO pipeline.api_tokens")) {
    const row = state.apiTokens.find((entry) => entry.token_hash === params[0]);

    return { rows: row ? [projectTokenRow(state, row)] : [] };
  }

  return insertApiTokenRow(state, sql, params);
}

function insertApiTokenRow(
  state: HarnessState,
  sql: string,
  params: unknown[],
) {
  const cols = insertColumnsOf(sql, "pipeline.api_tokens");
  const stored: Record<string, unknown> = {
    ...mapColumns(cols, params),
    id: randomUUID(),
    created_at: FIXED_NOW,
    repos_refreshed_at: FIXED_NOW,
    revoked_at: null,
  };

  state.apiTokens.push(stored);

  return {
    rows: [
      {
        id: stored.id,
        name: stored.name,
        scopes: stored.scopes,
        created_at: FIXED_NOW.toISOString(),
      },
    ],
  };
}

function projectTokenRow(state: HarnessState, row: Record<string, unknown>) {
  const session = state.sessionTokens.find((e) => e.token_id === row.id);
  const encryptedTokens = session?.encrypted_tokens ?? null;

  return {
    ...row,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    githubRepoId: row.github_repo_id,
    reposRefreshedAt: row.repos_refreshed_at ?? row.created_at,
    encryptedTokens,
    encrypted_tokens: encryptedTokens,
    startedAt: row.created_at,
    expiresAt: row.expires_at ?? null,
    repoIds: row.repo_ids,
    githubRepoIds: row.github_repo_ids,
  };
}

function handleTasksSql(sql: string) {
  if (sql.includes("INSERT INTO pipeline.tasks")) {
    return {
      rows: [
        {
          id: "task-1",
          task_type: "onboard",
          status: "pending",
          priority: "normal",
          created_at: FIXED_NOW.toISOString(),
        },
      ],
    };
  }

  return sql.includes("UPDATE pipeline.tasks")
    ? { rows: [{ id: "task-1" }] }
    : { rows: [] };
}

function handleReposSql(state: HarnessState, sql: string, params: unknown[]) {
  if (sql.includes("INSERT INTO lore.repos")) {
    return insertRepoRow(state, sql, params);
  }

  const matched = filterRepoRows(state.repos, sql, params);
  const lowerSql = sql.toLowerCase();

  if (lowerSql.includes("count(*)::int as total")) {
    return { rows: [{ total: matched.length }] };
  }

  if (lowerSql.includes("from lore.repos") && !lowerSql.includes("limit $1")) {
    return lowerSql.includes("count(*)")
      ? { rows: [{ count: matched.length }] }
      : { rows: matched.map((r) => withRepoCounts(state.repos, r)) };
  }

  return { rows: matched.map((r) => withRepoCounts(state.repos, r)) };
}

function insertRepoRow(state: HarnessState, sql: string, params: unknown[]) {
  const cols = insertColumnsOf(sql, "lore.repos");
  const mapped = mapColumns(cols, params);
  const fullName = String(mapped.full_name);
  const existing = state.repos.find(
    (r) => r.full_name.toLowerCase() === fullName.toLowerCase(),
  );

  if (existing) {
    return upsertExistingRepo(existing, mapped);
  }
  const added: RepoRecord = {
    id: randomUUID(),
    owner: String(mapped.owner),
    name: String(mapped.name),
    full_name: fullName,
    team: null,
    onboarded_at: FIXED_NOW,
    last_ingested_at: null,
    onboarding_pr_url: null,
    onboarding_pr_merged: false,
    settings: {},
    outcome_stats: {},
    github_id: (mapped.github_id as string | null | undefined) ?? null,
    owner_id: (mapped.owner_id as string | null | undefined) ?? null,
    default_branch: "main",
  };

  state.repos.push(added);

  return { rows: [{ id: added.id }] };
}

function upsertExistingRepo(
  existing: RepoRecord,
  mapped: Record<string, unknown>,
) {
  const githubId = nullableText(mapped.github_id);

  if (idsClash(existing.github_id, githubId)) {
    return { rows: [] };
  }
  existing.github_id ??= githubId;
  existing.owner_id ??= nullableText(mapped.owner_id);

  return { rows: [{ id: existing.id }] };
}

function nullableText(value: unknown): string | null {
  return (value as string | null | undefined) ?? null;
}

function idsClash(recorded: string | null, answered: string | null): boolean {
  return recorded !== null && answered !== null && recorded !== answered;
}

function recordRepoIdentity(state: HarnessState, params: unknown[]) {
  const [fullName, githubId, ownerId] = params.map(String);
  const heldElsewhere = state.repos.some(
    (r) => r.github_id === githubId && r.full_name !== fullName,
  );
  const row = state.repos.find((r) => r.full_name === fullName);

  if (!row || heldElsewhere) {
    return { rows: [] };
  }
  row.github_id ??= githubId;
  row.owner_id ??= ownerId;

  return { rows: [{ id: row.id }] };
}

const REPO_IDENTITY_FILTERS: Array<{
  sql: string;
  filter: (repos: RepoRecord[], params: unknown[]) => RepoRecord[];
}> = [
  {
    sql: "where lower(settings->>'public_mirror') = lower($1)",
    filter: () => [],
  },
  {
    sql: "github_id is null or owner_id is null",
    filter: (repos) =>
      repos.filter((r) => r.github_id === null || r.owner_id === null),
  },
  {
    sql: "or lower(full_name) = any($2",
    filter: (repos, params) => filterByIdsOrNames(repos, params),
  },
];

function filterRepoRows(
  repos: RepoRecord[],
  sql: string,
  params: unknown[],
): RepoRecord[] {
  const lowerSql = sql.toLowerCase();

  const identityFilter = REPO_IDENTITY_FILTERS.find((entry) =>
    lowerSql.includes(entry.sql),
  );

  if (identityFilter) {
    return identityFilter.filter(repos, params);
  }

  if (matchesByNameQuery(lowerSql)) {
    const target = String(params[0] ?? "").toLowerCase();

    return repos.filter((r) => r.full_name.toLowerCase() === target);
  }

  if (lowerSql.includes("github_id = $1")) {
    return filterByGithubId(repos, params);
  }

  const anyMatch = /any\(\$(\d+)/.exec(lowerSql);

  return anyMatch
    ? filterByAnyList(repos, lowerSql, params, anyMatch[1])
    : repos;
}

function matchesByNameQuery(lowerSql: string): boolean {
  return (
    lowerSql.includes("lower(full_name) = lower($1)") ||
    lowerSql.includes("lower(r.full_name) = lower($1)") ||
    lowerSql.includes("full_name = $1")
  );
}

function filterByGithubId(
  repos: RepoRecord[],
  params: unknown[],
): RepoRecord[] {
  const targetId = String(params[0] ?? "");
  const excluded = params[1] ? String(params[1]).toLowerCase() : null;

  return repos.filter(
    (r) =>
      r.github_id === targetId &&
      (!excluded || r.full_name.toLowerCase() !== excluded),
  );
}

function filterByIdsOrNames(
  repos: RepoRecord[],
  params: unknown[],
): RepoRecord[] {
  const [ids, names] = params.map((list) =>
    Array.isArray(list) ? list.map(String) : [],
  );

  return repos.filter(
    (r) =>
      (r.github_id !== null && ids.includes(r.github_id)) ||
      names.includes(r.full_name.toLowerCase()),
  );
}

function filterByAnyList(
  repos: RepoRecord[],
  lowerSql: string,
  params: unknown[],
  paramIndex: string,
): RepoRecord[] {
  const allowed = params[Number(paramIndex) - 1];
  const list = Array.isArray(allowed) ? allowed.map(String) : [];

  if (/github_id\s*=\s*any\(/i.test(lowerSql)) {
    return repos.filter(
      (r) => r.github_id !== null && list.includes(r.github_id),
    );
  }
  const lowerList = list.map((v) => v.toLowerCase());

  return repos.filter((r) => lowerList.includes(r.full_name.toLowerCase()));
}

function withRepoCounts(repos: RepoRecord[], row: RepoRecord) {
  const idCount =
    row.github_id === null
      ? 0
      : repos.filter((r) => r.github_id === row.github_id).length;

  return {
    ...row,
    task_count: 0,
    active_agents: 0,
    id_count: idCount,
    duplicate_count: idCount,
  };
}

function insertColumnsOf(sql: string, tableName: string): string[] {
  const escaped = tableName.replace(".", "\\.");
  const match = new RegExp(
    `INSERT INTO\\s+${escaped}\\s*\\(([^)]+)\\)`,
    "i",
  ).exec(sql);

  return (match?.[1] ?? "").split(",").map((col) => col.trim());
}

function mapColumns(
  columns: string[],
  params: unknown[],
): Record<string, unknown> {
  const record: Record<string, unknown> = {};

  columns.forEach((col, index) => {
    record[col] = params[index];
  });

  return record;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
