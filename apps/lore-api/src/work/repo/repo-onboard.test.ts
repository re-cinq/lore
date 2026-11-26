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

function poolWith({
  repoRows = [] as Row[],
  taskRows = [] as Row[],
  repoId = "repo-1",
} = {}) {
  const query = vi.fn((sql: string) => {
    if (sql.includes("INSERT INTO lore.repos")) {
      return Promise.resolve({ rows: [{ id: repoId }] });
    }

    if (sql.includes("FROM lore.repos")) {
      return Promise.resolve({ rows: repoRows });
    }

    if (sql.includes("pipeline.tasks")) {
      return Promise.resolve({ rows: taskRows });
    }

    return Promise.resolve({ rows: [] });
  });
  const client = { query, release: vi.fn() };
  const pool = { connect: vi.fn().mockResolvedValue(client) };

  return { pool: pool as unknown as Pool, query, client };
}

const callMatching = (query: ReturnType<typeof vi.fn>, needle: string) =>
  query.mock.calls.find((call) => String(call[0]).includes(needle));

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

const ON_FLOOR = { floorStart: () => Promise.resolve() };

describe("onboardRepo", () => {
  it("ensures the Floor webhook for the onboarded repo and returns its outcome", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: true,
      hookId: 7,
      created: true,
    });
    const { pool } = poolWith({ repoId: "repo-1" });
    const result = await onboardRepo(pool, "o/r", ON_FLOOR);

    expect(ensureLoreWebhook).toHaveBeenCalledWith("o/r", undefined, pool);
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
    const { pool } = poolWith({ repoId: "repo-2" });
    const result = await onboardRepo(pool, "o/r", ON_FLOOR);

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
    expect(callMatching(query, "pg_advisory_xact_lock")?.[1]).toEqual([
      "lore.onboard:o/r",
    ]);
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
        taskId: "task-1",
        startedBy: "schedule",
        ticket: vi.mocked(createPipelineTask).mock.calls[0][1].description,
      },
    ]);
  });

  it("commits the o/r lore.repos row before the floor starts the run, so the run's git credential is not refused", async () => {
    vi.mocked(ensureLoreWebhook).mockResolvedValue({
      ok: false,
      reason: "app_no_webhook_permission",
    });
    const { pool, query } = poolWith();
    let issuedAtStart: string[] = [];

    await onboardRepo(pool, "o/r", {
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
});
