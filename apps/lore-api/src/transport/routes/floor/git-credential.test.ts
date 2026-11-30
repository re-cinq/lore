import { generateKeyPairSync } from "node:crypto";
import Hapi from "@hapi/hapi";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import {
  cameThroughProxy,
  configuredTokens,
  floorGitCredentialRoute,
  handleFloorGitCredential,
  isOnboarded,
  podPermissions,
  repoOfUrl,
  type GitCredentialMint,
} from "./git-credential.js";

const TOKEN = "floor-shared-token";

const ONBOARDED = ["re-cinq/lore"];

async function ask(
  bearer: string,
  repoUrl: string,
  tokens: string[] = [TOKEN],
  access: "read" | "write" = "write",
) {
  const minted: string[] = [];
  const audited: GitCredentialMint[] = [];
  const result = await handleFloorGitCredential(
    {
      tokens,
      mint: async (repo) => {
        minted.push(repo);

        return "ghs_fresh";
      },
      isOnboarded: async (repo) => ONBOARDED.includes(repo),
      audit: async (mint) => {
        audited.push(mint);
      },
    },
    bearer,
    { repoUrl, access, runId: "run-1", visitId: "visit-1" },
  );

  return { result, minted, audited };
}

describe("handleFloorGitCredential", () => {
  it("answers 200 with the x-access-token pair minted for re-cinq/lore on a write request", async () => {
    expect(await ask(TOKEN, "https://github.com/re-cinq/lore")).toEqual({
      result: {
        code: 200,
        body: { username: "x-access-token", password: "ghs_fresh" },
      },
      minted: ["re-cinq/lore"],
      audited: [{ repo: "re-cinq/lore", access: "write", actor: "floor" }],
    });
  });

  it("answers 200 for the next token while the current one is still accepted during a rotation", async () => {
    expect(
      (
        await ask("next-token", "https://github.com/re-cinq/lore", [
          TOKEN,
          "next-token",
        ])
      ).result.code,
    ).toBe(200);
  });

  it("audits a read mint for re-cinq/lore as actor floor, never the shared bearer", async () => {
    const { audited } = await ask(
      TOKEN,
      "https://github.com/re-cinq/lore",
      [TOKEN],
      "read",
    );

    expect(audited).toEqual([
      { repo: "re-cinq/lore", access: "read", actor: "floor" },
    ]);
  });

  it("answers 403 and mints nothing for other/repo, which is not in lore.repos", async () => {
    expect(await ask(TOKEN, "https://github.com/other/repo")).toEqual({
      result: { code: 403, body: { error: "repo-not-onboarded" } },
      minted: [],
      audited: [],
    });
  });

  it("answers 401 and mints nothing for the wrong bearer", async () => {
    expect(await ask("wrong", "https://github.com/re-cinq/lore")).toEqual({
      result: { code: 401, body: { error: "bad-token" } },
      minted: [],
      audited: [],
    });
  });

  it("answers 401 and mints nothing for an empty bearer", async () => {
    expect(await ask("", "https://github.com/re-cinq/lore")).toEqual({
      result: { code: 401, body: { error: "bad-token" } },
      minted: [],
      audited: [],
    });
  });

  it("answers 503 and mints nothing when no token is configured", async () => {
    expect(await ask(TOKEN, "https://github.com/re-cinq/lore", [])).toEqual({
      result: { code: 503, body: { error: "not-configured" } },
      minted: [],
      audited: [],
    });
  });

  it("answers 400 and mints nothing for https://gitlab.com/a/b", async () => {
    expect(await ask(TOKEN, "https://gitlab.com/a/b")).toEqual({
      result: { code: 400, body: { error: "not-a-github-repo-url" } },
      minted: [],
      audited: [],
    });
  });
});

describe("isOnboarded", () => {
  it("asks lore.repos for re-cinq/otto regardless of letter case, since the pod names the repo in lowercase and the row keeps GitHub's spelling", async () => {
    const asked: { text: string; values: unknown[] }[] = [];
    const pool = {
      query: async (text: string, values: unknown[]) => {
        asked.push({ text, values });

        return { rowCount: 1 };
      },
    } as unknown as Pool;

    expect(await isOnboarded(pool, "re-cinq/otto")).toBe(true);
    expect(asked).toEqual([
      {
        text: expect.stringContaining("LOWER($1) AND NOT EXISTS"),
        values: ["re-cinq/otto"],
      },
    ]);
  });

  it("answers false for a repo no row matches", async () => {
    const pool = {
      query: async () => ({ rowCount: 0 }),
    } as unknown as Pool;

    expect(await isOnboarded(pool, "other/repo")).toBe(false);
  });
});

describe("repoOfUrl", () => {
  it("returns re-cinq/lore for https://github.com/re-cinq/lore.git", () => {
    expect(repoOfUrl("https://github.com/re-cinq/lore.git")).toBe(
      "re-cinq/lore",
    );
  });

  it("returns re-cinq/lore for https://github.com/re-cinq/lore/ with a trailing slash", () => {
    expect(repoOfUrl("https://github.com/re-cinq/lore/")).toBe("re-cinq/lore");
  });

  it("returns null for https://github.com.evil.io/a/b", () => {
    expect(repoOfUrl("https://github.com.evil.io/a/b")).toBeNull();
  });
});

describe("configuredTokens", () => {
  it("drops the newline a piped secret ends with", () => {
    expect(configuredTokens("abc123\n")).toEqual(["abc123"]);
  });

  it("reads an empty secret as no token configured", () => {
    expect(configuredTokens("\n")).toEqual([]);
  });

  it("reads 'current, next' as the two tokens a rotation accepts", () => {
    expect(configuredTokens("current, next")).toEqual(["current", "next"]);
  });
});

describe("podPermissions", () => {
  it("narrows a read token to contents:read and metadata:read", () => {
    expect(podPermissions("read")).toEqual({
      contents: "read",
      metadata: "read",
    });
  });

  it("gives a write token contents, pull requests, issues and workflows, and no secrets, hooks or checks", () => {
    expect(podPermissions("write")).toEqual({
      contents: "write",
      pull_requests: "write",
      issues: "write",
      workflows: "write",
      metadata: "read",
    });
  });
});

describe("repoOfUrl on host ghe.example.com", () => {
  it("returns re-cinq/lore for https://ghe.example.com/re-cinq/lore.git", () => {
    expect(
      repoOfUrl("https://ghe.example.com/re-cinq/lore.git", "ghe.example.com"),
    ).toBe("re-cinq/lore");
  });

  it("returns null for https://github.com/re-cinq/lore, a repository on another host", () => {
    expect(
      repoOfUrl("https://github.com/re-cinq/lore", "ghe.example.com"),
    ).toBeNull();
  });

  it("returns null for https://ghe.example.com.evil.io/a/b", () => {
    expect(
      repoOfUrl("https://ghe.example.com.evil.io/a/b", "ghe.example.com"),
    ).toBeNull();
  });
});

describe("cameThroughProxy", () => {
  it("reads x-forwarded-for, x-real-ip and forwarded each as a request that came through a proxy", () => {
    expect(
      [
        { "x-forwarded-for": "203.0.113.7" },
        { "x-real-ip": "203.0.113.7" },
        { forwarded: "for=203.0.113.7" },
      ].map(cameThroughProxy),
    ).toEqual([true, true, true]);
  });

  it("reads the floor's own call with only authorization and content-type as one from inside the cluster", () => {
    expect(
      cameThroughProxy({
        authorization: "Bearer floor-shared-token",
        "content-type": "application/json",
      }),
    ).toBe(false);
  });
});

const REQUIRED_MINT_DETAILS =
  /(?=.*re-cinq\/lore)(?=.*GITHUB_APP_ID)(?=.*GITHUB_APP_PRIVATE_KEY)(?=.*GITHUB_APP_INSTALLATION_ID)/s;

const ORIGINAL_ENV = { ...process.env };
const FLOOR_URL = "http://floor.test";
const EXPIRES_AT = "2099-01-01T00:00:00.000Z";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PRIVATE_KEY = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

describe("empty minted installation token refusal", () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("rejects an empty or whitespace-only token from mint, naming the repo and GitHub App variables, and audits nothing", async () => {
    const audited: GitCredentialMint[] = [];

    await expect(askWithMint("", audited)).rejects.toThrow(
      REQUIRED_MINT_DETAILS,
    );
    await expect(askWithMint("   ", audited)).rejects.toThrow(
      REQUIRED_MINT_DETAILS,
    );
    expect(audited).toEqual([]);
  });

  it("rejects an empty or whitespace-only token from mintExpiring before storing or auditing it", async () => {
    const stored: string[] = [];
    const settled: string[] = [];
    const audited: GitCredentialMint[] = [];

    await expect(
      askWithExpiringMint("", stored, settled, audited),
    ).rejects.toThrow(REQUIRED_MINT_DETAILS);
    await expect(
      askWithExpiringMint("   ", stored, settled, audited),
    ).rejects.toThrow(REQUIRED_MINT_DETAILS);
    expect({ stored, settled, audited }).toEqual({
      stored: [],
      settled: [],
      audited: [],
    });
  });

  it("POST /api/floor/git-credential refuses to return an empty minted token to the caller", async () => {
    const auditedSql: string[] = [];
    const podMints: number[] = [];
    const server = createCredentialRouteServer(auditedSql, podMints);

    const res = await server.inject({
      method: "POST",
      url: "/api/floor/git-credential",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {
        repoUrl: "https://github.com/re-cinq/lore",
        access: "write",
        runId: "run-1",
        visitId: "visit-1",
      },
    });

    expect({
      statusCode: res.statusCode,
      hasPassword: res.payload.includes("x-access-token"),
      podMints,
      auditedSql,
    }).toEqual({
      statusCode: 500,
      hasPassword: false,
      podMints: [2002],
      auditedSql: [],
    });
  });
});

async function askWithMint(mintedToken: string, audited: GitCredentialMint[]) {
  return handleFloorGitCredential(
    {
      tokens: [TOKEN],
      mint: async () => mintedToken,
      isOnboarded: async () => true,
      audit: async (mint) => {
        audited.push(mint);
      },
    },
    TOKEN,
    {
      repoUrl: "https://github.com/re-cinq/lore",
      access: "write",
      runId: "run-1",
      visitId: "visit-1",
    },
  );
}

async function askWithExpiringMint(
  mintedToken: string,
  stored: string[],
  settled: string[],
  audited: GitCredentialMint[],
) {
  return handleFloorGitCredential(
    {
      tokens: [TOKEN],
      mint: async () => "ghs_unused",
      mintExpiring: async () => ({
        token: mintedToken,
        expiresAt: new Date(EXPIRES_AT),
      }),
      handover: {
        store: async (entry) => {
          stored.push(entry.token);

          return "row-1";
        },
        settle: async (id) => {
          settled.push(id);

          return "handed_over";
        },
      },
      isOnboarded: async () => true,
      audit: async (mint) => {
        audited.push(mint);
      },
    },
    TOKEN,
    {
      repoUrl: "https://github.com/re-cinq/lore",
      access: "write",
      runId: "run-1",
      visitId: "visit-1",
    },
  );
}

function createCredentialRouteServer(
  auditedSql: string[],
  podMints: number[],
): Hapi.Server {
  process.env.FLOOR_GIT_CREDENTIAL_TOKEN = TOKEN;
  process.env.FLOOR_API_URL = FLOOR_URL;
  process.env.FLOOR_SERVICE_TOKEN = "floor-service-token";
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_PRIVATE_KEY = PRIVATE_KEY;
  process.env.GITHUB_APP_INSTALLATION_ID = "99999999";
  delete process.env.LORE_USER_TOKEN_ENCRYPTION_KEY;

  vi.stubGlobal("fetch", stubRouteFetch(podMints));
  const pool = stubRoutePool(auditedSql);
  const server = Hapi.server({ port: 0 });

  server.route(floorGitCredentialRoute(() => pool));

  return server;
}

function stubRoutePool(auditedSql: string[]): Pool {
  return {
    query: async (rawSql: string) => {
      const sql = String(rawSql);

      if (sql.includes("pipeline.audit_log")) {
        auditedSql.push(sql);

        return { rows: [], rowCount: 1 };
      }

      if (sql.includes("lore.run_starts")) {
        return {
          rows: [
            {
              start_kind: "schedule",
              actor_github_id: null,
              github_repo_id: "2002",
            },
          ],
          rowCount: 1,
        };
      }

      return sql.includes("lore.repos")
        ? {
            rows: [{ found: 1, github_id: "2002", id_count: 1, settings: {} }],
            rowCount: 1,
          }
        : { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;
}

function stubRouteFetch(podMints: number[]): typeof fetch {
  return async (input, init) => {
    const req = await readStubRequest(input, init);
    const url = new URL(req.url);

    if (url.origin === FLOOR_URL) {
      return answerFloorGet(url.pathname);
    }

    return url.hostname === "api.github.com"
      ? answerGithub(url.pathname, req.method, req.bodyText, podMints)
      : jsonStubResponse({ message: "Not Found" }, 404);
  };
}

async function readStubRequest(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Promise<{ url: string; method: string; bodyText: string }> {
  const req = new Request(input, init);

  return {
    url: req.url,
    method: req.method.toUpperCase(),
    bodyText: await req.text(),
  };
}

function answerFloorGet(pathname: string): Response {
  if (pathname === "/assembly-runs/run-1") {
    return jsonStubResponse({
      run: {
        id: "run-1",
        lineId: "implementation-loop",
        lineHash: "h1",
        repo: "github.com/re-cinq/lore",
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

  return pathname === "/station-runs/visit-1"
    ? jsonStubResponse({ id: "visit-1", runId: "run-1", report: null })
    : jsonStubResponse({ title: "Not Found", status: 404 }, 404);
}

function answerGithub(
  pathname: string,
  method: string,
  bodyText: string,
  podMints: number[],
): Response {
  if (method === "GET" && pathname === "/repos/re-cinq/lore") {
    return jsonStubResponse({
      id: 2002,
      full_name: "re-cinq/lore",
      owner: { id: 1 },
      default_branch: "main",
    });
  }

  if (
    method === "POST" &&
    pathname === "/app/installations/99999999/access_tokens"
  ) {
    return answerGithubTokenMint(bodyText, podMints);
  }

  return jsonStubResponse({ message: "Not Found" }, 404);
}

function answerGithubTokenMint(bodyText: string, podMints: number[]): Response {
  const parsed = bodyText
    ? (JSON.parse(bodyText) as {
        repository_ids?: number[];
        permissions?: Record<string, string>;
      })
    : {};

  if (!parsed.permissions) {
    return jsonStubResponse(
      { token: "ghs_app_read", expires_at: EXPIRES_AT },
      201,
    );
  }
  podMints.push(...(parsed.repository_ids ?? []));

  return jsonStubResponse({ token: "", expires_at: EXPIRES_AT }, 201);
}

function jsonStubResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
