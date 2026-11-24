import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import type { RepoIdentity } from "../tokens/repo-ci-token.js";
import { backfillRepoIdentities } from "./repo-identity-backfill.js";

const GITHUB_ANSWERS: Record<string, RepoIdentity> = {
  "acme/app": { id: "1001", ownerId: "2001", defaultBranch: "trunk" },
};

const identityOf = async (repo: string): Promise<RepoIdentity> =>
  GITHUB_ANSWERS[repo] ?? Promise.reject(new Error("Not Found"));

function recordingPool(selected: string[]) {
  const updates: unknown[][] = [];
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith("UPDATE lore.repos")) {
      updates.push(params);

      return { rows: [], rowCount: 1 };
    }

    return { rows: selected.map((full_name) => ({ full_name })) };
  };

  return { pool: { query } as unknown as Pool, updates };
}

describe("backfillRepoIdentities", () => {
  it("records GitHub's default branch together with the ids it fills", async () => {
    const { pool, updates } = recordingPool(["acme/app"]);

    await backfillRepoIdentities(pool, identityOf);

    expect(updates).toEqual([["acme/app", "1001", "2001", "trunk"]]);
  });
});
