import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { resolvePrincipal } from "../transport/http/auth.js";
import { refreshDefaultBranchesAtBoot } from "../app/repo-identity-at-boot.js";
import { backfillRepoIdentities } from "../work/repo/repo-identity-backfill.js";
import { upsertRepo } from "../work/repo/repo-row-upsert.js";
import {
  rotateRepoCiToken,
  type RepoIdentity,
  type RepoIdentityOf,
} from "../work/tokens/repo-ci-token.js";
import { restoreEnv } from "./restore-env.js";

vi.mock("../transport/http/ci-identity-token.js", () => ({
  verifyIdentityToken: async (_pool: unknown, token: string) =>
    ({
      "trunk.identity.token": {
        repository: "default-branch-it/trunk",
        repository_id: "9487002",
        repository_owner_id: "9487000",
        ref: "refs/heads/trunk",
      },
      "unrecorded.identity.token": {
        repository: "default-branch-it/unrecorded",
        repository_id: "9487003",
        repository_owner_id: "9487000",
        ref: "refs/heads/main",
      },
    })[token] ?? null,
}));

const OWNER = "default-branch-it";
const OWNER_ID = "9487000";

const GITHUB_ANSWERS: Record<string, RepoIdentity> = {
  [`${OWNER}/minted`]: {
    id: "9487001",
    ownerId: OWNER_ID,
    defaultBranch: "develop",
  },
  [`${OWNER}/known-id`]: {
    id: "9487004",
    ownerId: OWNER_ID,
    defaultBranch: "stable",
  },
  [`${OWNER}/name-taken`]: {
    id: "9487999",
    ownerId: OWNER_ID,
    defaultBranch: "other",
  },
  [`${OWNER}/renamed`]: {
    id: "9487009",
    ownerId: OWNER_ID,
    defaultBranch: "main",
  },
  [`${OWNER}/gated`]: {
    id: "9487010",
    ownerId: OWNER_ID,
    defaultBranch: "main",
  },
  [`${OWNER}/no-id`]: {
    id: "9487006",
    ownerId: OWNER_ID,
    defaultBranch: "release",
  },
};

const identityOf = async (repo: string): Promise<RepoIdentity> =>
  GITHUB_ANSWERS[repo] ?? Promise.reject(new Error("Not Found"));

describe("a repository's default branch on the migrated lore.repos", () => {
  restoreEnv();

  let pool: pg.Pool;

  const insertRepo = (name: string, ids: string[] = [], branch?: string) =>
    pool.query(
      "INSERT INTO lore.repos (owner, name, full_name, github_id, owner_id, default_branch) VALUES ($1, $2, $3, $4, $5, $6)",
      [
        OWNER,
        name,
        `${OWNER}/${name}`,
        ids[0] ?? null,
        ids[1] ?? null,
        branch ?? null,
      ],
    );

  const recorded = async () =>
    (
      await pool.query<{
        name: string;
        github_id: string | null;
        default_branch: string | null;
      }>(
        "SELECT name, github_id, default_branch FROM lore.repos WHERE owner = $1 ORDER BY name",
        [OWNER],
      )
    ).rows;

  const branchOf = async (name: string) =>
    (await recorded()).find((row) => row.name === name)?.default_branch;

  const cleanup = async () => {
    await pool.query("DELETE FROM pipeline.api_tokens WHERE name LIKE $1", [
      `ci:${OWNER}/%`,
    ]);
    await pool.query("DELETE FROM lore.repos WHERE owner = $1", [OWNER]);
  };

  beforeAll(async () => {
    delete process.env.LORE_INGEST_TOKEN;
    pool = new pg.Pool({
      host: process.env.LORE_DB_HOST || "localhost",
      port: parseInt(process.env.LORE_DB_PORT || "5432"),
      database: process.env.LORE_DB_NAME || "lore_test",
      user: process.env.LORE_DB_USER || "lore",
      password: process.env.LORE_DB_PASSWORD || "test",
    });
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  it("resolves a repository's stored ci key to the default branch GitHub gave when the key was minted", async () => {
    await insertRepo("minted");
    const token = await rotateRepoCiToken(pool, `${OWNER}/minted`, identityOf, {
      createdBy: "ana",
      ciAuth: "identity",
    });

    expect((await resolvePrincipal(pool, token))?.ciIdentity).toEqual({
      repository: `${OWNER}/minted`,
      ref: "",
      defaultBranch: "develop",
      stored: true,
    });
  });

  it("resolves an identity token to the default branch its repository row records, and to main for a row that records none", async () => {
    await insertRepo("trunk", ["9487002", OWNER_ID], "trunk");
    await insertRepo("unrecorded", ["9487003", OWNER_ID]);
    const branchOf = async (token: string) =>
      (await resolvePrincipal(pool, token))?.ciIdentity?.defaultBranch;

    expect([
      await branchOf("trunk.identity.token"),
      await branchOf("unrecorded.identity.token"),
    ]).toEqual(["trunk", "main"]);
  });

  it("records GitHub's default branch on the repository row onboarding writes", async () => {
    const client = await pool.connect();

    try {
      await upsertRepo(client, {
        fullName: `${OWNER}/onboarded`,
        owner: OWNER,
        name: "onboarded",
        github: { id: "9487007", ownerId: OWNER_ID, defaultBranch: "next" },
      });
    } finally {
      client.release();
    }

    expect(await branchOf("onboarded")).toBe("next");
  });

  it("updates the branch of an onboarded row to GitHub's, and keeps it when onboarding again without a GitHub answer", async () => {
    await insertRepo("reonboarded", ["9487013", OWNER_ID], "old");
    const onboard = async (github?: RepoIdentity) => {
      const client = await pool.connect();

      try {
        await upsertRepo(client, {
          fullName: `${OWNER}/reonboarded`,
          owner: OWNER,
          name: "reonboarded",
          github,
        });
      } finally {
        client.release();
      }
    };

    await onboard({ id: "9487013", ownerId: OWNER_ID, defaultBranch: "new" });
    const afterAnswer = await branchOf("reonboarded");

    await onboard();

    expect([afterAnswer, await branchOf("reonboarded")]).toEqual([
      "new",
      "new",
    ]);
  });

  it("records GitHub's default branch with the ids the boot backfill fills", async () => {
    await insertRepo("no-id");

    await backfillRepoIdentities(pool, identityOf);

    expect(await branchOf("no-id")).toBe("release");
  });

  it("keeps the recorded branch of a row that holds another id than the one GitHub gives for its name when the backfill fills its owner id", async () => {
    await insertRepo("half-known", ["9487011"], "keep");
    const elsewhere: RepoIdentityOf = async (repo) =>
      repo === `${OWNER}/half-known`
        ? { id: "9487012", ownerId: OWNER_ID, defaultBranch: "elsewhere" }
        : Promise.reject(new Error("Not Found"));

    await backfillRepoIdentities(pool, elsewhere);

    expect(await branchOf("half-known")).toBe("keep");
  });

  it("refreshes every identified row to GitHub's current default branch, only while the row holds the id GitHub gives for its name", async () => {
    await insertRepo("known-id", ["9487004", OWNER_ID]);
    await insertRepo("renamed", ["9487009", OWNER_ID], "master");
    await insertRepo("name-taken", ["9487005", OWNER_ID], "keep");
    await insertRepo("unanswered", ["9487008", OWNER_ID], "old");

    await refreshDefaultBranchesAtBoot(pool, identityOf);
    const names = ["known-id", "renamed", "name-taken", "unanswered"];

    expect(await Promise.all(names.map(branchOf))).toEqual([
      "stable",
      "main",
      "keep",
      "old",
    ]);
  });

  it("returns from the start while GitHub has not answered, readers keeping the recorded branch until the refresh writes GitHub's", async () => {
    await insertRepo("gated", ["9487010", OWNER_ID], "master");
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const gated: RepoIdentityOf = (repo) =>
      repo === `${OWNER}/gated`
        ? answered.then(() => identityOf(repo))
        : identityOf(repo);

    const refresh = refreshDefaultBranchesAtBoot(pool, gated);
    const whileWaiting = await branchOf("gated");

    answer();
    await refresh;

    expect([whileWaiting, await branchOf("gated")]).toEqual(["master", "main"]);
  });
});
