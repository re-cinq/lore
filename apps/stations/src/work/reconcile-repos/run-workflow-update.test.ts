import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = {
  repos: ["o/a", "o/b"],
  mode: "token" as string | null,
  errored: [] as string[],
  reconcile: { status: 200, body: "" },
  tokenFails: false,
  did: [] as string[],
};
const MOVED = JSON.stringify({ webhook: "moved", ci_auth: "kept", errors: [] });

vi.mock("@re-cinq/lore-shared/db/pg-pool.js", () => ({
  getPool: () => ({
    query: async (sql: string, params: unknown[] = []) => {
      if (/last_error LIKE \$1/.test(sql)) {
        return { rows: world.errored.map((full_name) => ({ full_name })) };
      }

      if (sql.startsWith("UPDATE")) {
        world.did.push(
          `${String(params[0])} ${sql.replace(/ WHERE.*/, "")} ${String(params[1] ?? "")}`.trim(),
        );
      }

      return {
        rows: /FROM lore\.repos/.test(sql)
          ? [{ workflow_moved: false, ci_auth_mode: world.mode }]
          : [],
      };
    },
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
vi.mock("../../outbound/project-boot.js", () => ({
  projectFor: async (repo: string) => ({ repo, pulls: {}, settings: {} }),
}));
vi.mock("../../outbound/queues.js", () => ({
  settings: () => ({
    onboardedRepos: async () => world.repos.map((full_name) => ({ full_name })),
  }),
}));
vi.mock("../../outbound/repo-ci-key.js", () => ({
  mintRepoCiKey: async () => ({ token: "t" }),
}));
vi.mock("../../outbound/lore-api-client.js", () => ({
  loreApiTarget: () => ({}),
  postReconcile: async (_target: unknown, repo: string) => {
    world.did.push(`${repo} reconcile`);

    return world.reconcile;
  },
}));
vi.mock("./token-mode.js", () => ({
  moveToken: async () => {
    world.did.push("token step");
    enforceTrue(!world.tokenFails, Error, "secret write forbidden");
  },
  dropSharedSecret: async () => void world.did.push("secret step"),
}));
vi.mock("./workflow-pr.js", () => ({
  settleWorkflowPr: async (deps: {
    repo: string;
    context: { mode: string | null; movesOn: boolean };
  }) => {
    world.did.push(
      `${deps.repo} workflows as ${String(deps.context.mode)}, moves ${deps.context.movesOn ? "on" : "off"}`,
    );

    return true;
  },
}));

const { runReconcileRepos } = await import("./run.js");
const { MOVES_OFF } = await import("./reconcile-repos.js");

beforeEach(() => {
  Object.assign(world, {
    repos: ["o/a", "o/b"],
    mode: "token",
    errored: [],
    reconcile: { status: 200, body: MOVED },
    tokenFails: false,
    did: [],
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("runReconcileRepos with the repository moves off", () => {
  it("asks lore-api once, runs the workflow update for every repository, and touches no token, secret or record of a move", async () => {
    world.reconcile = { status: 503, body: '{"error":"repository_moves_off"}' };

    expect({ summary: await runReconcileRepos(), did: world.did }).toEqual({
      summary: MOVES_OFF,
      did: [
        "o/a reconcile",
        "o/a workflows as token, moves off",
        "o/a UPDATE lore.repos SET last_error = NULL workflow: %",
        "o/b workflows as token, moves off",
        "o/b UPDATE lore.repos SET last_error = NULL workflow: %",
      ],
    });
  });

  it("runs the update for a repository with no recorded mode", async () => {
    world.reconcile = { status: 503, body: '{"error":"repository_moves_off"}' };
    world.mode = null;
    world.repos = ["o/a"];

    await runReconcileRepos();

    expect(world.did[1]).toBe("o/a workflows as null, moves off");
  });
});

describe("runReconcileRepos on a token-mode repository with the moves on", () => {
  it("moves the repository's token and then runs its workflow update", async () => {
    world.repos = ["o/a"];

    expect({ summary: await runReconcileRepos(), did: world.did }).toEqual({
      summary: "repository moves: 1 moved (o/a), 0 pending, 0 failed",
      did: [
        "o/a reconcile",
        "token step",
        "o/a UPDATE lore.repos SET last_error = NULL token: %",
        "o/a workflows as token, moves on",
        "o/a UPDATE lore.repos SET last_error = NULL workflow: %",
      ],
    });
  });

  it("still runs the workflow update of a repository whose token step failed, and fails the repository for the token", async () => {
    world.repos = ["o/a"];
    world.tokenFails = true;

    expect({ summary: await runReconcileRepos(), did: world.did }).toEqual({
      summary: "repository moves: 0 moved, 0 pending, 1 failed (o/a)",
      did: [
        "o/a reconcile",
        "token step",
        "o/a UPDATE lore.repos SET last_error = $2 token: Error: secret write forbidden",
        "o/a workflows as token, moves on",
        "o/a UPDATE lore.repos SET last_error = NULL workflow: %",
      ],
    });
  });
});

describe("runReconcileRepos pass order", () => {
  it("visits the repositories with a recorded workflow error after the others", async () => {
    world.repos = ["o/c", "o/a", "o/b"];
    world.errored = ["o/a"];

    await runReconcileRepos();

    expect(world.did.filter((step) => step.endsWith("reconcile"))).toEqual([
      "o/b reconcile",
      "o/c reconcile",
      "o/a reconcile",
    ]);
  });
});

describe("runReconcileRepos and the tick a pass belongs to", () => {
  const FAILING = Array.from(
    { length: 60 },
    (_, i) => `o/f${String(i).padStart(2, "0")}`,
  );
  const TICK = {
    trigger: "event",
    event: {
      name: "cron.reconcile_repos.tick",
      params: { tick_at: "2026-12-07T10:00Z" },
      eventId: "7",
    },
  } as const;
  const firstVisitedAt = async (clock: string, ctx?: typeof TICK) => {
    world.did = [];
    vi.setSystemTime(new Date(clock));
    await runReconcileRepos(ctx);

    return world.did[0];
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    world.repos = FAILING;
    world.errored = FAILING;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("visits in the same order on two deliveries of one tick three hours apart, the order of the tick's own time and not of the clock", async () => {
    const first = await firstVisitedAt("2026-12-07T10:00:30Z", TICK);
    const again = await firstVisitedAt("2026-12-07T13:20:00Z", TICK);
    const byClock = await firstVisitedAt("2026-12-07T10:00:30Z");

    expect({ first, again }).toEqual({ first: byClock, again: byClock });
  });

  it("orders a run that no tick started, a manual one, by the clock", async () => {
    const atTen = await firstVisitedAt("2026-12-07T10:00:30Z");
    const atOne = await firstVisitedAt("2026-12-07T13:20:00Z");

    expect(atOne === atTen).toBe(false);
  });
});
