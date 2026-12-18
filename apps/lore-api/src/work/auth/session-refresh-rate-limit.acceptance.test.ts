import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { fetchInstallationRepos } from "../../outbound/github-user-client.js";
import { connectedInstallationRepos } from "./connected-installation-repos.js";
import { makerStillMember } from "./maker-membership.js";
import {
  REPOS_MAX_AGE_MS,
  refreshedRepos,
  refreshedSession,
  repoListDueForRefresh,
} from "./session-repo-refresh.js";
import { encryptTokenPair } from "./token-cipher.js";

const APP_PRIVATE_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

const STALE_NOW = 6 * 60_000;

function installationRow(id: string, login: string) {
  return {
    installation_id: id,
    account_login: login,
    account_type: "Organization",
    repository_selection: "all",
    suspended_at: null as Date | null,
    installed_at: new Date("2026-01-01T00:00:00Z"),
    updated_at: new Date("2026-01-01T00:00:00Z"),
  };
}

function transactionalPool(installationRows: unknown[]) {
  const run = async (sql: string) =>
    sql.includes("github_installations")
      ? { rows: installationRows }
      : { rows: [] };
  const client = { query: vi.fn(run), release: vi.fn() };

  return {
    query: vi.fn(run),
    connect: vi.fn(async () => client),
  } as unknown as Pool;
}

function orgNames(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `org-${String(index + 1).padStart(2, "0")}`,
  );
}

function installationIdFromUrl(url: string): string {
  const match = /\/user\/installations\/([^/]+)\/repositories/.exec(url);

  return match?.[1] ?? "";
}

describe("Multi-organization session refresh rate-limit budgeting (FR-563)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("caps concurrent GitHub repository reads across many connected organizations", async () => {
    const orgs = orgNames(12);

    vi.stubEnv("GITHUB_ORGS", orgs.join(","));
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
    const rows = orgs.map((org, index) =>
      installationRow(String(101 + index), org),
    );
    const pool = transactionalPool(rows);
    let inFlight = 0;
    let peakConcurrency = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        const id = installationIdFromUrl(url);
        const orgIndex = Number(id) - 101;
        const org = orgs[orgIndex];

        inFlight += 1;
        peakConcurrency = Math.max(peakConcurrency, inFlight);
        await new Promise<void>((resolve) => setImmediate(resolve));
        inFlight -= 1;

        return Response.json({
          repositories: [
            {
              id: 1000 + orgIndex,
              full_name: `${org}/repo`,
              owner: { login: org },
            },
          ],
        });
      }),
    );

    const repos = await connectedInstallationRepos(
      pool,
      "ghu_x",
      fetchInstallationRepos,
    );

    expect({
      repos: repos.map((repo) => repo.full_name).sort(),
      boundedConcurrency: peakConcurrency >= 1 && peakConcurrency < orgs.length,
    }).toEqual({
      repos: orgs.map((org) => `${org}/repo`),
      boundedConcurrency: true,
    });
  });

  it("stops paging and fails closed when GitHub reports x-ratelimit-remaining 0 before the last page", async () => {
    vi.stubEnv("GITHUB_ORGS", "acme");
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
    const pool = transactionalPool([installationRow("101", "acme")]);
    const requestedUrls: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();

        requestedUrls.push(url);

        if (url.includes("page=2")) {
          return Response.json({
            repositories: [
              { id: 2, full_name: "acme/two", owner: { login: "acme" } },
            ],
          });
        }

        return Response.json(
          {
            repositories: [
              { id: 1, full_name: "acme/one", owner: { login: "acme" } },
            ],
          },
          {
            headers: {
              link: '<https://api.github.com/user/installations/101/repositories?per_page=100&page=2>; rel="next"',
              "x-ratelimit-remaining": "0",
            },
          },
        );
      }),
    );

    await expect(
      connectedInstallationRepos(pool, "ghu_x", fetchInstallationRepos),
    ).rejects.toThrow(/rate/i);
    expect(requestedUrls).toEqual([
      "https://api.github.com/user/installations/101/repositories?per_page=100",
    ]);
  });

  it("stops calling further organizations without retrying when GitHub answers 429 with Retry-After and x-ratelimit-remaining 0", async () => {
    const orgs = orgNames(12);

    vi.stubEnv("GITHUB_ORGS", orgs.join(","));
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
    const rows = orgs.map((org, index) =>
      installationRow(String(101 + index), org),
    );
    const pool = transactionalPool(rows);
    const calledInstallations: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        const id = installationIdFromUrl(url);

        calledInstallations.push(id);

        if (id === "101") {
          return Response.json(
            { message: "API rate limit exceeded" },
            {
              status: 429,
              headers: {
                "x-ratelimit-remaining": "0",
                "retry-after": "60",
              },
            },
          );
        }
        await new Promise<void>((resolve) => setImmediate(resolve));

        return Response.json({
          repositories: [
            {
              id: Number(id),
              full_name: `${orgs[Number(id) - 101]}/repo`,
              owner: { login: orgs[Number(id) - 101] },
            },
          ],
        });
      }),
    );

    await expect(
      connectedInstallationRepos(pool, "ghu_x", fetchInstallationRepos),
    ).rejects.toThrow(/429|rate/i);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect({
      haltedBeforeAllOrgs: calledInstallations.length < orgs.length,
      noRetries:
        new Set(calledInstallations).size === calledInstallations.length,
    }).toEqual({
      haltedBeforeAllOrgs: true,
      noRetries: true,
    });
  });

  it("asks GitHub membership at most once per connected organization during concurrent refresh checks", async () => {
    vi.stubEnv("GITHUB_ORG", "acme");
    vi.stubEnv("GITHUB_ORGS", "acme,globex");
    vi.stubEnv("GITHUB_APP_ID", "999");
    vi.stubEnv("GITHUB_APP_PRIVATE_KEY", APP_PRIVATE_KEY);
    vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    const pool = transactionalPool([
      installationRow("101", "acme"),
      installationRow("202", "globex"),
    ]);
    const membershipPaths: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          typeof input === "string" ? input : input.toString(),
        );
        const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
          url.pathname,
        );

        if (tokenMatch) {
          return Response.json({
            token: `ghs_inst_${tokenMatch[1]}`,
            expires_at: "2099-01-01T00:00:00Z",
          });
        }
        membershipPaths.push(url.pathname);
        await new Promise<void>((resolve) => setImmediate(resolve));

        return url.pathname === "/orgs/globex/memberships/dana"
          ? Response.json({ state: "active", role: "member" })
          : Response.json({ message: "Not Found" }, { status: 404 });
      }),
    );

    const staleMaker = {
      githubId: 7,
      login: "dana",
      answeredAt: new Date(0),
    };
    const results = await Promise.all([
      makerStillMember(pool, staleMaker, undefined, STALE_NOW),
      makerStillMember(pool, staleMaker, undefined, STALE_NOW),
    ]);

    expect({
      results,
      membershipPaths: [...membershipPaths].sort(),
    }).toEqual({
      results: [true, true],
      membershipPaths: [
        "/orgs/acme/memberships/dana",
        "/orgs/globex/memberships/dana",
      ],
    });
  });
});

describe("Shared membership lookup within a refresh refuses on faults and is never reused once settled (FR-563)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("refuses every concurrent checker with a 502 and neither admits nor revokes when the shared lookup faults", async () => {
    stubMultiOrgAppEnv();
    const { pool, statements } = recordingPool([
      installationRow("101", "acme"),
      installationRow("202", "globex"),
    ]);
    const asked: string[] = [];

    vi.stubGlobal(
      "fetch",
      membershipFetch(asked, async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));

        return Response.json({ message: "Forbidden" }, { status: 403 });
      }),
    );

    const results = await Promise.allSettled([
      makerStillMember(pool, danaMaker, undefined, STALE_NOW),
      makerStillMember(pool, danaMaker, undefined, STALE_NOW),
    ]);

    expect({
      statuses: results.map((result) =>
        result.status === "rejected"
          ? (result.reason as { output?: { statusCode?: number } }).output
              ?.statusCode
          : "admitted",
      ),
      revoked: statements.some((sql) => sql.includes("revoked_at")),
      stamped: statements.some((sql) => sql.includes("membership_checked_at")),
      asked,
    }).toEqual({
      statuses: [502, 502],
      revoked: false,
      stamped: false,
      asked: ["/orgs/acme/memberships/dana"],
    });
  });

  it("asks GitHub again on the next refresh once a shared answer settled, and revokes a person removed in between", async () => {
    stubMultiOrgAppEnv();
    const { pool, statements } = recordingPool([
      installationRow("101", "acme"),
      installationRow("202", "globex"),
    ]);
    const firstAsked: string[] = [];

    vi.stubGlobal(
      "fetch",
      membershipFetch(firstAsked, async (path) =>
        path === "/orgs/globex/memberships/dana"
          ? Response.json({ state: "active", role: "member" })
          : Response.json({ message: "Not Found" }, { status: 404 }),
      ),
    );
    const first = await makerStillMember(pool, danaMaker, undefined, STALE_NOW);
    const secondAsked: string[] = [];

    vi.stubGlobal(
      "fetch",
      membershipFetch(secondAsked, async () =>
        Response.json({ message: "Not Found" }, { status: 404 }),
      ),
    );
    const second = await makerStillMember(
      pool,
      danaMaker,
      undefined,
      STALE_NOW,
    );

    expect({
      first,
      second,
      secondAsked,
      revoked: statements.some((sql) => sql.includes("revoked_at")),
    }).toEqual({
      first: true,
      second: false,
      secondAsked: [
        "/orgs/acme/memberships/dana",
        "/orgs/globex/memberships/dana",
      ],
      revoked: true,
    });
  });
});

describe("Five-minute session refresh across connected organizations (FR-563)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("keeps stored repositories before REPOS_MAX_AGE_MS, then refreshes repositories and membership across all connected organizations within the five-minute window", async () => {
    const baseNowMs = startSessionClock();
    const orgs = orgNames(12);
    const harness = multiOrgSessionHarness(orgs);

    vi.setSystemTime(baseNowMs + REPOS_MAX_AGE_MS - 1);
    const dueBefore = repoListDueForRefresh(harness.session());
    const memberBefore = await makerStillMember(harness.pool, harness.maker());
    const kept = await refreshedSession(harness.pool, harness.session(), KEPT);
    const before = [dueBefore, memberBefore, kept.repos, harness.githubCalls()];

    expect(before).toEqual([false, true, ["org-01/kept"], 0]);

    vi.setSystemTime(baseNowMs + REPOS_MAX_AGE_MS);
    const [startedAt, wallStartedAt] = [Date.now(), performance.now()];
    const dueAtWindow = repoListDueForRefresh(harness.session());
    const memberNow = await makerStillMember(harness.pool, harness.maker());
    const fresh = await refreshedSession(harness.pool, harness.session(), KEPT);
    const elapsedMs = Date.now() - startedAt;
    const expectedRepos = orgs.map((org) => `${org}/repo`);

    expect({
      atWindow: [
        dueAtWindow,
        memberNow,
        elapsedMs > 0 && elapsedMs < REPOS_MAX_AGE_MS,
        performance.now() - wallStartedAt < REPOS_MAX_AGE_MS,
      ],
      repos: [fresh.repos, harness.storedRepos()],
      budget: [harness.boundedRepoConcurrency(), harness.membershipOrgs()],
      dueAfter: repoListDueForRefresh(harness.session()),
    }).toEqual({
      atWindow: [true, true, true, true],
      repos: [expectedRepos, expectedRepos],
      budget: [true, orgs],
      dueAfter: false,
    });
  });

  it("refreshes repository names via refreshedRepos at REPOS_MAX_AGE_MS within the five-minute window and fails closed with 503 when rate-limited", async () => {
    const baseNowMs = startSessionClock();
    const harness = multiOrgSessionHarness(["acme", "globex"], "acme");
    const { pool } = harness;

    vi.setSystemTime(baseNowMs + REPOS_MAX_AGE_MS);
    await expect(
      refreshedRepos(pool, harness.session(), ["acme/kept"]),
    ).rejects.toMatchObject({ output: { statusCode: 503 } });
    expect([
      harness.storedRepos(),
      repoListDueForRefresh(harness.session()),
    ]).toEqual([["acme/kept"], true]);

    harness.clearRateLimit();
    const [startedAt, wallStartedAt] = [Date.now(), performance.now()];
    const repos = await refreshedRepos(pool, harness.session(), ["acme/kept"]);
    const elapsedMs = Date.now() - startedAt;

    expect({
      repos,
      storedRepos: harness.storedRepos(),
      withinWindow: [
        elapsedMs > 0 && elapsedMs < REPOS_MAX_AGE_MS,
        performance.now() - wallStartedAt < REPOS_MAX_AGE_MS,
      ],
      dueAfter: repoListDueForRefresh(harness.session()),
    }).toEqual({
      repos: ["acme/repo", "globex/repo"],
      storedRepos: ["acme/repo", "globex/repo"],
      withinWindow: [true, true],
      dueAfter: false,
    });
  });
});

const SESSION_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
const SIMULATED_GITHUB_LATENCY_MS = 1;
const KEPT = { repos: ["org-01/kept"], repoIds: ["1"] };

function startSessionClock(): number {
  const baseNowMs = Date.now() - REPOS_MAX_AGE_MS;

  vi.useFakeTimers({ now: baseNowMs, toFake: ["Date"] });

  return baseNowMs;
}

const danaMaker = {
  githubId: 7,
  login: "dana",
  answeredAt: new Date(0),
};

function stubMultiOrgAppEnv(): void {
  vi.stubEnv("GITHUB_ORG", "acme");
  vi.stubEnv("GITHUB_ORGS", "acme,globex");
  vi.stubEnv("GITHUB_APP_ID", "999");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", APP_PRIVATE_KEY);
  vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
  vi.stubEnv("GITHUB_TOKEN", "");
}

function recordingPool(installationRows: unknown[]) {
  const statements: string[] = [];
  const run = async (sql: string) => {
    statements.push(sql.trim());

    return sql.includes("github_installations")
      ? { rows: installationRows }
      : { rows: [] };
  };
  const client = { query: vi.fn(run), release: vi.fn() };

  return {
    statements,
    pool: {
      query: vi.fn(run),
      connect: vi.fn(async () => client),
    } as unknown as Pool,
  };
}

function membershipFetch(
  asked: string[],
  answer: (path: string) => Promise<Response>,
) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const tokenMatch = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(
      url.pathname,
    );

    if (tokenMatch) {
      return Response.json({
        token: `ghs_inst_${tokenMatch[1]}`,
        expires_at: "2099-01-01T00:00:00Z",
      });
    }
    asked.push(url.pathname);

    return answer(url.pathname);
  });
}

function multiOrgSessionHarness(orgs: string[], initialRateLimitedOrg = "") {
  stubSessionRefreshEnv(orgs);
  const sealed = encryptTokenPair(
    {
      accessToken: "ghu_dana",
      refreshToken: "ghr_dana",
      expiresIn: 28_800,
      refreshTokenExpiresIn: 15_897_600,
    },
    SESSION_TOKEN_KEY,
  );
  const database = sessionRefreshPool(orgs, sealed);
  const network = installMultiOrgFetch(orgs, initialRateLimitedOrg);
  const currentSession = () => ({
    id: "session-1",
    reposRefreshedAt: database.reposRefreshedAt(),
    encryptedTokens: sealed,
  });

  return {
    pool: database.pool,
    session: currentSession,
    maker: () => ({
      githubId: 7,
      login: "dana",
      answeredAt: database.answeredAt(),
      listRefreshDue: repoListDueForRefresh(currentSession()),
    }),
    storedRepos: database.storedRepos,
    githubCalls: network.calls,
    membershipOrgs: network.membershipOrgs,
    boundedRepoConcurrency: () =>
      network.peakRepoConcurrency() >= 1 && network.peakRepoConcurrency() <= 4,
    clearRateLimit: network.clearRateLimit,
  };
}

function stubSessionRefreshEnv(orgs: string[]): void {
  vi.stubEnv("GITHUB_ORG", orgs[0]);
  vi.stubEnv("GITHUB_ORGS", orgs.join(","));
  vi.stubEnv("GITHUB_APP_ID", "999");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", APP_PRIVATE_KEY);
  vi.stubEnv("GITHUB_APP_INSTALLATION_ID", "");
  vi.stubEnv("GITHUB_TOKEN", "");
  vi.stubEnv("LORE_USER_TOKEN_ENCRYPTION_KEY", SESSION_TOKEN_KEY);
  vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv1.client");
  vi.stubEnv("GITHUB_APP_CLIENT_SECRET", "client-secret");
}

function sessionRefreshPool(orgs: string[], encryptedTokens: string) {
  const installationRows = orgs.map((org, index) =>
    installationRow(String(101 + index), org),
  );
  const storedToken = {
    encryptedTokens,
    accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
    refreshTokenExpiresAt: null,
    refreshingUntil: null,
  };
  const state = {
    refreshedAt: new Date(Date.now()),
    checkedAt: new Date(Date.now()),
    repos: [`${orgs[0]}/kept`],
  };
  const run = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("github_installations")) {
      return { rows: installationRows };
    }

    if (sql.includes("user_session_tokens")) {
      return { rows: [storedToken] };
    }

    applySessionTokenMutation(sql, params, state);

    return { rows: [] };
  };
  const client = { query: vi.fn(run), release: vi.fn() };

  return {
    pool: {
      query: vi.fn(run),
      connect: vi.fn(async () => client),
    } as unknown as Pool,
    reposRefreshedAt: () => state.refreshedAt,
    answeredAt: () => state.checkedAt,
    storedRepos: () => state.repos,
  };
}

function applySessionTokenMutation(
  sql: string,
  params: unknown[],
  state: { refreshedAt: Date; checkedAt: Date; repos: string[] },
): void {
  if (sql.includes("membership_checked_at")) {
    state.checkedAt = new Date(Date.now());
  }

  if (sql.includes("repos_refreshed_at")) {
    state.repos = params[1] as string[];
    state.refreshedAt = new Date(Date.now());
  }
}

function installMultiOrgFetch(orgs: string[], initialRateLimitedOrg: string) {
  let calls = 0;
  let inFlight = 0;
  let peak = 0;
  let rateLimitedOrg = initialRateLimitedOrg;
  const askedOrgs: string[] = [];

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input.toString());

      calls += 1;
      vi.setSystemTime(Date.now() + SIMULATED_GITHUB_LATENCY_MS);
      const tokenResponse = installationTokenResponse(url.pathname);

      if (tokenResponse) {
        return tokenResponse;
      }
      const membershipOrg = membershipOrgFromPath(url.pathname);

      if (membershipOrg) {
        askedOrgs.push(membershipOrg);
        await new Promise<void>((resolve) => setImmediate(resolve));

        return membershipAnswerForOrg(membershipOrg, orgs.at(-1));
      }
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((resolve) => setImmediate(resolve));
      inFlight -= 1;

      return installationReposAnswer(orgs, url.href, rateLimitedOrg);
    }),
  );

  return {
    calls: () => calls,
    membershipOrgs: () => [...askedOrgs],
    peakRepoConcurrency: () => peak,
    clearRateLimit: () => {
      rateLimitedOrg = "";
    },
  };
}

function installationTokenResponse(pathname: string): Response | null {
  const match = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(pathname);

  if (!match) {
    return null;
  }

  return Response.json({
    token: `ghs_inst_${match[1]}`,
    expires_at: "2099-01-01T00:00:00Z",
  });
}

function membershipOrgFromPath(pathname: string): string | null {
  const match = /^\/orgs\/([^/]+)\/memberships\/dana$/.exec(pathname);

  return match ? match[1] : null;
}

function membershipAnswerForOrg(
  org: string,
  activeOrg: string | undefined,
): Response {
  if (org === activeOrg) {
    return Response.json({ state: "active", role: "member" });
  }

  return Response.json({ message: "Not Found" }, { status: 404 });
}

function installationReposAnswer(
  orgs: string[],
  href: string,
  rateLimitedOrg: string,
): Response {
  const orgIndex = Number(installationIdFromUrl(href)) - 101;
  const org = orgs[orgIndex];

  if (org === rateLimitedOrg) {
    return Response.json(
      { message: "API rate limit exceeded" },
      {
        status: 429,
        headers: { "x-ratelimit-remaining": "0", "retry-after": "60" },
      },
    );
  }

  return Response.json({
    repositories: [
      {
        id: 1000 + orgIndex,
        full_name: `${org}/repo`,
        owner: { login: org },
      },
    ],
  });
}
