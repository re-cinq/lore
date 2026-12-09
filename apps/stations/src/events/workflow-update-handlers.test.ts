import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  WORKFLOW_UPDATE_EVENTS,
  workflowUpdateHandlers,
  workflowUpdateProductionDeps,
  type WorkflowUpdateHandlerDeps,
} from "./workflow-update-handlers.js";
import { stationSubscriptions } from "./subscriptions.js";

const world = {
  lockHeld: false,
  lockFails: false,
  sqlFails: null as string | null,
  rowGone: null as "before the step" | "before the error is recorded" | null,
  did: [] as string[],
};

vi.mock("@re-cinq/lore-shared/db/pg-pool.js", () => ({
  getPool: () => ({
    query: async (text: string) => {
      world.did.push(`sql ${text.split(" ")[0]}`);
      enforceTrue(
        !(world.sqlFails && text.startsWith(world.sqlFails)),
        Error,
        "the database is unreachable",
      );

      if (text.startsWith("UPDATE")) {
        return { rows: [], rowCount: world.rowGone ? 0 : 1 };
      }

      return {
        rows:
          world.rowGone === "before the step"
            ? []
            : [{ workflow_moved: false, ci_auth_mode: "identity" }],
      };
    },
  }),
}));
vi.mock("../work/reconcile-repos/workflow-lock.js", () => ({
  withWorkflowLock: async (
    _pool: unknown,
    _repo: string,
    step: (session: unknown) => Promise<unknown>,
  ) => {
    enforceTrue(!world.lockFails, Error, "no connection for the lock");

    return world.lockHeld
      ? { held: false }
      : { held: true, value: await step({ holdOnboarding: async () => true }) };
  },
}));
vi.mock("../outbound/project-boot.js", () => ({
  projectFor: async (repo: string) => {
    world.did.push(`github ${repo}`);

    throw new Error("no GitHub in this test");
  },
}));

function handlerWith(deps: Partial<WorkflowUpdateHandlerDeps> = {}) {
  const lines: string[] = [];
  const calls: { repo: string; pass: object }[] = [];
  const handler = workflowUpdateHandlers({
    update: async (repo, pass) => {
      calls.push({ repo, pass });

      return { state: "settled" };
    },
    log: (line) => void lines.push(line),
    ...deps,
  }).get("repo.workflow_update.requested");

  return { run: handler!, lines, calls };
}

describe("a request to update one repository's Lore workflows, on the stations", () => {
  beforeEach(() => {
    world.lockHeld = false;
    world.lockFails = false;
    world.sqlFails = null;
    world.rowGone = null;
    world.did = [];
  });

  it("runs the workflow update case for exactly the repository the event names, with the repository moves switch the event carries and outside any pass's write limit", async () => {
    const { run, calls } = handlerWith();

    await run({ repo: "acme/app", moves_on: true });

    expect(calls).toEqual([{ repo: "acme/app", pass: { movesOn: true } }]);
  });

  it("runs with the moves off when the event says so, and when it says nothing", async () => {
    const { run, calls } = handlerWith();

    await run({ repo: "acme/app", moves_on: false });
    await run({ repo: "acme/app" });

    expect(calls.map(({ pass }) => pass)).toEqual([
      { movesOn: false },
      { movesOn: false },
    ]);
  });

  it("runs nothing for an event that names no repository", async () => {
    const { run, calls } = handlerWith();

    await run({ moves_on: true });

    expect(calls).toEqual([]);
  });

  it("leaves a repository whose lock a pass holds to that pass: it reads nothing from GitHub and writes nothing", async () => {
    world.lockHeld = true;
    const lines: string[] = [];
    const run = workflowUpdateHandlers({
      ...workflowUpdateProductionDeps,
      log: (line) => void lines.push(line),
    }).get("repo.workflow_update.requested")!;

    await run({ repo: "acme/app", moves_on: true });

    expect({ did: world.did, lines }).toEqual({
      did: ["sql SELECT"],
      lines: ["acme/app: left to the run that holds the repository's lock"],
    });
  });

  it("says that it gave way when an onboarding is in flight", async () => {
    const { run, lines } = handlerWith({
      update: async () => ({ state: "waiting" }),
    });

    await run({ repo: "acme/app" });

    expect(lines).toEqual([
      "acme/app: left alone, an onboarding or re-onboarding is in flight or a pull request is open on the workflow branch",
    ]);
  });

  it("acknowledges a run whose failure the step recorded on the repository's row: the job tries the repository again", async () => {
    const { run, lines } = handlerWith({
      update: async () => ({
        state: "failed",
        error: new Error("the branch is not Lore's"),
      }),
    });

    await run({ repo: "acme/app" });

    expect(lines).toEqual(["acme/app: failed, the branch is not Lore's"]);
  });

  it("hands a failure the step threw, and so did not record, back to the bus", async () => {
    const { run, lines } = handlerWith({
      update: async () => {
        throw new Error("the database is unreachable");
      },
    });

    await expect(run({ repo: "acme/app" })).rejects.toThrow(
      "the database is unreachable",
    );
    expect(lines).toEqual([]);
  });

  it("is subscribed to with or without a floor", () => {
    const names = stationSubscriptions({}).map((s) => s.eventName);

    expect(names).toEqual(expect.arrayContaining([...WORKFLOW_UPDATE_EVENTS]));
  });
});

describe("a failed workflow update request, with the step itself", () => {
  const lines: string[] = [];
  const run = (params: Record<string, unknown>) =>
    workflowUpdateHandlers({
      ...workflowUpdateProductionDeps,
      log: (line) => void lines.push(line),
    }).get("repo.workflow_update.requested")!(params);

  beforeEach(() => {
    Object.assign(world, { lockHeld: false, lockFails: false, sqlFails: null });
    world.rowGone = null;
    world.did = [];
    lines.length = 0;
  });

  it("is acknowledged once the step has recorded the failure in lore.repos.last_error", async () => {
    await run({ repo: "acme/app", moves_on: true });

    expect({ did: world.did.slice(-2), lines }).toEqual({
      did: ["github acme/app", "sql UPDATE"],
      lines: ["acme/app: failed, no GitHub in this test"],
    });
  });

  it("reaches the bus as a failed delivery when the repository's lock cannot be taken", async () => {
    world.lockFails = true;

    await expect(run({ repo: "acme/app", moves_on: true })).rejects.toThrow(
      "no connection for the lock",
    );
    expect(world.did).toEqual([]);
  });

  it("reaches the bus as a failed delivery when the step's first read of the repository's row fails", async () => {
    world.sqlFails = "SELECT";

    await expect(run({ repo: "acme/app", moves_on: true })).rejects.toThrow(
      "the database is unreachable",
    );
    expect(world.did).toEqual(["sql SELECT"]);
  });

  it("reaches the bus as a failed delivery, with the step's own failure, when that failure could not be recorded", async () => {
    world.sqlFails = "UPDATE";

    await expect(run({ repo: "acme/app", moves_on: true })).rejects.toThrow(
      "no GitHub in this test",
    );
    expect(lines).toEqual([]);
  });

  it("reaches the bus as a failed delivery, with the step's own failure, when the repository's row is gone by the time the failure is recorded: an update of no row records nothing", async () => {
    world.rowGone = "before the error is recorded";

    await expect(run({ repo: "acme/app", moves_on: true })).rejects.toThrow(
      "no GitHub in this test",
    );
    expect({ last: world.did.at(-1), lines }).toEqual({
      last: "sql UPDATE",
      lines: [],
    });
  });

  it("reaches the bus as a failed delivery, having asked GitHub nothing, when the repository the event names has no row", async () => {
    world.rowGone = "before the step";

    await expect(run({ repo: "acme/app", moves_on: true })).rejects.toThrow(
      "acme/app has no row in lore.repos",
    );
    expect(world.did).toEqual(["sql SELECT"]);
  });
});
