import { afterEach, describe, expect, it, vi } from "vitest";

const query = vi.fn(async (sql: string, _params?: unknown[]) => ({
  rows: sql.startsWith("SELECT")
    ? [{ workflow_moved: false, ci_auth_mode: "identity" }]
    : [],
}));
const settleWorkflowPr = vi.fn(
  async (_deps: unknown): Promise<boolean> => true,
);

vi.mock("@re-cinq/lore-shared/db/pg-pool.js", () => ({
  getPool: () => ({ query }),
}));
vi.mock("../../outbound/project-boot.js", () => ({
  projectFor: async () => ({ repo: "o/a", pulls: {} }),
}));
vi.mock("../../outbound/queues.js", () => ({
  settings: () => ({ onboardedRepos: async () => [{ full_name: "o/a" }] }),
}));
vi.mock("../../outbound/lore-api-client.js", () => ({
  loreApiTarget: () => ({}),
  postReconcile: async () => ({
    status: 200,
    body: JSON.stringify({ webhook: "moved", ci_auth: "kept", errors: [] }),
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
  settleWorkflowPr: (deps: unknown) => settleWorkflowPr(deps),
}));

const { runReconcileRepos } = await import("./run.js");

describe("runReconcileRepos last_error", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    query.mockClear();
  });

  it("records the workflow step's error on lore.repos.last_error and still fails the repository, then clears it when the step succeeds", async () => {
    settleWorkflowPr.mockRejectedValueOnce(new Error("boom"));

    const failed = await runReconcileRepos();
    const recorded = query.mock.calls
      .filter(([sql]) => /last_error\s*=\s*\$2/.test(sql))
      .map(([, params]) => params);

    query.mockClear();
    const ok = await runReconcileRepos();

    expect({
      failed,
      recorded,
      cleared: query.mock.calls.some(([sql]) =>
        /last_error\s*=\s*NULL/i.test(sql),
      ),
      ok,
    }).toEqual({
      failed: "repository moves: 0 moved, 0 pending, 1 failed (o/a)",
      recorded: [["o/a", "workflow: Error: boom"]],
      cleared: true,
      ok: "repository moves: 1 moved (o/a), 0 pending, 0 failed",
    });
  });
});
