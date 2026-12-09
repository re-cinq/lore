import { afterEach, describe, expect, it, vi } from "vitest";

const row = { ci_auth_mode: "identity", ingest_secret_deleted: false };
const query = vi.fn(async (sql: string, _params?: unknown[]) => {
  if (/ingest_secret_deleted\s*=\s*true/.test(sql)) {
    row.ingest_secret_deleted = true;
  }

  return {
    rows: sql.startsWith("SELECT") ? [{ workflow_moved: true, ...row }] : [],
  };
});
const deleteRepoSecret = vi.fn(async (_name: string): Promise<void> => {});

vi.mock("@re-cinq/lore-shared/db/pg-pool.js", () => ({
  getPool: () => ({ query }),
}));
vi.mock("../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    repo: {
      defaultBranch: async () => "main",
      deleteBranch: async () => undefined,
      headSha: async () => "sha-main",
      readStrict: async () => null,
    },
    settings: { deleteRepoSecret },
  }),
}));
vi.mock("../../outbound/queues.js", () => ({
  settings: () => ({ onboardedRepos: async () => [{ full_name: "o/a" }] }),
}));
vi.mock("../../outbound/lore-api-client.js", () => ({
  loreApiTarget: () => ({}),
  postReconcile: async () => ({
    status: 200,
    body: JSON.stringify({
      webhook: "moved",
      ci_auth: "kept",
      errors: [],
      shared_token_withdrawn: true,
    }),
  }),
}));
vi.mock("./workflow-lock.js", () => ({
  withWorkflowLock: async (
    _pool: unknown,
    _repo: string,
    step: (session: unknown) => Promise<unknown>,
  ) => ({
    held: true,
    value: await step({ holdOnboarding: async () => true }),
  }),
}));
vi.mock("./workflow-pr.js", () => ({
  settleWorkflowPr: async () => true,
}));

const { runReconcileRepos } = await import("./run.js");

describe("runReconcileRepos after the shared token's withdrawal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    query.mockClear();
    deleteRepoSecret.mockClear();
  });

  it("records a refused LORE_INGEST_TOKEN deletion on lore.repos.last_error under secret:, keeps the repository moved, then clears only that error and records the deletion when it succeeds", async () => {
    deleteRepoSecret.mockRejectedValueOnce(new Error("refused"));

    const refused = await runReconcileRepos();
    const recorded = paramsOf(/last_error\s*=\s*\$2/);

    query.mockClear();
    const ok = await runReconcileRepos();

    expect({
      refused,
      recorded,
      cleared: paramsOf(/last_error\s*=\s*NULL/i),
      ok,
      deletedSecrets: deleteRepoSecret.mock.calls.map(([name]) => name),
      deletionRecorded: row.ingest_secret_deleted,
    }).toEqual({
      refused:
        "repository moves: 1 moved (o/a), 0 pending, 0 failed; LORE_INGEST_TOKEN not deleted: o/a",
      recorded: [["o/a", "secret: Error: refused"]],
      cleared: [
        ["o/a", "workflow: %"],
        ["o/a", "secret: %"],
      ],
      ok: "repository moves: 1 moved (o/a), 0 pending, 0 failed",
      deletedSecrets: ["LORE_INGEST_TOKEN", "LORE_INGEST_TOKEN"],
      deletionRecorded: true,
    });
  });
});

function paramsOf(statement: RegExp): unknown[] {
  return query.mock.calls
    .filter(([sql]) => statement.test(sql))
    .map(([, params]) => params);
}
