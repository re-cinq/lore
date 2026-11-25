import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { rotateRepoCiToken, type RepoIdentityOf } from "./repo-ci-token.js";

const REQUEST = { createdBy: "ana", ciAuth: "identity" };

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

const modeWrites = (log: string[]) =>
  log.filter((line) => line.includes("SET ci_auth_mode"));

const github: RepoIdentityOf = async () => ({
  id: "101",
  ownerId: "7",
  defaultBranch: "main",
});

describe("rotateRepoCiToken records no CI auth mode on a refusal (FR-484)", () => {
  it("records no ci_auth_mode when another row already holds the repository's GitHub id", async () => {
    const { pool, log } = fakeLore([
      { full_name: "acme/app", github_id: null },
      { full_name: "acme/old-app", github_id: "101" },
    ]);

    await expect(
      rotateRepoCiToken(pool, "acme/app", github, REQUEST),
    ).rejects.toMatchObject({ output: { statusCode: 409 } });
    expect(modeWrites(log)).toEqual([]);
  });

  it("records no ci_auth_mode and mints nothing when GitHub's identity lookup fails", async () => {
    const { pool, log } = fakeLore([
      { full_name: "acme/app", github_id: null },
    ]);
    const failing: RepoIdentityOf = async () => {
      throw new Error("GitHub timed out");
    };

    await expect(
      rotateRepoCiToken(pool, "acme/app", failing, REQUEST),
    ).rejects.toThrow("GitHub timed out");
    expect({
      modes: modeWrites(log),
      minted: log.filter((line) => line.includes("INSERT INTO")),
    }).toEqual({ modes: [], minted: [] });
  });

  it("rolls the ci_auth_mode write back when minting the key fails", async () => {
    const { pool, log } = fakeLore(
      [{ full_name: "acme/app", github_id: "101" }],
      failsToMint,
    );

    await expect(
      rotateRepoCiToken(pool, "acme/app", github, REQUEST),
    ).rejects.toThrow("insert failed");
    expect({
      modes: modeWrites(log),
      committed: log.includes("tx:COMMIT"),
      rolledBack: log.includes("tx:ROLLBACK"),
    }).toEqual({
      modes: ["tx:UPDATE lore.repos SET ci_auth_mode"],
      committed: false,
      rolledBack: true,
    });
  });
});
