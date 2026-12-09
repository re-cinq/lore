import { describe, expect, it } from "vitest";
import { PgRunStartStore } from "./run-starts-pg.js";

function poolAnswering(rows: Array<Record<string, unknown>>) {
  const asked: unknown[][] = [];
  const pool = {
    query: (sql: string, params: unknown[]) => {
      asked.push([sql, params]);

      return Promise.resolve({ rows });
    },
  };

  return { store: new PgRunStartStore(pool as never), asked };
}

describe("the recorded start of a floor run", () => {
  it("answers how run-1 started, by whom and on which GitHub repository id, as numbers", async () => {
    const { store, asked } = poolAnswering([
      { start_kind: "person", actor_github_id: "1004", github_repo_id: "9001" },
    ]);

    expect({ start: await store.startOf("run-1"), asked }).toEqual({
      start: { startKind: "person", actorGithubId: 1004, githubRepoId: 9001 },
      asked: [
        [
          "SELECT start_kind, actor_github_id, github_repo_id FROM lore.run_starts WHERE run_id = $1",
          ["run-1"],
        ],
      ],
    });
  });

  it("answers a schedule's start with no actor", async () => {
    const { store } = poolAnswering([
      { start_kind: "schedule", actor_github_id: null, github_repo_id: "9001" },
    ]);

    expect(await store.startOf("run-1")).toEqual({
      startKind: "schedule",
      actorGithubId: null,
      githubRepoId: 9001,
    });
  });

  it("answers null for a run whose start was never recorded", async () => {
    const { store } = poolAnswering([]);

    expect(await store.startOf("run-unknown")).toBeNull();
  });
});
