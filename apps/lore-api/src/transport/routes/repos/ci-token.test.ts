import { describe, it, expect, beforeEach } from "vitest";
import Hapi from "@hapi/hapi";
import type { Pool } from "pg";
import { hashToken } from "../../../work/tokens/mint-token.js";
import { resolvePrincipal } from "../../http/auth.js";
import { bearerScope, registerBearerScope } from "../../http/bearer-scope.js";
import { registerRepoGuard } from "../../http/repo-guard.js";
import { repoCiTokenRoute } from "./ci-token.js";

const ADMIN = "legacy-admin-token";
const READ_ONLY = "read-only-service-token";
const LEVELS = ["read", "write", "admin"];
const GITHUB_SAYS: Record<string, string> = { ana: "admin", ben: "write" };

interface TokenRow {
  token_hash: string;
  kind: string;
  scopes: string[];
  github_repo_id: string | null;
  revoked: boolean;
  login?: string;
}

function lore() {
  const { pool, tokens } = fakeLore();
  const server = Hapi.server();

  registerBearerScope(server, () => pool);
  registerRepoGuard(server, {
    canOpen: async (principal, _repo, level = "read") =>
      principal.user === null ||
      LEVELS.indexOf(GITHUB_SAYS[principal.user.login] ?? "") >=
        LEVELS.indexOf(level),
  });
  server.route(
    repoCiTokenRoute(
      () => pool,
      async () => ({ id: "101", ownerId: "7", defaultBranch: "main" }),
    ),
  );
  server.route({
    method: "POST",
    path: "/api/repos/{owner}/{repo}/ingest",
    options: bearerScope("write"),
    handler: () => ({ ok: true }),
  });

  const call = (url: string, token: string) =>
    server.inject({
      method: "POST",
      url,
      headers: { authorization: `Bearer ${token}` },
    });
  const mint = async (token = ADMIN) =>
    JSON.parse((await call("/api/repos/acme/app/ci-token", token)).payload) as {
      token: string;
    };

  const ciKeys = () => tokens.filter((t) => t.kind === "ci");

  return { pool, call, mint, ciKeys };
}

function fakeLore() {
  const tokens: TokenRow[] = [
    {
      token_hash: hashToken(READ_ONLY),
      kind: "service",
      scopes: ["read"],
      github_repo_id: null,
      revoked: false,
    },
    ...["ana", "ben"].map((login) => ({
      token_hash: hashToken(`${login}-session`),
      kind: "user",
      scopes: ["admin"],
      github_repo_id: null,
      revoked: false,
      login,
    })),
  ];
  const query = async (sql: string, params: unknown[] = []) => ({
    rows: answer(tokens, sql, params),
  });

  return { pool: { query } as unknown as Pool, tokens };
}

function answer(tokens: TokenRow[], sql: string, params: unknown[]) {
  if (sql.startsWith("UPDATE pipeline.api_tokens SET last_used")) {
    return tokens
      .filter((t) => t.token_hash === params[0] && !t.revoked)
      .map((t) => ({
        scopes: t.scopes,
        kind: t.kind,
        github_id: t.login ? "4242" : null,
        login: t.login ?? null,
        githubRepoId: t.github_repo_id,
        repos: t.login ? ["acme/app"] : [],
        startedAt: new Date("2026-11-23T08:00:00Z"),
        expiresAt: null,
      }));
  }

  if (sql.startsWith("UPDATE pipeline.api_tokens SET revoked_at")) {
    tokens
      .filter((t) => t.kind === "ci" && t.github_repo_id === params[0])
      .forEach((t) => (t.revoked = true));

    return [];
  }

  if (sql.startsWith("INSERT INTO pipeline.api_tokens")) {
    tokens.push({
      token_hash: params[1] as string,
      kind: params[5] as string,
      scopes: params[2] as string[],
      github_repo_id: params[12] as string | null,
      revoked: false,
    });

    return [{ id: "new" }];
  }

  return answerRepos(sql);
}

function answerRepos(sql: string) {
  if (sql.startsWith("SELECT github_id FROM lore.repos")) {
    return [{ github_id: "101" }];
  }

  if (sql.startsWith("SELECT full_name, default_branch FROM lore.repos")) {
    return [{ full_name: "acme/app", default_branch: "main" }];
  }

  return [];
}

beforeEach(() => {
  process.env.LORE_INGEST_TOKEN = ADMIN;
});

describe("POST /api/repos/{owner}/{repo}/ci-token", () => {
  it("answers an admin token with 201 and a key the repository's CI can ingest with", async () => {
    const { call } = lore();
    const minted = await call("/api/repos/acme/app/ci-token", ADMIN);
    const { token } = JSON.parse(minted.payload) as { token: string };
    const ingest = await call("/api/repos/acme/app/ingest", token);

    expect([minted.statusCode, ingest.statusCode]).toEqual([201, 200]);
  });

  it("answers a key that authenticates as that repository's CI and nothing more", async () => {
    const { pool, mint } = lore();
    const { token } = await mint();

    expect(await resolvePrincipal(pool, token)).toMatchObject({
      scopes: ["write"],
      user: null,
      ciIdentity: { repository: "acme/app", stored: true },
    });
  });

  it("leaves the repository's earlier key without access once a new one is minted", async () => {
    const { call, mint } = lore();
    const first = await mint();

    await mint();

    expect(
      (await call("/api/repos/acme/app/ingest", first.token)).statusCode,
    ).toBe(401);
  });

  it("refuses a token without the admin scope with 403, and refuses a minted key on the route that mints keys, rotating nothing", async () => {
    const { call, mint, ciKeys } = lore();
    const { token } = await mint();
    const keysBefore = ciKeys().length;
    const statuses = [
      (await call("/api/repos/acme/app/ci-token", READ_ONLY)).statusCode,
      (await call("/api/repos/acme/app/ci-token", token)).statusCode,
      (await call("/api/repos/acme/app/ingest", token)).statusCode,
    ];

    expect({
      statuses,
      keysMinted: ciKeys().length - keysBefore,
      revoked: ciKeys().map((t) => t.revoked),
    }).toEqual({ statuses: [403, 403, 200], keysMinted: 0, revoked: [false] });
  });

  it("answers a person GitHub calls an admin of the repository with 201, and refuses one with only write access with 403", async () => {
    const { call, mint, ciKeys } = lore();
    const refused = await call("/api/repos/acme/app/ci-token", "ben-session");
    const keysAfterRefusal = ciKeys().length;
    const { token } = await mint("ana-session");

    expect({
      refused: refused.statusCode,
      keysAfterRefusal,
      ingest: (await call("/api/repos/acme/app/ingest", token)).statusCode,
    }).toEqual({ refused: 403, keysAfterRefusal: 0, ingest: 200 });
  });
});
