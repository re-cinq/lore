import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { hashToken } from "./mint-token.js";
import { rotateRepoCiToken, type RepoIdentity } from "./repo-ci-token.js";

const ACME_APP: RepoIdentity = {
  id: "101",
  ownerId: "7",
  defaultBranch: "develop",
};

interface RepoRow {
  full_name: string;
  github_id: string | null;
  owner_id: string | null;
  default_branch: string | null;
}

interface TokenRow {
  token_hash: string;
  kind: string;
  scopes: string[];
  github_repo_id: string | null;
  revoked: boolean;
}

function fakeLore(repos: RepoRow[]) {
  const tokens: TokenRow[] = [];
  const query = async (sql: string, params: unknown[] = []) => ({
    rows: answer(repos, tokens, sql, params),
  });

  return { pool: { query } as unknown as Pool, repos, tokens };
}

function answer(
  repos: RepoRow[],
  tokens: TokenRow[],
  sql: string,
  params: unknown[],
): unknown[] {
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

    return [{ id: "new", name: params[0], scopes: params[2] }];
  }

  return answerRepos(repos, sql, params);
}

function answerRepos(repos: RepoRow[], sql: string, params: unknown[]) {
  if (sql.startsWith("SELECT github_id FROM lore.repos")) {
    return repos.filter((r) => r.full_name === params[0]);
  }

  if (sql.startsWith("SELECT full_name FROM lore.repos WHERE github_id")) {
    return repos.filter(
      (r) => r.github_id === params[0] && r.full_name !== params[1],
    );
  }

  if (sql.startsWith("UPDATE lore.repos SET github_id")) {
    const row = repos.find((r) => r.full_name === params[0]);

    Object.assign(row ?? {}, {
      github_id: params[1],
      owner_id: params[2],
      default_branch: params[3],
    });
  }

  return [];
}

function acmeApp(githubId: string | null = null): RepoRow {
  return {
    full_name: "acme/app",
    github_id: githubId,
    owner_id: githubId ? ACME_APP.ownerId : null,
    default_branch: githubId ? ACME_APP.defaultBranch : null,
  };
}

function askingGitHub() {
  const asked: string[] = [];

  return {
    asked,
    identityOf: async (repo: string) => {
      asked.push(repo);

      return ACME_APP;
    },
  };
}

describe("rotateRepoCiToken", () => {
  it("mints a write-scoped ci key bound to the repository's GitHub id and stores only its hash", async () => {
    const { pool, tokens } = fakeLore([acmeApp("101")]);
    const token = await rotateRepoCiToken(
      pool,
      "acme/app",
      askingGitHub().identityOf,
      { createdBy: "ana", ciAuth: "identity" },
    );

    expect(tokens).toEqual([
      {
        token_hash: hashToken(token),
        kind: "ci",
        scopes: ["write"],
        github_repo_id: "101",
        revoked: false,
      },
    ]);
  });

  it("revokes the repository's earlier key when it mints a new one", async () => {
    const { pool, tokens } = fakeLore([acmeApp("101")]);
    const { identityOf } = askingGitHub();

    await rotateRepoCiToken(pool, "acme/app", identityOf, {
      createdBy: "ana",
      ciAuth: "identity",
    });
    await rotateRepoCiToken(pool, "acme/app", identityOf, {
      createdBy: "ana",
      ciAuth: "identity",
    });

    expect(tokens.map((t) => t.revoked)).toEqual([true, false]);
  });

  it("records the repository's GitHub ids and default branch from GitHub when its row has none, asking GitHub once", async () => {
    const { pool, repos } = fakeLore([acmeApp()]);
    const { identityOf, asked } = askingGitHub();

    await rotateRepoCiToken(pool, "acme/app", identityOf, {
      createdBy: "ana",
      ciAuth: "identity",
    });
    await rotateRepoCiToken(pool, "acme/app", identityOf, {
      createdBy: "ana",
      ciAuth: "identity",
    });

    expect({ row: repos[0], asked }).toEqual({
      row: acmeApp("101"),
      asked: ["acme/app"],
    });
  });

  it("refuses a repository Lore has not onboarded with 404, minting nothing", async () => {
    const { pool, tokens } = fakeLore([]);

    await expect(
      rotateRepoCiToken(pool, "acme/app", askingGitHub().identityOf, {
        createdBy: "ana",
        ciAuth: "identity",
      }),
    ).rejects.toMatchObject({ output: { statusCode: 404 } });
    expect(tokens).toEqual([]);
  });

  it("refuses with 409 when another row already holds the repository's GitHub id, minting nothing", async () => {
    const renamed = { ...acmeApp("101"), full_name: "acme/old-app" };
    const { pool, tokens } = fakeLore([acmeApp(), renamed]);

    await expect(
      rotateRepoCiToken(pool, "acme/app", askingGitHub().identityOf, {
        createdBy: "ana",
        ciAuth: "identity",
      }),
    ).rejects.toMatchObject({ output: { statusCode: 409 } });
    expect(tokens).toEqual([]);
  });
});
