import { describe, expect, it, vi } from "vitest";

const row = {
  workflow_moved: false,
  ci_auth_mode: "identity" as string | null,
  token_moved: false,
  last_error: null as string | null,
};

const query = vi.fn((sql: string, params: unknown[] = []) =>
  Promise.resolve(applyRowSql(sql, params)),
);

vi.mock("@re-cinq/lore-shared/db/pg-pool.js", () => ({
  getPool: () => ({ query }),
}));
vi.mock("../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    repo: "o/a",
    pulls: {},
    settings: { setRepoSecret: async () => undefined },
  }),
}));
vi.mock("../../outbound/queues.js", () => ({
  settings: () => ({ onboardedRepos: async () => [{ full_name: "o/a" }] }),
}));
vi.mock("../../outbound/repo-ci-key.js", () => ({
  mintRepoCiKey: async () => ({ token: "t" }),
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
  settleWorkflowPr: async () => true,
}));
vi.mock("./token-mode.js", () => ({
  moveToken: async () => undefined,
}));

const { runReconcileRepos } = await import("./run.js");

describe("runReconcileRepos last_error ownership (FR-368)", () => {
  it("refuses to clear another step's last_error when the workflow or token step succeeds", async () => {
    const kept: Record<string, string | null> = {};

    for (const [mode, other] of [
      ["identity", "token: Error: secret write forbidden"],
      ["identity", "webhook: app_no_webhook_permission"],
      ["token", "webhook: app_no_webhook_permission"],
      ["token", "LORE_CI_AUTH: mint failed"],
    ] as const) {
      Object.assign(row, {
        workflow_moved: false,
        ci_auth_mode: mode,
        token_moved: false,
        last_error: other,
      });
      await runReconcileRepos();
      kept[`${mode} keeps ${other}`] = row.last_error;
    }

    expect(kept).toEqual({
      "identity keeps token: Error: secret write forbidden":
        "token: Error: secret write forbidden",
      "identity keeps webhook: app_no_webhook_permission":
        "webhook: app_no_webhook_permission",
      "token keeps webhook: app_no_webhook_permission":
        "webhook: app_no_webhook_permission",
      "token keeps LORE_CI_AUTH: mint failed": "LORE_CI_AUTH: mint failed",
    });
  });

  it("clears a token-mode repository's own workflow error once its workflow update succeeds (#4340)", async () => {
    Object.assign(row, {
      workflow_moved: false,
      ci_auth_mode: "token",
      token_moved: false,
      last_error: "workflow: HttpError: Not Found",
    });

    await runReconcileRepos();

    expect(row.last_error).toBeNull();
  });
});

function applyRowSql(
  sql: string,
  params: unknown[],
): { rows: Array<typeof row> } {
  if (/^\s*SELECT/i.test(sql)) {
    return { rows: [{ ...row }] };
  }

  if (/last_error\s*=\s*NULL/i.test(sql)) {
    clearOwnedError(sql, params);

    return { rows: [] };
  }

  if (/last_error\s*=\s*\$2/i.test(sql)) {
    row.last_error = String(params[1]);
  }

  return { rows: [] };
}

function clearOwnedError(sql: string, params: unknown[]): void {
  const scoped = /last_error\s+LIKE\s+\$2/i.test(sql);

  if (!scoped || matchesPrefix(row.last_error, String(params[1]))) {
    row.last_error = null;
  }
}

function matchesPrefix(value: string | null, pattern: string): boolean {
  if (value === null) {
    return false;
  }

  return pattern.endsWith("%")
    ? value.startsWith(pattern.slice(0, -1))
    : value === pattern;
}
