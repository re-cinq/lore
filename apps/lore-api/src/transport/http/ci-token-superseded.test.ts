import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { hashToken } from "../../work/tokens/mint-token.js";
import { resolvePrincipal } from "./auth.js";
import { SUPERSEDED_AFTER_HOURS } from "./ci-token-superseded.js";

interface StoredToken {
  id: string;
  token: string;
  kind: "ci" | "service";
  githubRepoId: string | null;
  handedToPerson: boolean;
}

const FOR_SECRET: StoredToken = {
  id: "token-for-secret",
  token: "lore_the_secret_may_hold",
  kind: "ci",
  githubRepoId: "101",
  handedToPerson: false,
};
const HANDED: StoredToken = {
  ...FOR_SECRET,
  id: "token-handed",
  token: "lore_handed_to_a_person",
  handedToPerson: true,
};
const SERVICE: StoredToken = {
  id: "token-service",
  token: "lore_service_token",
  kind: "service",
  githubRepoId: null,
  handedToPerson: false,
};
const OF_UNKNOWN_REPO: StoredToken = {
  ...FOR_SECRET,
  id: "token-unknown-repo",
  token: "lore_for_a_repo_lore_lost",
  githubRepoId: "999",
};
const REVOCATION = "UPDATE pipeline.api_tokens AS older";
const STORED = [FOR_SECRET, HANDED, SERVICE, OF_UNKNOWN_REPO];

function lore({ failing = false } = {}) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const query = async (sql: string, params: unknown[] = []) => {
    statements.push({ sql, params });

    return failing && sql.startsWith(REVOCATION)
      ? Promise.reject(new Error("deadlock detected"))
      : { rows: answer(sql, params) };
  };
  const revocations = () =>
    statements.filter((s) => s.sql.startsWith(REVOCATION)).map((s) => s.params);

  return { pool: { query } as unknown as Pool, statements, revocations };
}

function answer(sql: string, params: unknown[]) {
  if (sql.startsWith("UPDATE pipeline.api_tokens SET last_used")) {
    return STORED.filter((t) => hashToken(t.token) === params[0]).map((t) => ({
      id: t.id,
      scopes: t.kind === "ci" ? ["write"] : ["read"],
      kind: t.kind,
      githubRepoId: t.githubRepoId,
      handedToPerson: t.handedToPerson,
      startedAt: new Date("2026-12-01T08:00:00Z"),
      expiresAt: null,
    }));
  }

  if (sql.startsWith("SELECT full_name, default_branch FROM lore.repos")) {
    return params[0] === "101"
      ? [{ full_name: "acme/app", default_branch: "main" }]
      : [];
  }

  return [];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a stored CI token authenticating a request", () => {
  it("issues one revocation statement, for the token that authenticated and a window of 24 hours, when the token was handed to no person", async () => {
    const { pool, statements, revocations } = lore();
    const principal = await resolvePrincipal(pool, FOR_SECRET.token);

    expect({
      repository: principal?.ciIdentity?.repository,
      statements: statements.length,
      revocations: revocations(),
      hours: SUPERSEDED_AFTER_HOURS,
    }).toEqual({
      repository: "acme/app",
      statements: 3,
      revocations: [[FOR_SECRET.id, 24]],
      hours: 24,
    });
  });

  it("issues no revocation statement when the token was handed to a person", async () => {
    const { pool, statements, revocations } = lore();
    const principal = await resolvePrincipal(pool, HANDED.token);

    expect({
      repository: principal?.ciIdentity?.repository,
      statements: statements.length,
      revocations: revocations(),
    }).toEqual({ repository: "acme/app", statements: 2, revocations: [] });
  });

  it("issues no revocation statement for a token that is not a CI token, whose row says like every other that it was handed to no person", async () => {
    const { pool, revocations } = lore();
    const principal = await resolvePrincipal(pool, SERVICE.token);

    expect({ scopes: principal?.scopes, revocations: revocations() }).toEqual({
      scopes: ["read"],
      revocations: [],
    });
  });

  it("issues no revocation statement for a token that resolves to no repository", async () => {
    const { pool, revocations } = lore();

    expect({
      principal: await resolvePrincipal(pool, OF_UNKNOWN_REPO.token),
      revocations: revocations(),
    }).toEqual({ principal: null, revocations: [] });
  });

  it("still authenticates the request when the revocation statement fails, and logs the failure", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { pool } = lore({ failing: true });
    const principal = await resolvePrincipal(pool, FOR_SECRET.token);

    expect({
      principal,
      logged: warned.mock.calls.map((call) => String(call[0])),
    }).toEqual({
      principal: {
        scopes: ["write"],
        user: null,
        tokenHash: hashToken(FOR_SECRET.token),
        ciIdentity: {
          repository: "acme/app",
          ref: "",
          defaultBranch: "main",
          stored: true,
        },
      },
      logged: [expect.stringContaining("acme/app")],
    });
  });
});
