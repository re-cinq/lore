import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { upgradedStations } from "./stations-ready.fixtures.js";
import type { Pool } from "pg";
import { onboardRepo } from "./repo-onboard.js";

const savedWebhookUrl = process.env.LORE_WEBHOOK_URL;

beforeEach(() => {
  delete process.env.LORE_WEBHOOK_URL;
});

afterEach(() => {
  if (savedWebhookUrl === undefined) {
    delete process.env.LORE_WEBHOOK_URL;

    return;
  }
  process.env.LORE_WEBHOOK_URL = savedWebhookUrl;
});

describe("onboardRepo test interface settings check", () => {
  it("omits .lore/test-commands.yml from the onboarding ticket and keeps .github/workflows/lore-tests.yml owed when lore.repos.settings.test_commands is declared", async () => {
    const { pool, deliveredTickets } = createOnboardHarness([
      {
        onboarding_pr_merged: false,
        onboarding_pr_url: null,
        settings: {
          test_commands: {
            list: "npx vitest list",
            run: "npx vitest run {selector}",
            coverage_format: "json",
          },
        },
      },
    ]);

    const outcome = await onboardRepo(pool, "o/r", {
      floorStart: (onboarding) => {
        deliveredTickets.push(onboarding.ticket);

        return Promise.resolve();
      },
      identityOf: () =>
        Promise.resolve({ id: "100", ownerId: "200", defaultBranch: "main" }),
    });

    const ticket = deliveredTickets[0] ?? "";

    expect({
      delivered: "task_id" in outcome,
      hasManifestLine: hasOwedFileLine(ticket, ".lore/test-commands.yml"),
      hasWorkflowLine: hasOwedFileLine(
        ticket,
        ".github/workflows/lore-tests.yml",
      ),
    }).toEqual({
      delivered: true,
      hasManifestLine: false,
      hasWorkflowLine: true,
    });
  });

  it("omits .lore/test-commands.yml from the update onboarding ticket when onboarding_pr_merged is true and settings.test_commands is declared", async () => {
    const { pool, deliveredTickets } = createOnboardHarness([
      {
        onboarding_pr_merged: true,
        onboarding_pr_url: null,
        settings: {
          test_commands: {
            list: "npx vitest list",
            run: "npx vitest run {selector}",
            coverage_format: "json",
          },
        },
      },
    ]);

    const outcome = await onboardRepo(pool, "o/r", {
      reonboard: true,
      floorStart: (onboarding) => {
        deliveredTickets.push(onboarding.ticket);

        return Promise.resolve();
      },
      identityOf: () =>
        Promise.resolve({ id: "100", ownerId: "200", defaultBranch: "main" }),
    });

    const ticket = deliveredTickets[0] ?? "";

    expect({
      delivered: "task_id" in outcome,
      isUpdateTicket: ticket.includes("Update o/r's Lore setup"),
      hasManifestLine: hasOwedFileLine(ticket, ".lore/test-commands.yml"),
      hasWorkflowLine: hasOwedFileLine(
        ticket,
        ".github/workflows/lore-tests.yml",
      ),
    }).toEqual({
      delivered: true,
      isUpdateTicket: true,
      hasManifestLine: false,
      hasWorkflowLine: true,
    });
  });
});

describe("onboardRepo test interface settings check refusals", () => {
  it("still owes .lore/test-commands.yml when only another repository's lore.repos.settings declares test_commands", async () => {
    const { pool, deliveredTickets } = createScopedSettingsHarness([
      {
        full_name: "other/repo",
        settings: { test_commands: { run: "npx vitest run {selector}" } },
      },
      { full_name: "o/r", settings: null },
    ]);

    await onboardRepo(pool, "o/r", deliveringTo(deliveredTickets));

    expect(
      hasOwedFileLine(deliveredTickets[0] ?? "", ".lore/test-commands.yml"),
    ).toBe(true);
  });

  it("still owes .lore/test-commands.yml when lore.repos.settings.test_commands is null", async () => {
    const { pool, deliveredTickets } = createScopedSettingsHarness([
      { full_name: "o/r", settings: { test_commands: null } },
    ]);

    await onboardRepo(pool, "o/r", deliveringTo(deliveredTickets));

    expect(
      hasOwedFileLine(deliveredTickets[0] ?? "", ".lore/test-commands.yml"),
    ).toBe(true);
  });

  it("refuses the onboarding and writes no task when reading lore.repos.settings fails", async () => {
    const { pool, deliveredTickets, statements } = createScopedSettingsHarness(
      [{ full_name: "o/r", settings: null }],
      { failSettingsRead: true },
    );

    const outcome = await onboardRepo(
      pool,
      "o/r",
      deliveringTo(deliveredTickets),
    ).then(
      () => "resolved",
      () => "rejected",
    );

    expect({
      outcome,
      delivered: deliveredTickets.length,
      taskInserted: statements.some((sql) =>
        sql.includes("INSERT INTO pipeline.tasks"),
      ),
      rolledBack: statements.includes("ROLLBACK"),
    }).toEqual({
      outcome: "rejected",
      delivered: 0,
      taskInserted: false,
      rolledBack: true,
    });
  });
});

function deliveringTo(deliveredTickets: string[]) {
  return {
    floorStart: (onboarding: { ticket: string }) => {
      deliveredTickets.push(onboarding.ticket);

      return Promise.resolve();
    },
    identityOf: () =>
      Promise.resolve({ id: "100", ownerId: "200", defaultBranch: "main" }),
  };
}

function createScopedSettingsHarness(
  settingsRows: Array<{ full_name: string; settings: unknown }>,
  options: { failSettingsRead?: boolean } = {},
) {
  const deliveredTickets: string[] = [];
  const statements: string[] = [];
  const run = (sql: string, params?: unknown[]) => {
    statements.push(sql);

    if (sql.includes("SELECT settings") && sql.includes("FROM lore.repos")) {
      return queryScopedSettings(settingsRows, params?.[0], options);
    }

    if (sql.includes("FROM lore.repos")) {
      return Promise.resolve({ rows: [] });
    }

    return Promise.resolve(runOnboardSql(sql, []));
  };
  const client = { query: run, release: () => undefined };
  const pool = {
    connect: () => Promise.resolve(client),
    query: run,
  } as unknown as Pool;

  return { pool, deliveredTickets, statements };
}

function queryScopedSettings(
  settingsRows: Array<{ full_name: string; settings: unknown }>,
  repoName: unknown,
  options: { failSettingsRead?: boolean },
) {
  if (options.failSettingsRead === true) {
    return Promise.reject(new Error("connection terminated"));
  }

  return Promise.resolve({
    rows: settingsRows
      .filter((row) => repoName === undefined || row.full_name === repoName)
      .map((row) => ({ settings: row.settings })),
  });
}

function hasOwedFileLine(ticket: string, path: string): boolean {
  return ticket.split("\n").some((line) => line.startsWith(`- \`${path}\` —`));
}

function createOnboardHarness(repoRows: Array<Record<string, unknown>>) {
  const deliveredTickets: string[] = [];
  const client = {
    query: (sql: string) => Promise.resolve(runOnboardSql(sql, repoRows)),
    release: () => undefined,
  };
  const pool = {
    connect: () => Promise.resolve(client),
    query: (sql: string) => Promise.resolve(runOnboardSql(sql, repoRows)),
  } as unknown as Pool;

  return { pool, deliveredTickets };
}

function runOnboardSql(
  sql: string,
  repoRows: Array<Record<string, unknown>>,
): { rows: Array<Record<string, unknown>> } {
  const stations = upgradedStations(sql);

  if (stations) {
    return stations;
  }

  if (sql.includes("FROM lore.repos WHERE github_id")) {
    return { rows: [] };
  }

  if (sql.includes("FROM lore.repos")) {
    return { rows: repoRows.map((row) => ({ full_name: "o/r", ...row })) };
  }

  if (sql.includes("INSERT INTO lore.repos")) {
    return { rows: [{ id: "repo-1" }] };
  }

  return runTaskSql(sql);
}

function runTaskSql(sql: string): { rows: Array<Record<string, unknown>> } {
  if (sql.includes("INSERT INTO pipeline.tasks")) {
    return {
      rows: [
        {
          id: "task-1",
          status: "pending",
          priority: "normal",
          created_at: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
  }

  if (sql.includes("UPDATE pipeline.tasks")) {
    return { rows: [{ id: "task-1" }] };
  }

  return { rows: [] };
}
