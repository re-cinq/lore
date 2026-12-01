import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { afterEach, describe, expect, it, vi } from "vitest";

const row = { workflow_moved: true, ci_auth_mode: "identity" };
const query = vi.fn(async (sql: string, _params?: unknown[]) => {
  if (/SET workflow_moved = false/.test(sql)) {
    row.workflow_moved = false;
  }

  if (/SET workflow_moved = true/.test(sql)) {
    row.workflow_moved = true;
  }

  return { rows: sql.startsWith("SELECT") ? [{ ...row }] : [] };
});
const settleWorkflowPr = vi.fn(async (): Promise<boolean> => true);

type Stale = () => Promise<void>;
const settleTestsWorkflow = vi.fn(
  async (_onStale: Stale): Promise<boolean> => true,
);
const staleThen = (answer: () => boolean) => async (onStale: Stale) => {
  await onStale();

  return answer();
};

vi.mock("@re-cinq/lore-shared/db/pg-pool.js", () => ({
  getPool: () => ({ query }),
}));
vi.mock("../../outbound/project-boot.js", () => ({
  projectFor: async () => ({ repo: {}, pulls: {} }),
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
vi.mock("./token-mode.js", () => ({
  moveToken: async () => {},
  dropSharedSecret: async () => {},
}));
vi.mock("./workflow-pr.js", () => ({
  settleWorkflowPr: () => settleWorkflowPr(),
  settleTestsWorkflow: (_deps: unknown, onStale: Stale) =>
    settleTestsWorkflow(onStale),
}));

const { runReconcileRepos } = await import("./run.js");

function start(mode: string): void {
  Object.assign(row, { workflow_moved: true, ci_auth_mode: mode });
  query.mockClear();
  settleWorkflowPr.mockClear();
  settleTestsWorkflow.mockClear();
}

function asked() {
  return {
    tests: settleTestsWorkflow.mock.calls.length,
    all: settleWorkflowPr.mock.calls.length,
  };
}

describe("runReconcileRepos and a row recorded as moved", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks about lore-tests.yml alone and keeps the record while the file reads no secret", async () => {
    start("identity");

    expect({
      summary: await runReconcileRepos(),
      asked: asked(),
      moved: row.workflow_moved,
      writes: query.mock.calls.filter(([sql]) => /workflow_moved =/.test(sql))
        .length,
    }).toEqual({
      summary: "repository moves: 1 moved (o/a), 0 pending, 0 failed",
      asked: { tests: 1, all: 0 },
      moved: true,
      writes: 0,
    });
  });

  it("takes the record back and reports the repository pending while the file still reads the secret", async () => {
    start("identity");
    settleTestsWorkflow.mockImplementationOnce(staleThen(() => false));

    expect({
      summary: await runReconcileRepos(),
      moved: row.workflow_moved,
    }).toEqual({
      summary: "repository moves: 0 moved, 1 pending (o/a), 0 failed",
      moved: false,
    });
  });

  it("goes through the whole workflow step again once the record is taken back, and records the move when it settles", async () => {
    start("identity");
    settleTestsWorkflow.mockImplementationOnce(staleThen(() => false));
    await runReconcileRepos();

    expect({
      summary: await runReconcileRepos(),
      asked: asked(),
      moved: row.workflow_moved,
    }).toEqual({
      summary: "repository moves: 1 moved (o/a), 0 pending, 0 failed",
      asked: { tests: 1, all: 1 },
      moved: true,
    });
  });

  it("takes the record back and fails the repository when the file needs a manual edit", async () => {
    start("identity");
    settleTestsWorkflow.mockImplementationOnce(
      staleThen(() => {
        throw new Error("needs a manual edit");
      }),
    );

    expect({
      summary: await runReconcileRepos(),
      moved: row.workflow_moved,
      lastError: query.mock.calls
        .filter(([sql]) => /last_error\s*=\s*\$2/.test(sql))
        .map(([, params]) => params?.[1]),
    }).toEqual({
      summary: "repository moves: 0 moved, 0 pending, 1 failed (o/a)",
      moved: false,
      lastError: ["workflow: Error: needs a manual edit"],
    });
  });

  it("leaves a moved repository moved, and writes no error on its row, when reading the file failed", async () => {
    start("identity");
    settleTestsWorkflow.mockRejectedValueOnce(new Error("read timed out"));

    expect({
      summary: await runReconcileRepos(),
      moved: row.workflow_moved,
      writes: query.mock.calls.filter(([sql]) => sql.startsWith("UPDATE"))
        .length,
    }).toEqual({
      summary: "repository moves: 0 moved, 0 pending, 1 failed (o/a)",
      moved: true,
      writes: 0,
    });
  });

  it("reports the manual edit, not the database, when writing last_error fails too", async () => {
    start("identity");
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});

    settleTestsWorkflow.mockImplementationOnce(
      staleThen(() => {
        throw new Error("needs a manual edit");
      }),
    );
    query.mockImplementation(async (sql: string) => {
      enforceTrue(!/last_error\s*=\s*\$2/.test(sql), Error, "database gone");

      return { rows: sql.startsWith("SELECT") ? [{ ...row }] : [] };
    });

    await runReconcileRepos();

    expect(logged.mock.calls.map(([line]) => String(line))).toEqual([
      "[reconcile-repos] o/a: workflow pull request failed: Error: needs a manual edit",
    ]);
  });

  it("reads no file of a repository on an install set to token mode", async () => {
    start("token");

    await runReconcileRepos();

    expect(asked()).toEqual({ tests: 0, all: 0 });
  });
});
