import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import type { RepoIdentity } from "../tokens/repo-ci-token.js";
import {
  REFRESH_CONCURRENCY,
  refreshDefaultBranches,
} from "./default-branch-refresh.js";

const GITHUB_ANSWERS: Record<string, RepoIdentity> = {
  "acme/app": { id: "1001", ownerId: "2001", defaultBranch: "trunk" },
};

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

function countingGitHub() {
  const seen = { inFlight: 0, most: 0, signals: [] as unknown[] };
  const identityOf = async (repo: string, signal?: AbortSignal) => {
    seen.signals.push(signal);
    seen.most = Math.max(seen.most, ++seen.inFlight);
    await Promise.resolve();
    seen.inFlight -= 1;

    return GITHUB_ANSWERS[repo] ?? Promise.reject(new Error("Not Found"));
  };

  return { seen, identityOf };
}

describe("refreshDefaultBranches", () => {
  it("writes GitHub's current default branch under the id GitHub gave for each identified row, and nothing for a row GitHub does not answer for", async () => {
    const { pool, updates } = recordingPool(["acme/app", "acme/gone"]);

    await refreshDefaultBranches(pool, countingGitHub().identityOf);

    expect(updates).toEqual([["acme/app", "1001", "trunk"]]);
  });

  it("asks GitHub for at most four rows at once, each lookup with a signal that ends it", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => `acme/repo-${i}`);
    const { seen, identityOf } = countingGitHub();

    await refreshDefaultBranches(recordingPool(rows).pool, identityOf);

    expect({
      most: seen.most,
      signalled: seen.signals.every((s) => s instanceof AbortSignal),
    }).toEqual({ most: REFRESH_CONCURRENCY, signalled: true });
  });

  it("gives each lookup a signal that ends it after 15 seconds", async () => {
    const rows = ["acme/app", "acme/gone", "acme/other"];
    const timeout = vi.spyOn(AbortSignal, "timeout");

    try {
      await refreshDefaultBranches(
        recordingPool(rows).pool,
        countingGitHub().identityOf,
      );

      expect(timeout.mock.calls).toEqual([[15_000], [15_000], [15_000]]);
    } finally {
      timeout.mockRestore();
    }
  });
});
