import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { rotateRepoCiToken, type RepoIdentityOf } from "./repo-ci-token.js";

interface Row {
  full_name: string;
  github_id: string | null;
}

type Mint = (params: unknown[]) => unknown[];

const mintsKey: Mint = (params) => [
  { id: "new", name: params[0], scopes: params[2] },
];

const failsToMint: Mint = () => {
  throw new Error("insert failed");
};

function fakeLore(rows: Row[], mint: Mint = mintsKey) {
  const log: string[] = [];
  const answer = async (where: string, sql: string, params: unknown[] = []) => {
    log.push(`${where}:${sql.split(/\s+/).slice(0, 4).join(" ")}`);

    if (sql.startsWith("INSERT INTO pipeline.api_tokens")) {
      return { rows: mint(params) };
    }

    return { rows: answerRepos(rows, sql, params) };
  };
  const pool = {
    query: (sql: string, params?: unknown[]) => answer("pool", sql, params),
    connect: async () => ({
      query: (sql: string, params?: unknown[]) => answer("tx", sql, params),
      release: () => undefined,
    }),
  };

  return { pool: pool as unknown as Pool, log };
}

function answerRepos(rows: Row[], sql: string, params: unknown[]): Row[] {
  if (sql.startsWith("SELECT github_id FROM lore.repos")) {
    return rows.filter((r) => r.full_name === params[0]);
  }

  if (sql.startsWith("SELECT full_name FROM lore.repos WHERE github_id")) {
    return rows.filter(
      (r) => r.github_id === params[0] && r.full_name !== params[1],
    );
  }

  return [];
}

const github: RepoIdentityOf = async () => ({
  id: "101",
  ownerId: "7",
  defaultBranch: "main",
});
const TOKEN_REQUEST = { createdBy: "ana", ciAuth: "token" };

const repoRowWrites = (log: string[]) =>
  log.filter((line) => line.includes("UPDATE lore.repos SET"));

describe("rotateRepoCiToken records no token move on a refusal (FR-306)", () => {
  it("records no token_moved when another row already holds the repository's GitHub id on a token install", async () => {
    const { pool, log } = fakeLore([
      { full_name: "acme/app", github_id: null },
      { full_name: "acme/old-app", github_id: "101" },
    ]);

    await expect(
      rotateRepoCiToken(pool, "acme/app", github, TOKEN_REQUEST),
    ).rejects.toMatchObject({ output: { statusCode: 409 } });
    expect(repoRowWrites(log).filter((l) => !l.includes("github_id"))).toEqual(
      [],
    );
  });

  it("records no token_moved and mints nothing when GitHub's identity lookup fails on a token install", async () => {
    const { pool, log } = fakeLore([
      { full_name: "acme/app", github_id: null },
    ]);
    const failing: RepoIdentityOf = async () => {
      throw new Error("GitHub timed out");
    };

    await expect(
      rotateRepoCiToken(pool, "acme/app", failing, TOKEN_REQUEST),
    ).rejects.toThrow("GitHub timed out");
    expect({
      repoWrites: repoRowWrites(log),
      minted: log.filter((line) => line.includes("INSERT INTO")),
    }).toEqual({ repoWrites: [], minted: [] });
  });

  it("rolls the token_moved write back when minting the key fails on a token install", async () => {
    const { pool, log } = fakeLore(
      [{ full_name: "acme/app", github_id: "101" }],
      failsToMint,
    );

    await expect(
      rotateRepoCiToken(pool, "acme/app", github, TOKEN_REQUEST),
    ).rejects.toThrow("insert failed");
    expect({
      tokenMoved: log.includes("tx:UPDATE lore.repos SET token_moved"),
      committed: log.includes("tx:COMMIT"),
      rolledBack: log.includes("tx:ROLLBACK"),
    }).toEqual({ tokenMoved: true, committed: false, rolledBack: true });
  });
});
