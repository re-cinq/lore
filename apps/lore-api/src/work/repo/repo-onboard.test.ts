import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Pool } from "pg";

vi.mock("../webhook/webhook-ensure.js", () => ({
  ensureLoreWebhook: vi.fn(),
}));
vi.mock("@re-cinq/lore-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@re-cinq/lore-shared")>()),
  createPipelineTask: vi.fn(),
}));
vi.mock("../../outbound/github-client.js", () => ({
  getOctokit: vi.fn(),
}));

import { ensureLoreWebhook } from "../webhook/webhook-ensure.js";
import { createPipelineTask } from "@re-cinq/lore-shared";
import { onboardRepo } from "./repo-onboard.js";

type Row = Record<string, unknown>;

const UPGRADED_STATIONS: Row[] = [
  { packages: { "capability:write-level-onboarding": "yes" } },
];

function poolWith({
  repoRows = [] as Row[],
  taskRows = [] as Row[],
  repoId = "repo-1",
  stationsRows = UPGRADED_STATIONS,
} = {}) {
  const query = vi.fn((sql: string, params: unknown[] = []) =>
    sql.includes("lore.service_versions")
      ? Promise.resolve({ rows: stationsRows })
      : answered(sql, params),
  );
  const answered = (sql: string, params: unknown[]) => {
    if (sql.includes("INSERT INTO lore.repos")) {
      return Promise.resolve({ rows: [{ id: repoId }] });
    }

    if (sql.includes("WHERE github_id = $1")) {
      return Promise.resolve({ rows: [] });
    }

    if (sql.includes("FROM lore.repos")) {
      return Promise.resolve({
        rows: repoRows
          .map((row) => ({ full_name: "o/r", github_id: null, ...row }))
          .filter((row) => rowAnswers(row, sql, params)),
      });
    }

    if (sql.includes("pipeline.tasks")) {
      return Promise.resolve({ rows: taskRows });
    }

    return Promise.resolve({ rows: [] });
  };
  const client = { query, release: vi.fn() };
  const pool = { connect: vi.fn().mockResolvedValue(client) };

  return { pool: pool as unknown as Pool, query, client };
}

function rowAnswers(row: Row, sql: string, params: unknown[]): boolean {
  if (!sql.includes("onboarding_pr_merged")) {
    return true;
  }

  if (!sql.includes("lower(full_name) = lower($1)")) {
    return row.full_name === params[0];
  }

  return (
    String(row.full_name).toLowerCase() === String(params[0]).toLowerCase() ||
    (sql.includes("github_id = $2") && row.github_id === params[1])
  );
}

const callMatching = (query: ReturnType<typeof vi.fn>, needle: string) =>
  query.mock.calls.find((call) => String(call[0]).includes(needle));

const advisoryLocksOf = (query: ReturnType<typeof vi.fn>) =>
  query.mock.calls
    .filter((call) => String(call[0]).includes("pg_advisory_xact_lock"))
    .map((call) => (call[1] as string[])[0]);

const sqlIssued = (query: ReturnType<typeof vi.fn>) =>
  query.mock.calls.map((call) => String(call[0]));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createPipelineTask).mockResolvedValue({
    task_id: "task-1",
    task_type: "onboard",
    status: "pending",
    priority: "normal",
    created_at: "2026-01-01T00:00:00.000Z",
  });
});

const GITHUB_ANSWER = { id: "900", ownerId: "9", defaultBranch: "main" };

const ON_FLOOR = {
  floorStart: () => Promise.resolve(),
  identityOf: () => Promise.resolve(GITHUB_ANSWER),
};

const HOOK_SET = { ok: true as const, hookId: 1, created: false };

const STORED_AS_LOWER_CASE = [
  {
    full_name: "o/r",
    github_id: "900",
    onboarding_pr_merged: true,
    onboarding_pr_url: null,
  },
];

const MERGED = [{ onboarding_pr_merged: true, onboarding_pr_url: null }];

describe("onboardRepo", () => {
  it("ensures the Floor webhook for the onboarded repo and returns its outcome", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 7,
      created: true,
    });
    const { pool } = poolWith({ repoId: "repo-1", repoRows: MERGED });
    const result = await onboardRepo(pool, "o/r", {
      reonboard: true,
      ...ON_FLOOR,
    });

    expect(ensureLoreWebhook).toHaveBeenCalledWith(
      "o/r",
      undefined,
      pool,
      "o/r",
    );
    expect(result).toMatchObject({
      repo_id: "repo-1",
      task_id: "task-1",
      webhook: { ok: true, hookId: 7, created: true },
    });
  });

  it("still completes onboarding when the webhook ensure is skipped", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "app_no_webhook_permission",
    });
    const { pool } = poolWith({ repoId: "repo-2", repoRows: MERGED });
    const result = await onboardRepo(pool, "o/r", {
      reonboard: true,
      ...ON_FLOOR,
    });

    expect(result).toMatchObject({
      repo_id: "repo-2",
      task_id: "task-1",
      webhook: { ok: false, reason: "app_no_webhook_permission" },
    });
  });

  it("takes the per-repo advisory lock before reading the guard state", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 1,
      created: true,
    });
    const { pool, query } = poolWith();

    await onboardRepo(pool, "o/r", ON_FLOOR);

    const issued = sqlIssued(query);

    expect(issued[0]).toBe("BEGIN");
    expect(advisoryLocksOf(query)).toContain("lore.onboard:o/r");
    expect(
      issued.findIndex((sql) => sql.includes("pg_advisory_xact_lock")),
    ).toBeLessThan(issued.findIndex((sql) => sql.includes("FROM lore.repos")));
  });

  it("commits the task and the repos row on the one locked connection", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 1,
      created: true,
    });
    const { pool, query, client } = poolWith();

    await onboardRepo(pool, "o/r", ON_FLOOR);

    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createPipelineTask).mock.calls[0][0]).toBe(client);
    expect(sqlIssued(query).at(-1)).toBe("COMMIT");
  });

  it("sends the onboarding ticket body instead of the bare repo name", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 1,
      created: true,
    });
    const { pool } = poolWith();

    await onboardRepo(pool, "o/r", ON_FLOOR);

    expect(vi.mocked(createPipelineTask).mock.calls[0][1]).toMatchObject({
      taskType: "onboard",
      targetRepo: "o/r",
      description: expect.stringContaining("Onboard o/r into Lore"),
    });
  });

  it("rolls back and creates nothing when a write fails", async () => {
    const { pool, query } = poolWith();

    vi.mocked(createPipelineTask).mockRejectedValue(new Error("insert failed"));

    await expect(onboardRepo(pool, "o/r", ON_FLOOR)).rejects.toThrow(
      new Error("insert failed"),
    );

    expect(sqlIssued(query)).toContain("ROLLBACK");
    expect(sqlIssued(query)).not.toContain("COMMIT");
    expect(ensureLoreWebhook).not.toHaveBeenCalled();
  });

  it("blocks an already-onboarded repo without creating a task", async () => {
    const { pool } = poolWith({
      repoRows: [{ onboarding_pr_merged: true, onboarding_pr_url: null }],
    });
    const result = await onboardRepo(pool, "o/r", ON_FLOOR);

    expect(result).toMatchObject({ blocked: "already-onboarded" });
    expect(createPipelineTask).not.toHaveBeenCalled();
    expect(ensureLoreWebhook).not.toHaveBeenCalled();
  });

  it("blocks a repo with an onboard task in flight and names that task", async () => {
    const { pool } = poolWith({ taskRows: [{ id: "task-running" }] });
    const result = await onboardRepo(pool, "o/r", ON_FLOOR);

    expect(result).toMatchObject({
      blocked: "in-flight",
      task_id: "task-running",
    });
    expect(createPipelineTask).not.toHaveBeenCalled();
  });

  it("blocks a repo whose onboarding PR is still open", async () => {
    const { pool } = poolWith({
      repoRows: [
        {
          onboarding_pr_merged: false,
          onboarding_pr_url: "https://github.com/o/r/pull/7",
        },
      ],
    });
    const result = await onboardRepo(pool, "o/r", ON_FLOOR);

    expect(result).toMatchObject({
      blocked: "pr-open",
      error: expect.stringContaining("pull/7"),
    });
  });

  it("blocks reonboard while the onboarding PR is still open", async () => {
    const { pool } = poolWith({
      repoRows: [
        {
          onboarding_pr_merged: false,
          onboarding_pr_url: "https://github.com/o/r/pull/7",
        },
      ],
    });
    const result = await onboardRepo(pool, "o/r", {
      reonboard: true,
      ...ON_FLOOR,
    });

    expect(result).toMatchObject({ blocked: "pr-open" });
    expect(createPipelineTask).not.toHaveBeenCalled();
  });

  it("creates a task for an onboarded repo when reonboard is requested", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 1,
      created: true,
    });
    const { pool } = poolWith({
      repoRows: [{ onboarding_pr_merged: true, onboarding_pr_url: null }],
    });
    const result = await onboardRepo(pool, "o/r", {
      reonboard: true,
      ...ON_FLOOR,
    });

    expect(result).toMatchObject({ task_id: "task-1" });
  });

  it("sends the update ticket, not the onboarding one, when o/r's onboarding PR has already merged", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 1,
      created: false,
    });
    const { pool } = poolWith({
      repoRows: [{ onboarding_pr_merged: true, onboarding_pr_url: null }],
    });

    await onboardRepo(pool, "o/r", { reonboard: true, ...ON_FLOOR });

    expect(vi.mocked(createPipelineTask).mock.calls[0][1]).toMatchObject({
      taskType: "onboard",
      description: expect.stringContaining(
        "Update o/r's Lore setup to the current requirements",
      ),
    });
  });

  it("sends the onboarding ticket when reonboard is requested for o/r but its onboarding PR never merged", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 1,
      created: false,
    });
    const { pool } = poolWith({
      repoRows: [{ onboarding_pr_merged: false, onboarding_pr_url: null }],
    });

    await onboardRepo(pool, "o/r", { reonboard: true, ...ON_FLOOR });

    expect(vi.mocked(createPipelineTask).mock.calls[0][1]).toMatchObject({
      description: expect.stringContaining("Onboard o/r into Lore"),
    });
  });

  it("still blocks reonboard while an onboard task is in flight", async () => {
    const { pool } = poolWith({
      repoRows: [{ onboarding_pr_merged: true, onboarding_pr_url: null }],
      taskRows: [{ id: "task-running" }],
    });
    const result = await onboardRepo(pool, "o/r", {
      reonboard: true,
      ...ON_FLOOR,
    });

    expect(result).toMatchObject({ blocked: "in-flight" });
    expect(createPipelineTask).not.toHaveBeenCalled();
  });

  it("creates task-1 already running and hands o/r, the task and its ticket to the floor", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "app_no_webhook_permission",
    });
    const { pool, query } = poolWith();
    const handed: unknown[] = [];

    await onboardRepo(pool, "o/r", {
      ...ON_FLOOR,
      floorStart: (onboarding) => {
        handed.push(onboarding);

        return Promise.resolve();
      },
    });
    const issued = sqlIssued(query);
    const claimed = issued.findIndex((sql) =>
      sql.includes("UPDATE pipeline.tasks"),
    );

    expect(claimed).toBeGreaterThan(-1);
    expect(claimed).toBeLessThan(issued.indexOf("COMMIT"));
    expect(handed).toEqual([
      {
        repo: "o/r",
        githubRepo: "o/r",
        taskId: "task-1",
        first: true,
        startedBy: "schedule",
        ticket: vi.mocked(createPipelineTask).mock.calls[0][1].description,
      },
    ]);
  });

  it("hands the floor start what it decided under the lock: a first onboarding for a repository with no row, an Update setup for one whose onboarding pull request merged", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({ ok: true } as never);
    const decided: unknown[] = [];
    const floorStart = (onboarding: { first?: boolean }) => {
      decided.push(onboarding.first);

      return Promise.resolve();
    };

    await onboardRepo(poolWith().pool, "o/r", { ...ON_FLOOR, floorStart });
    await onboardRepo(poolWith({ repoRows: MERGED }).pool, "o/r", {
      ...ON_FLOOR,
      reonboard: true,
      floorStart,
    });

    expect(decided).toEqual([true, false]);
  });

  it("commits the o/r lore.repos row before the floor starts the run, so the run's git credential is not refused", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "app_no_webhook_permission",
    });
    const { pool, query } = poolWith();
    let issuedAtStart: string[] = [];

    await onboardRepo(pool, "o/r", {
      ...ON_FLOOR,
      floorStart: () => {
        issuedAtStart = sqlIssued(query);

        return Promise.resolve();
      },
    });

    expect(issuedAtStart.at(-1)).toBe("COMMIT");
    expect(
      issuedAtStart.some((sql) => sql.includes("INSERT INTO lore.repos")),
    ).toBe(true);
  });

  it("refuses with 503 and writes nothing when the deployment has no floor", async () => {
    const { pool, query } = poolWith();

    await expect(onboardRepo(pool, "o/r")).rejects.toMatchObject({
      output: { statusCode: 503 },
      message:
        "onboarding needs the external floor, and this deployment has none",
    });
    expect(sqlIssued(query)).toEqual([]);
  });

  it("sets no webhook in the request and answers none when o/r is onboarded for the first time", async () => {
    const { pool } = poolWith({ repoId: "repo-1" });
    const result = await onboardRepo(pool, "o/r", ON_FLOOR);

    expect({
      result,
      webhookCalls: vi.mocked(ensureLoreWebhook).mock.calls,
    }).toEqual({
      result: {
        repo_id: "repo-1",
        task_id: "task-1",
        status: "onboarding-agent-spawned",
      },
      webhookCalls: [],
    });
  });

  it("sets no webhook in the request when reonboard is sent for o/r whose onboarding pull request never merged", async () => {
    const { pool } = poolWith({
      repoRows: [{ onboarding_pr_merged: false, onboarding_pr_url: null }],
    });
    const result = await onboardRepo(pool, "o/r", {
      reonboard: true,
      ...ON_FLOOR,
    });

    expect({
      hasWebhook: "webhook" in result,
      webhookCalls: vi.mocked(ensureLoreWebhook).mock.calls,
    }).toEqual({ hasWebhook: false, webhookCalls: [] });
  });

  it("reads o/r's row FOR UPDATE inside the transaction, after the advisory lock", async () => {
    const { pool, query } = poolWith();

    await onboardRepo(pool, "o/r", ON_FLOOR);
    const issued = sqlIssued(query);
    const locked = issued.findIndex(
      (sql) => sql.includes("onboarding_pr_merged") && /FOR UPDATE$/.test(sql),
    );

    expect({
      lockedAfterAdvisory:
        locked >
        issued.findIndex((sql) => sql.includes("pg_advisory_xact_lock")),
      lockedBeforeCommit: locked < issued.indexOf("COMMIT"),
    }).toEqual({ lockedAfterAdvisory: true, lockedBeforeCommit: true });
  });

  it("asks for admin after it locked o/r's row when the onboarding pull request has merged, with and without reonboard", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 1,
      created: false,
    });
    const asked: string[][] = [];

    for (const reonboard of [true, false]) {
      const { pool, query } = poolWith({ repoRows: MERGED });

      await onboardRepo(pool, "o/r", {
        reonboard,
        ...ON_FLOOR,
        requireAdmin: () => {
          asked.push(sqlIssued(query).filter((sql) => /FOR UPDATE$/.test(sql)));

          return Promise.resolve();
        },
      });
    }

    expect(asked.map((lockedRows) => lockedRows.length)).toEqual([1, 1]);
  });

  it("creates no row, no task and no webhook, and rolls back, when admin is refused for o/r whose onboarding pull request has merged", async () => {
    const { pool, query } = poolWith({ repoRows: MERGED });
    const refusal = Object.assign(new Error("repository not allowed"), {
      output: { statusCode: 403 },
    });
    const outcome = await onboardRepo(pool, "o/r", {
      reonboard: true,
      ...ON_FLOOR,
      requireAdmin: () => Promise.reject(refusal),
    }).catch((err: unknown) => err);

    expect({
      outcome,
      writes: sqlIssued(query).filter((sql) => /INSERT|UPDATE /.test(sql)),
      rolledBack: sqlIssued(query).at(-1),
      tasks: vi.mocked(createPipelineTask).mock.calls,
      webhookCalls: vi.mocked(ensureLoreWebhook).mock.calls,
    }).toEqual({
      outcome: refusal,
      writes: [],
      rolledBack: "ROLLBACK",
      tasks: [],
      webhookCalls: [],
    });
  });

  it("does not ask for admin when o/r is onboarded for the first time", async () => {
    const { pool } = poolWith();
    const requireAdmin = vi.fn(() => Promise.resolve());

    await onboardRepo(pool, "o/r", { ...ON_FLOOR, requireAdmin });

    expect(requireAdmin.mock.calls).toEqual([]);
  });

  it("refuses a first onboarding of o/r with 503 and creates no row and no task when GitHub does not answer its id", async () => {
    const { pool, query } = poolWith();
    const outcome = await onboardRepo(pool, "o/r", {
      ...ON_FLOOR,
      identityOf: () => Promise.reject(new Error("GitHub is down")),
    }).catch((err: unknown) => err);

    expect({
      status: (outcome as { output?: { statusCode?: number } }).output
        ?.statusCode,
      message: (outcome as Error).message,
      writes: sqlIssued(query).filter((sql) => /INSERT|UPDATE /.test(sql)),
      tasks: vi.mocked(createPipelineTask).mock.calls,
    }).toEqual({
      status: 503,
      message:
        "GitHub did not answer o/r's repository id, so its onboarding was not queued; try again",
      writes: [],
      tasks: [],
    });
  });

  it("refuses a first onboarding of o/r with 503, saying an upgrade is in progress, and creates no row and no task while the stations have reported no build, or one from before the run checked its starter", async () => {
    const outcomes = [];

    for (const stationsRows of [[], [{ packages: { zod: "4.0.0" } }]]) {
      const { pool, query } = poolWith({ stationsRows });
      const outcome = await onboardRepo(pool, "o/r", ON_FLOOR).catch(
        (err: unknown) => err,
      );

      outcomes.push({
        status: (outcome as { output?: { statusCode?: number } }).output
          ?.statusCode,
        message: (outcome as Error).message,
        writes: sqlIssued(query).filter((sql) => /INSERT|UPDATE /.test(sql)),
      });
    }

    expect({
      outcomes,
      tasks: vi.mocked(createPipelineTask).mock.calls,
    }).toEqual({
      outcomes: Array.from({ length: 2 }, () => ({
        status: 503,
        message:
          "an upgrade of Lore is in progress: the stations service has not reported a build that checks who started an onboarding, so o/r's first onboarding was not queued; try again in a few minutes",
        writes: [],
      })),
      tasks: [],
    });
  });

  it("queues an Update setup of o/r whatever build the stations reported, and does not ask", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({ ok: true } as never);
    const { pool, query } = poolWith({ repoRows: MERGED, stationsRows: [] });
    const result = await onboardRepo(pool, "o/r", {
      ...ON_FLOOR,
      reonboard: true,
    });

    expect({
      queued: "task_id" in result,
      asked: sqlIssued(query).filter((sql) =>
        sql.includes("lore.service_versions"),
      ),
    }).toEqual({ queued: true, asked: [] });
  });

  it("goes on with an Update setup of o/r when GitHub does not answer its id", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 1,
      created: false,
    });
    const { pool } = poolWith({ repoRows: MERGED });
    const result = await onboardRepo(pool, "o/r", {
      reonboard: true,
      ...ON_FLOOR,
      identityOf: () => Promise.reject(new Error("GitHub is down")),
    });

    expect(result).toMatchObject({ task_id: "task-1", webhook: { ok: true } });
  });

  it("asks for admin when O/R is asked for and the row stored as o/r says its onboarding pull request has merged", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue(HOOK_SET);
    const { pool, query } = poolWith({ repoRows: STORED_AS_LOWER_CASE });
    let asked = 0;

    await onboardRepo(pool, "O/R", {
      ...ON_FLOOR,
      reonboard: true,
      requireAdmin: () => {
        asked += 1;

        return Promise.resolve();
      },
    });
    const stateRead = callMatching(query, "onboarding_pr_merged");

    expect({
      asked,
      comparesNamesWhateverTheirCase: String(stateRead?.[0]).includes(
        "lower(full_name) = lower($1)",
      ),
      comparesTheGithubId: String(stateRead?.[0]).includes("github_id = $2"),
      params: stateRead?.[1],
    }).toEqual({
      asked: 1,
      comparesNamesWhateverTheirCase: true,
      comparesTheGithubId: true,
      params: ["O/R", "900"],
    });
  });

  it("creates no row and no task when admin is refused for O/R, whose row is stored as o/r with a merged onboarding pull request", async () => {
    const { pool, query } = poolWith({ repoRows: STORED_AS_LOWER_CASE });
    const refusal = new Error("repository not allowed");
    const outcome = await onboardRepo(pool, "O/R", {
      ...ON_FLOOR,
      requireAdmin: () => Promise.reject(refusal),
    }).catch((err: unknown) => err);

    expect({
      outcome,
      writes: sqlIssued(query).filter((sql) => /INSERT|UPDATE /.test(sql)),
      tasks: vi.mocked(createPipelineTask).mock.calls,
    }).toEqual({ outcome: refusal, writes: [], tasks: [] });
  });

  it("queues the Update setup asked for as O/R under the stored name o/r: its row, its task, its webhook's secret and its run", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue(HOOK_SET);
    const { pool, query } = poolWith({ repoRows: STORED_AS_LOWER_CASE });
    const started: string[] = [];

    await onboardRepo(pool, "O/R", {
      ...ON_FLOOR,
      reonboard: true,
      floorStart: (onboarding) => {
        started.push(onboarding.repo);

        return Promise.resolve();
      },
    });

    expect({
      row: (callMatching(query, "INSERT INTO lore.repos")?.[1] as string[])[2],
      inFlightReadFor: (
        callMatching(query, "task_type = 'onboard'")?.[1] as string[]
      )[0],
      task: vi.mocked(createPipelineTask).mock.calls[0][1].targetRepo,
      webhookOnGithub: vi.mocked(ensureLoreWebhook).mock.calls[0][0],
      webhookSecretOf: vi.mocked(ensureLoreWebhook).mock.calls[0][3],
      started,
    }).toEqual({
      row: "o/r",
      inFlightReadFor: "o/r",
      task: "o/r",
      webhookOnGithub: "O/R",
      webhookSecretOf: "o/r",
      started: ["o/r"],
    });
  });

  it("asks for admin when o/r's GitHub id is held by a row under another name whose onboarding pull request has merged", async () => {
    const { pool } = poolWith({
      repoRows: [
        {
          full_name: "old/name",
          github_id: "900",
          onboarding_pr_merged: true,
          onboarding_pr_url: null,
        },
      ],
    });
    const refusal = new Error("repository not allowed");
    const outcome = await onboardRepo(pool, "o/r", {
      ...ON_FLOOR,
      requireAdmin: () => Promise.reject(refusal),
    }).catch((err: unknown) => err);

    expect({
      outcome,
      tasks: vi.mocked(createPipelineTask).mock.calls,
    }).toEqual({ outcome: refusal, tasks: [] });
  });

  it("takes the lock of o/r's GitHub id, then the lock of its name in lower case, before it reads or locks any row, and no lock of the stored spelling O/r", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue(HOOK_SET);
    const { pool, query } = poolWith({
      repoRows: [{ ...STORED_AS_LOWER_CASE[0], full_name: "O/r" }],
    });

    await onboardRepo(pool, "O/R", { ...ON_FLOOR, reonboard: true });
    const issued = sqlIssued(query);

    expect({
      locks: advisoryLocksOf(query),
      lastLockBeforeFirstRowRead:
        issued.lastIndexOf("SELECT pg_advisory_xact_lock(hashtext($1))") <
        issued.findIndex((sql) => sql.includes("FROM lore.repos")),
    }).toEqual({
      locks: ["lore.onboard-id:900", "lore.onboard:o/r"],
      lastLockBeforeFirstRowRead: true,
    });
  });

  it("takes the lock of o/r's name alone when GitHub does not answer its id", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue(HOOK_SET);
    const { pool, query } = poolWith({ repoRows: MERGED });

    await onboardRepo(pool, "o/r", {
      ...ON_FLOOR,
      reonboard: true,
      identityOf: () => Promise.reject(new Error("GitHub is down")),
    });

    expect(advisoryLocksOf(query)).toEqual(["lore.onboard:o/r"]);
  });

  it("queues an Update setup sent as new/name on the row stored as o/r, which holds its GitHub id: its row, its task and its run, under the stored name", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue(HOOK_SET);
    const { pool, query } = poolWith({ repoRows: STORED_AS_LOWER_CASE });
    const started: string[] = [];
    const result = await onboardRepo(pool, "new/name", {
      ...ON_FLOOR,
      reonboard: true,
      floorStart: (onboarding) => {
        started.push(onboarding.repo);

        return Promise.resolve();
      },
    });

    expect({
      queued: "task_id" in result && result.task_id,
      row: (
        callMatching(query, "INSERT INTO lore.repos")?.[1] as string[]
      ).slice(0, 3),
      idHolderCheckedFor: (
        callMatching(query, "WHERE github_id = $1")?.[1] as string[]
      )[1],
      task: vi.mocked(createPipelineTask).mock.calls[0][1].targetRepo,
      started,
    }).toEqual({
      queued: "task-1",
      row: ["o", "r", "o/r"],
      idHolderCheckedFor: "o/r",
      task: "o/r",
      started: ["o/r"],
    });
  });

  it("makes its GitHub writes on new/name, the name whose id GitHub answered and on which the caller was checked, never on the stored name o/r: the webhook and the branch", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue(HOOK_SET);
    const { pool } = poolWith({ repoRows: STORED_AS_LOWER_CASE });
    const branchCutOn: Array<string | undefined> = [];

    await onboardRepo(pool, "new/name", {
      ...ON_FLOOR,
      reonboard: true,
      floorStart: (onboarding) => {
        branchCutOn.push(onboarding.githubRepo);

        return Promise.resolve();
      },
    });

    expect({
      webhookOnGithub: vi.mocked(ensureLoreWebhook).mock.calls[0][0],
      webhookSecretOf: vi.mocked(ensureLoreWebhook).mock.calls[0][3],
      branchCutOn,
    }).toEqual({
      webhookOnGithub: "new/name",
      webhookSecretOf: "o/r",
      branchCutOn: ["new/name"],
    });
  });

  it("takes the stored name's lock after the id's and the asked name's, all before any row is locked, when new/name is stored as o/r", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue(HOOK_SET);
    const { pool, query } = poolWith({ repoRows: STORED_AS_LOWER_CASE });

    await onboardRepo(pool, "new/name", { ...ON_FLOOR, reonboard: true });
    const issued = sqlIssued(query);

    expect({
      locks: advisoryLocksOf(query),
      lastLockBeforeRowLock:
        issued.lastIndexOf("SELECT pg_advisory_xact_lock(hashtext($1))") <
        issued.findIndex((sql) => sql.includes("FOR UPDATE")),
    }).toEqual({
      locks: [
        "lore.onboard-id:900",
        "lore.onboard:new/name",
        "lore.onboard:o/r",
      ],
      lastLockBeforeRowLock: true,
    });
  });

  it("hands the stored name o/r to the request's checks when O/R or new/name is asked for, after the row is locked and before anything is written", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue(HOOK_SET);
    const checked: string[] = [];

    for (const asked of ["O/R", "new/name"]) {
      const { pool, query } = poolWith({ repoRows: STORED_AS_LOWER_CASE });

      await onboardRepo(pool, asked, {
        ...ON_FLOOR,
        reonboard: true,
        checkStored: (stored) => {
          checked.push(
            `${stored} writes=${sqlIssued(query).filter((sql) => sql.includes("INSERT")).length} locked=${sqlIssued(query).some((sql) => sql.includes("FOR UPDATE"))}`,
          );

          return Promise.resolve();
        },
      });
    }

    expect(checked).toEqual([
      "o/r writes=0 locked=true",
      "o/r writes=0 locked=true",
    ]);
  });

  it("creates no row and no task and rolls back when the check of the stored name o/r refuses new/name", async () => {
    const { pool, query } = poolWith({ repoRows: STORED_AS_LOWER_CASE });
    const refusal = new Error("o/r is already the public mirror of o/source");
    const outcome = await onboardRepo(pool, "new/name", {
      ...ON_FLOOR,
      reonboard: true,
      checkStored: () => Promise.reject(refusal),
    }).catch((err: unknown) => err);

    expect({
      outcome,
      inserts: sqlIssued(query).filter((sql) => sql.includes("INSERT")),
      tasks: vi.mocked(createPipelineTask).mock.calls,
      rolledBack: sqlIssued(query).includes("ROLLBACK"),
    }).toEqual({ outcome: refusal, inserts: [], tasks: [], rolledBack: true });
  });
});
