import {
  ingestWorkflowContent,
  LORE_INGEST_WORKFLOW_PATH,
} from "@re-cinq/lore-shared";
import { enforceTrue } from "@re-cinq/lore-shared/lib/enforce.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const STALE = ingestWorkflowContent("develop").replace(
  "# lore-ingest-version: 12",
  "# lore-ingest-version: 11",
);

const world = {
  row: {} as Record<string, unknown>,
  task: null as string | null,
  lockHeld: false,
  onboardingStartsDuringFirstRead: false,
  onboardKeyTaken: false,
  onBranch: [] as object[],
  files: {} as Record<string, string>,
  cutFails: null as string | null,
  commitFails: [] as string[],
  did: [] as string[],
  committed: new Map<string, string>(),
  opened: [] as { title: string; base: string }[],
};

function sql(text: string, params: unknown[] = []) {
  if (text.includes("FROM pipeline.tasks")) {
    return { rows: world.task ? [{ id: world.task }] : [] };
  }

  if (text.startsWith("SELECT")) {
    return { rows: [{ ...world.row }] };
  }
  world.did.push(
    `sql ${text.replace(/ WHERE.*/, "")} ${String(params[1] ?? "")}`.trim(),
  );

  return { rows: [] };
}

const github = (step: string) => void world.did.push(step);

vi.mock("@re-cinq/lore-shared/db/pg-pool.js", () => ({
  getPool: () => ({
    query: async (text: string, params?: unknown[]) => sql(text, params),
  }),
}));
vi.mock("./workflow-lock.js", () => ({
  withWorkflowLock: async (
    _pool: unknown,
    repo: string,
    step: (session: { holdOnboarding(): Promise<boolean> }) => Promise<unknown>,
  ) => {
    if (world.lockHeld) {
      return { held: false };
    }
    world.did.push(`lock ${repo}`);
    const holdOnboarding = async () => {
      world.did.push(`try onboarding lock ${repo}`);

      return !world.onboardKeyTaken;
    };

    try {
      return { held: true, value: await step({ holdOnboarding }) };
    } finally {
      world.did.push(`unlock ${repo}`);
    }
  },
}));
vi.mock("../../outbound/project-boot.js", () => ({
  projectFor: async () => ({
    repo: {
      readStrict: async (path: string) => {
        github(`read ${path}`);
        world.task = world.onboardingStartsDuringFirstRead
          ? "task-started-meanwhile"
          : world.task;

        return world.files[path] ?? null;
      },
      branchExists: async () => false,
      headSha: async () => "sha-main",
      defaultBranch: async () => "develop",
      createBranch: async () => {
        github("cut branch");
        enforceTrue(world.cutFails === null, Error, world.cutFails ?? "");
      },
      deleteBranch: async () => github("delete branch"),
      commitFile: async (_branch: string, path: string, content: string) => {
        const refusal = world.commitFails.shift();

        enforceTrue(!refusal, Error, String(refusal));
        github(`commit ${path}`);
        world.committed.set(path, content);
      },
    },
    pulls: {
      list: async () => [],
      listByHead: async () => world.onBranch,
      open: async (_branch: string, draft: { title: string; base: string }) => {
        github("open pull request");
        world.opened.push({ title: draft.title, base: draft.base });

        return { number: 1 };
      },
      close: async () => github("close pull request"),
    },
    settings: {
      setRepoSecret: async () => github("SET SECRET"),
      deleteRepoSecret: async () => github("DELETE SECRET"),
      setRepoVariable: async () => github("SET VARIABLE"),
    },
  }),
}));

const { updateRepoWorkflows } = await import("./workflow-step.js");

const CLEARED = "sql UPDATE lore.repos SET last_error = NULL workflow: %";

beforeEach(() => {
  Object.assign(world, {
    row: { workflow_moved: false, ci_auth_mode: "token" },
    task: null,
    lockHeld: false,
    onboardingStartsDuringFirstRead: false,
    onboardKeyTaken: false,
    onBranch: [],
    files: { [LORE_INGEST_WORKFLOW_PATH]: STALE },
    cutFails: null,
    commitFails: [],
    did: [],
    committed: new Map(),
    opened: [],
  });
});

describe("updateRepoWorkflows on a token-mode repository with the moves off", () => {
  it("opens a workflow update with the two-mode template for a stale lore-ingest.yml, holding the repository's lock from before its first read to after its last write, and changes no record and no credential", async () => {
    const step = await updateRepoWorkflows("o/a", { movesOn: false });

    expect({
      step,
      did: world.did,
      twoMode:
        world.committed.get(LORE_INGEST_WORKFLOW_PATH) ===
        ingestWorkflowContent("develop"),
      opened: world.opened,
    }).toEqual({
      step: { state: "settled", moved: false },
      did: [
        "lock o/a",
        `read ${LORE_INGEST_WORKFLOW_PATH}`,
        "try onboarding lock o/a",
        "cut branch",
        `commit ${LORE_INGEST_WORKFLOW_PATH}`,
        "open pull request",
        CLEARED,
        "unlock o/a",
      ],
      twoMode: true,
      opened: [{ title: "Update Lore workflows", base: "develop" }],
    });
  });

  it("records nothing about a move for an identity repository either, whose file would be moved with the moves on", async () => {
    world.row = { workflow_moved: false, ci_auth_mode: "identity" };
    world.files = {
      [LORE_INGEST_WORKFLOW_PATH]: ingestWorkflowContent("develop"),
    };

    const step = await updateRepoWorkflows("o/a", { movesOn: false });

    expect({
      step,
      did: world.did.filter((step) => !step.includes("lock")),
    }).toEqual({
      step: { state: "settled", moved: false },
      did: [`read ${LORE_INGEST_WORKFLOW_PATH}`, CLEARED],
    });
  });
});

describe("updateRepoWorkflows on a token-mode repository with the moves on", () => {
  it("updates the workflow without ever recording workflow_moved", async () => {
    await updateRepoWorkflows("o/a", { movesOn: true });

    expect({
      opened: world.opened.map((pr) => pr.title),
      records: world.did.filter((step) => step.includes("workflow_moved")),
    }).toEqual({ opened: ["Update Lore workflows"], records: [] });
  });
});

describe("updateRepoWorkflows refusals", () => {
  it("reads nothing of a repository whose onboarding or re-onboarding is in flight", async () => {
    world.task = "task-1";

    const step = await updateRepoWorkflows("o/a", { movesOn: false });

    expect({ step, did: world.did }).toEqual({
      step: { state: "waiting", moved: false },
      did: ["lock o/a", "unlock o/a"],
    });
  });

  it("writes nothing to GitHub, and answers that it waits, when an onboarding starts after the step first read the onboarding state and before its first write", async () => {
    world.onboardingStartsDuringFirstRead = true;

    const step = await updateRepoWorkflows("o/a", { movesOn: false });

    expect({ step, did: world.did }).toEqual({
      step: { state: "waiting", moved: false },
      did: [
        "lock o/a",
        `read ${LORE_INGEST_WORKFLOW_PATH}`,
        "try onboarding lock o/a",
        "unlock o/a",
      ],
    });
  });

  it("writes nothing to GitHub, and answers that it waits, while an onboarding submission holds the repository's onboarding key", async () => {
    world.onboardKeyTaken = true;

    const step = await updateRepoWorkflows("o/a", { movesOn: false });

    expect({ step, did: world.did }).toEqual({
      step: { state: "waiting", moved: false },
      did: [
        "lock o/a",
        `read ${LORE_INGEST_WORKFLOW_PATH}`,
        "try onboarding lock o/a",
        "unlock o/a",
      ],
    });
  });

  it("waits, with no write to GitHub and no error on the repository's row, while a pull request is open on the branch and Lore runs on a plain token, so its own login is unknown", async () => {
    world.onBranch = [{ number: 3, state: "open", author: "lore-user" }];

    const step = await updateRepoWorkflows("o/a", { movesOn: false });

    expect({ step, did: world.did }).toEqual({
      step: { state: "waiting", moved: false },
      did: ["lock o/a", `read ${LORE_INGEST_WORKFLOW_PATH}`, "unlock o/a"],
    });
  });

  it("leaves a repository whose lock is taken to the holder", async () => {
    world.lockHeld = true;

    const step = await updateRepoWorkflows("o/a", { movesOn: false });

    expect({ step, did: world.did }).toEqual({
      step: { state: "locked", moved: false },
      did: [],
    });
  });

  it("writes nothing, and leaves a recorded error standing, when the pass has no write left for the repository", async () => {
    await updateRepoWorkflows("o/a", {
      movesOn: false,
      claimWrite: () => false,
    });

    expect(world.did.filter((step) => !step.includes("lock"))).toEqual([
      `read ${LORE_INGEST_WORKFLOW_PATH}`,
    ]);
  });

  it("records the failure of a commit that fails after the branch was cut, deletes the branch it cut, and on the next pass cuts it, commits, opens the pull request and clears the error", async () => {
    world.commitFails = ["GitHub 502 on the commit"];

    await expect(
      updateRepoWorkflows("o/a", { movesOn: false }),
    ).rejects.toThrow("GitHub 502 on the commit");
    await updateRepoWorkflows("o/a", { movesOn: false });

    expect(world.did.filter((step) => !/lock|^read /.test(step))).toEqual([
      "cut branch",
      "delete branch",
      "sql UPDATE lore.repos SET last_error = $2 workflow: Error: GitHub 502 on the commit",
      "cut branch",
      `commit ${LORE_INGEST_WORKFLOW_PATH}`,
      "open pull request",
      CLEARED,
    ]);
  });

  it("keeps the failure of a commit GitHub refused on the repository's row under the workflow prefix, with GitHub's own words, and throws it", async () => {
    world.cutFails =
      "refusing to allow a GitHub App to create or update workflow";

    await expect(
      updateRepoWorkflows("o/a", { movesOn: false }),
    ).rejects.toThrow("refusing to allow a GitHub App");
    expect(world.did.filter((step) => step.startsWith("sql"))).toEqual([
      "sql UPDATE lore.repos SET last_error = $2 workflow: Error: refusing to allow a GitHub App to create or update workflow",
    ]);
  });
});
